/* Ekonomi från Bolagsverkets API för värdefulla datamängder (digitala årsredovisningar, iXBRL).
   Inloggning: en liten token-tjänst (se worker/) håller klientnyckeln och lämnar ut korttidsbiljetter. */
'use strict';
const FIN = (() => {
  const GW = 'https://gw.api.bolagsverket.se/vardefulla-datamangder/v1';
  const LS_URL = 'j2.bvTokenUrl', LS_PREFIX = 'j2.fin.';
  const TTL = 30 * 864e5;
  const MIN_GAP_MS = 1100; // Bolagsverket: 60 anrop/minut
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };
  const getTokenUrl = () => ls.get(LS_URL, '');
  const setTokenUrl = (u) => ls.set(LS_URL, String(u || '').trim());
  const configured = () => !!getTokenUrl();

  // ---------- token ----------
  let token = null, tokenExp = 0;
  async function getToken(force) {
    if (!force && token && Date.now() < tokenExp) return token;
    const url = getTokenUrl();
    if (!url) throw new Error('Ekonomidata är inte uppsatt: ange adressen till token-tjänsten under Inställningar.');
    let res;
    try { res = await fetch(url, { method: 'POST' }); } catch { throw new Error('Kunde inte nå token-tjänsten för Bolagsverket.'); }
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.access_token) throw new Error('Token-tjänsten svarade fel: ' + (j.error_description || j.error || res.status));
    token = j.access_token;
    tokenExp = Date.now() + Math.max(30, (Number(j.expires_in) || 3600) - 60) * 1000;
    return token;
  }

  // ---------- anrop med strypning ----------
  let chain = Promise.resolve(), last = 0;
  function throttled(fn) {
    const run = chain.then(async () => {
      const w = last + MIN_GAP_MS - Date.now();
      if (w > 0) await new Promise((r) => setTimeout(r, w));
      try { return await fn(); } finally { last = Date.now(); }
    });
    chain = run.catch(() => {});
    return run;
  }
  async function bv(path, { method = 'GET', body, binary = false } = {}) {
    return throttled(async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        const t = await getToken(attempt > 0);
        const res = await fetch(GW + path, {
          method,
          headers: { Authorization: 'Bearer ' + t, Accept: binary ? '*/*' : 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
          body: body ? JSON.stringify(body) : undefined,
        });
        if (res.status === 401 && attempt === 0) continue;
        if (res.status === 404) return null;
        if (res.status === 429) throw new Error('Bolagsverket begränsar antalet anrop (max 60/minut). Vänta en stund.');
        if (!res.ok) { const x = await res.text().catch(() => ''); throw new Error(`Bolagsverket svarade ${res.status}: ${x.slice(0, 160)}`); }
        return binary ? { buf: await res.arrayBuffer(), type: res.headers.get('content-type') || '' } : res.json();
      }
    });
  }

  // ---------- dokumentlista ----------
  // Svarets exakta form är inte publikt dokumenterad, så vi letar upp listan och fälten tolerant.
  function findArray(o) {
    if (Array.isArray(o)) return o;
    if (o && typeof o === 'object') for (const v of Object.values(o)) { const a = findArray(v); if (a && a.length && typeof a[0] === 'object') return a; }
    return null;
  }
  const pick = (o, re) => { for (const [k, v] of Object.entries(o || {})) if (re.test(k) && v != null && typeof v !== 'object') return v; return null; };
  function normalizeDocs(json) {
    return (findArray(json) || []).map((d) => ({
      id: pick(d, /^dokument.?id$|^id$/i),
      format: String(pick(d, /format|typ/i) || ''),
      periodTom: String(pick(d, /period.*tom|tom$|slut/i) || '').slice(0, 10),
      registrerad: String(pick(d, /registrer|inkom|tidpunkt|datum/i) || '').slice(0, 10),
    })).filter((d) => d.id);
  }

  // ---------- zip (för dokument som levereras packade) ----------
  async function unzipFirstReport(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('Ogiltig zip-fil');
    let p = dv.getUint32(eocd + 16, true);
    const n = dv.getUint16(eocd + 10, true);
    const entries = [];
    for (let i = 0; i < n; i++) {
      const method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const off = dv.getUint32(p + 42, true);
      const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nlen));
      entries.push({ name, method, csize, off });
      p += 46 + nlen + xlen + clen;
    }
    const e = entries.find((x) => /\.x?html?$/i.test(x.name)) || entries[0];
    if (!e) throw new Error('Tom zip-fil');
    const start = e.off + 30 + dv.getUint16(e.off + 26, true) + dv.getUint16(e.off + 28, true);
    const data = u8.subarray(start, start + e.csize);
    if (e.method === 0) return new TextDecoder().decode(data);
    if (e.method !== 8) throw new Error('Okänd komprimering i zip-filen');
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Response(stream).text();
  }

  // ---------- iXBRL-tolkning ----------
  const CONCEPTS = {
    oms: ['Nettoomsattning'],
    intakter: ['RorelseintakterLagerforandringarMm', 'Rorelseintakter'],
    rres: ['Rorelseresultat'],
    refp: ['ResultatEfterFinansiellaPoster'],
    res: ['AretsResultat'],
    anst: ['MedelantaletAnstallda'],
    sol: ['Soliditet'],
    ek: ['EgetKapital'],
    tillg: ['Tillgangar'],
  };
  const attr = (s, n) => { const m = s.match(new RegExp('\\b' + n + '\\s*=\\s*"([^"]*)"', 'i')); return m ? m[1] : null; };
  const stripTags = (s) => s.replace(/<[^>]+>/g, '');
  function parseNumber(txt, format, scale, sign) {
    let t = stripTags(txt).replace(/&nbsp;|&#160;| |\s/g, '');
    if (!t || /^[-–—]$/.test(t)) return 0;
    if (/comma/i.test(format || '')) t = t.replace(/\./g, '').replace(',', '.');
    else t = t.replace(/,/g, '');
    let v = parseFloat(t.replace(/[^0-9.]/g, '')); // tecken anges med sign="-", inte i texten
    if (!isFinite(v)) return null;
    v *= 10 ** (Number(scale) || 0);
    return sign === '-' ? -v : v;
  }
  function parseIxbrl(html) {
    const ctx = {};
    const reCtx = /<xbrli:context\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/xbrli:context>/gi;
    let m;
    while ((m = reCtx.exec(html))) {
      const b = m[2];
      const g = (t) => { const x = b.match(new RegExp('<xbrli:' + t + '>\\s*([^<\\s]+)\\s*<')); return x ? x[1] : null; };
      ctx[m[1]] = { start: g('startDate'), end: g('endDate') || g('instant'), instant: !!g('instant') };
    }
    const facts = [];
    const reF = /<ix:nonFraction\b([^>]*)>([\s\S]*?)<\/ix:nonFraction>/gi;
    while ((m = reF.exec(html))) {
      const a = m[1];
      const name = (attr(a, 'name') || '').split(':').pop();
      const c = ctx[attr(a, 'contextRef')];
      if (!name || !c) continue;
      const v = parseNumber(m[2], attr(a, 'format'), attr(a, 'scale'), attr(a, 'sign'));
      if (v != null) facts.push({ name, end: c.end, start: c.start, v });
    }
    const ends = [...new Set(facts.filter((f) => f.start).map((f) => f.end))].sort().reverse();
    const allEnds = ends.length ? ends : [...new Set(facts.map((f) => f.end))].sort().reverse();
    const year = (end) => {
      const o = {};
      for (const [k, names] of Object.entries(CONCEPTS)) {
        for (const nm of names) { const f = facts.find((x) => x.name === nm && x.end === end); if (f) { o[k] = f.v; break; } }
      }
      if (o.oms == null && o.intakter != null) o.oms = o.intakter;
      return o;
    };
    const curEnd = allEnds[0], prevEnd = allEnds[1];
    const cur = curEnd ? year(curEnd) : {}, prev = prevEnd ? year(prevEnd) : {};
    const curStart = (facts.find((f) => f.end === curEnd && f.start) || {}).start || null;
    const growth = cur.oms && prev.oms ? ((cur.oms - prev.oms) / Math.abs(prev.oms)) * 100 : null;
    return { period: { from: curStart, to: curEnd || null }, prevTo: prevEnd || null, cur, prev, growth };
  }

  // ---------- publik funktion ----------
  function cached(orgnr) { const c = ls.get(LS_PREFIX + orgnr, null); return c && Date.now() - c.t < TTL ? c.r : null; }

  async function fetchFinancials(orgnr, { force = false } = {}) {
    orgnr = String(orgnr).replace(/\D/g, '').slice(-10);
    if (!force) { const c = cached(orgnr); if (c) return c; }
    const list = normalizeDocs(await bv('/dokumentlista', { method: 'POST', body: { identitetsbeteckning: orgnr } }));
    let r;
    const reports = list.filter((d) => !d.format || /xbrl|xhtml|zip|html/i.test(d.format));
    if (!reports.length) r = { status: 'saknas', antalDokument: list.length };
    else {
      reports.sort((a, b) => (b.periodTom || b.registrerad).localeCompare(a.periodTom || a.registrerad));
      const doc = reports[0];
      const got = await bv('/dokument/' + encodeURIComponent(doc.id), { binary: true });
      if (!got) r = { status: 'saknas' };
      else {
        const head = new Uint8Array(got.buf, 0, 2);
        const html = head[0] === 0x50 && head[1] === 0x4b ? await unzipFirstReport(got.buf) : new TextDecoder().decode(got.buf);
        r = { status: 'ok', ...parseIxbrl(html), registrerad: doc.registrerad, dokumentId: doc.id };
        if (r.cur.oms == null && r.cur.res == null) r.status = 'otolkad';
      }
    }
    r.hamtad = new Date().toISOString();
    ls.set(LS_PREFIX + orgnr, { t: Date.now(), r });
    return r;
  }

  return { configured, getTokenUrl, setTokenUrl, fetchFinancials, cached, parseIxbrl, normalizeDocs, unzipFirstReport, getToken };
})();
