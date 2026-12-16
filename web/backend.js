/* Webbläsar-"backend": pratar direkt med SCB:s API (CORS är öppet) och sparar
   leads i webbläsarens localStorage. Samma logik som server.js. */
'use strict';
const SCB = (() => {
  const API_BASE = 'https://apiafr.scb.se/v1';
  const PAGE_LIMIT = 5000;
  const MIN_GAP_MS = 350;
  const LS_KEY = 'j2.scbApiKey', LS_LEADS = 'j2.leads', LS_META = 'j2.meta';

  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
    del(k) { try { localStorage.removeItem(k); } catch {} },
  };
  const getKey = () => store.get(LS_KEY, '');
  const setKey = (k) => store.set(LS_KEY, String(k || '').trim());

  class ApiError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---- throttlad klient ----
  const cache = new Map();
  const CACHE_TTL = 6 * 3600 * 1000;
  let chain = Promise.resolve(), lastCall = 0, blockedUntil = 0;
  function throttled(fn) {
    const run = chain.then(async () => {
      const w = lastCall + MIN_GAP_MS - Date.now();
      if (w > 0) await sleep(w);
      try { return await fn(); } finally { lastCall = Date.now(); }
    });
    chain = run.catch(() => {});
    return run;
  }
  function blockedError() {
    const t = new Date(blockedUntil).toLocaleTimeString('sv-SE');
    return new ApiError(429, `SCB har tillfälligt spärrat API-nyckeln p.g.a. för många anrop. Försök igen efter kl. ${t}.`);
  }
  async function scb(p, { useCache = true } = {}) {
    const key = getKey();
    if (!key) throw new ApiError(401, 'Ange din API-nyckel från SCB (knappen "API-nyckel" uppe till höger).');
    const url = API_BASE + p;
    const hit = cache.get(url);
    if (useCache && hit && Date.now() - hit.t < CACHE_TTL) return hit.data;
    if (Date.now() < blockedUntil) throw blockedError();
    return throttled(async () => {
      for (let attempt = 0; ; attempt++) {
        if (Date.now() < blockedUntil) throw blockedError();
        let res;
        try { res = await fetch(url, { headers: { 'X-API-Key': key, Accept: 'application/json' } }); }
        catch (e) {
          if (attempt < 2) { await sleep(1500 * 2 ** attempt); continue; }
          throw new ApiError(502, 'Kunde inte nå SCB (nätverksfel). Är API:t nere för nattlig uppdatering 04:00–04:30?');
        }
        if (res.status === 429) {
          const body = await res.text();
          const m = body.match(/blocked until ([0-9T:.\-]+Z)/i);
          blockedUntil = m ? Date.parse(m[1]) : Date.now() + 60000;
          throw blockedError();
        }
        if (res.status >= 500 && res.status !== 503 && attempt < 2) { await sleep(2000 * 2 ** attempt); continue; }
        if (res.status === 404) return null;
        const text = await res.text();
        if (!res.ok) {
          let msg = text;
          try { const j = JSON.parse(text); msg = j.detail || j.title || text; } catch {}
          if (res.status === 401 || res.status === 403) msg = 'SCB avvisade API-nyckeln. Kontrollera nyckeln (nya nycklar kan ta upp till 30 min att aktiveras).';
          if (res.status === 503) msg = 'SCB:s API är tillfälligt otillgängligt (uppdateras 04:00–04:30).';
          throw new ApiError(res.status, msg);
        }
        const data = text ? JSON.parse(text) : null;
        if (useCache) { if (cache.size > 300) cache.delete(cache.keys().next().value); cache.set(url, { t: Date.now(), data }); }
        return data;
      }
    });
  }

  // ---- kodtabeller ----
  const CODE_TABLES = { naringsgren: 'naringsgrenkoder', kommun: 'kommunkoder', lan: 'lankoder', anstKl: 'anstklkoder',
    omsKl: 'omsklkoder', jurform: 'jurformkoder', ftgStat: 'ftgstatkoder', agKat: 'agarkontrollkoder' };
  let metaMem = null;
  async function getMeta() {
    const DAY = 864e5;
    if (!metaMem) metaMem = store.get(LS_META, null);
    if (metaMem && Date.now() - metaMem.t < 7 * DAY) return metaMem.data;
    try {
      const data = {};
      for (const [k, t] of Object.entries(CODE_TABLES)) data[k] = (await scb('/kodtabeller/' + t)) || [];
      const info = await scb('/api-info', { useCache: false }).catch(() => null);
      data.senasteUppdatering = info && info.senasteUppdateringsDatum;
      metaMem = { t: Date.now(), data };
      store.set(LS_META, metaMem);
      return data;
    } catch (e) { if (metaMem) return metaMem.data; throw e; }
  }

  // ---- sök ----
  const rangeCodes = (a, b) => { const o = []; for (let i = +a; i <= +b; i++) o.push(String(i)); return o; };
  function normalizeFilters(f, meta) {
    const n = {};
    const sni = new Set();
    for (const s of (f.sni || []).map((x) => String(x).trim()).filter(Boolean)) {
      if (/^[A-U]$/i.test(s)) meta.naringsgren.filter((x) => x.avdelningKod === s.toUpperCase()).forEach((x) => sni.add(x.kod));
      else meta.naringsgren.filter((x) => x.kod.startsWith(s)).forEach((x) => sni.add(x.kod));
    }
    n.sni = [...sni];
    n.sniAnyRank = !!f.sniAnyRank;
    n.kommun = (f.kommun || []).map(String);
    n.lan = (f.lan || []).map(String);
    const aMin = f.anstKlMin ?? 0, aMax = f.anstKlMax ?? 16, oMin = f.omsKlMin ?? 0, oMax = f.omsKlMax ?? 12;
    n.anstKl = (aMin > 0 || aMax < 16) ? rangeCodes(aMin, aMax) : [];
    n.omsKl = (oMin > 0 || oMax < 12) ? rangeCodes(oMin, oMax) : [];
    n.jurform = (f.jurform || []).map(String);
    n.namn = (f.namn || '').trim();
    Object.assign(n, {
      onlyActive: f.onlyActive !== false, respectReklamSparr: f.respectReklamSparr !== false, excludeTelSparr: !!f.excludeTelSparr,
      requirePhone: !!f.requirePhone, requireEmail: !!f.requireEmail, employerOnly: !!f.employerOnly, privateOnly: f.privateOnly !== false,
      startedAfter: f.startedAfter || null, startedBefore: f.startedBefore || null,
      maxScan: Math.min(Number(f.maxScan) || 30000, 200000),
    });
    if (n.sni.length > 400) throw new ApiError(400, `För många SNI-koder (${n.sni.length}). Snäva in urvalet.`);
    return n;
  }
  function matches(je, n) {
    if (n.onlyActive && je.ftgStat !== '1') return false;
    if (n.respectReklamSparr && je.reklamSparrTyp === 2) return false;
    if (n.excludeTelSparr && je.telefonSparrTyp && je.telefonSparrTyp !== 1) return false;
    if (n.requirePhone && !je.tel) return false;
    if (n.requireEmail && !je.epost) return false;
    if (n.employerOnly && je.arbGivStat !== '1') return false;
    if (n.privateOnly && !String(je.agKat || '').startsWith('4')) return false;
    if (n.kommun.length && !n.kommun.includes(je.kommunSate)) return false;
    if (n.lan.length && !n.lan.includes(je.lanSate)) return false;
    if (n.anstKl.length && !n.anstKl.includes(String(je.anstKl))) return false;
    if (n.omsKl.length && !n.omsKl.includes(String(je.omsKl))) return false;
    if (n.jurform.length && !n.jurform.includes(String(je.jurform))) return false;
    if (n.namn && !String(je.namn || '').toLowerCase().startsWith(n.namn.toLowerCase())) return false;
    if (n.sni.length) {
      const ng = je.naringsgrenar || [];
      const codes = n.sniAnyRank ? ng.map((x) => x.naringsgren) : ng.filter((x) => x.rangordning === 1).map((x) => x.naringsgren);
      if (!codes.some((c) => n.sni.includes(c))) return false;
    }
    const start = je.startDat ? je.startDat.slice(0, 10) : null;
    if (n.startedAfter && (!start || start < n.startedAfter)) return false;
    if (n.startedBefore && (!start || start > n.startedBefore)) return false;
    return true;
  }
  const DIM = {
    naringsgren: { key: 'sni', path: (v) => `/juridiskaenheter/naringsgren/${v}` },
    kommun: { key: 'kommun', path: (v) => `/juridiskaenheter/kommun/${v}` },
    lan: { key: 'lan', path: (v) => `/juridiskaenheter/lan/${v}` },
    anstalldaklass: { key: 'anstKl', path: (v) => `/juridiskaenheter/anstalldaklass/${v}` },
    omsattningsklass: { key: 'omsKl', path: (v) => `/juridiskaenheter/omsattningsklass/${v}` },
    juridiskform: { key: 'jurform', path: (v) => `/juridiskaenheter/juridiskform/${v}` },
    namn: { key: 'namn', path: (v) => `/juridiskaenheter/namn/${encodeURIComponent(v)}` },
  };
  async function planSearch(n, progress) {
    const cands = [];
    for (const [dim, d] of Object.entries(DIM)) {
      const vals = dim === 'namn' ? (n.namn ? [n.namn] : []) : n[d.key];
      if (!vals || !vals.length) continue;
      if (dim === 'lan' && n.kommun.length) continue;
      if (dim === 'naringsgren' && n.sniAnyRank) continue;
      if (vals.length > 400) continue;
      cands.push({ dim, vals });
    }
    if (!cands.length) throw new ApiError(400, 'Välj minst ett filter (bransch, kommun/län, storlek, omsättning, bolagsform eller namn).');
    let budget = 25;
    const ROUGH = { namn: 1e3, kommun: 5e4, naringsgren: 2e4, lan: 2e5, juridiskform: 5e5, omsattningsklass: 5e5, anstalldaklass: 5e5 };
    cands.sort((a, b) => a.vals.length - b.vals.length);
    for (const c of cands) {
      if (c.vals.length <= budget) {
        budget -= c.vals.length;
        const counts = [];
        for (const v of c.vals) {
          progress && progress(`Räknar företag (${c.dim})…`);
          const r = await scb(DIM[c.dim].path(v) + '/count');
          counts.push({ v, count: (r && r.count) || 0 });
        }
        c.parts = counts.filter((x) => x.count > 0);
        c.total = counts.reduce((s, x) => s + x.count, 0);
      } else {
        c.parts = c.vals.map((v) => ({ v, count: ROUGH[c.dim] / 10 }));
        c.total = ROUGH[c.dim] * c.vals.length / 10;
        c.estimated = true;
      }
    }
    cands.sort((a, b) => a.total - b.total);
    return cands;
  }
  async function runSearch(filters, progress) {
    const t0 = Date.now();
    const meta = await getMeta();
    const n = normalizeFilters(filters, meta);
    const plan = await planSearch(n, progress);
    const best = plan[0];
    let scanned = 0, truncated = false;
    const seen = new Set(), results = [];
    const target = Math.min(Math.round(best.total), n.maxScan);
    for (const part of [...best.parts].sort((a, b) => a.count - b.count)) {
      let cursor = null;
      do {
        if (scanned >= n.maxScan) { truncated = true; break; }
        progress && progress(`Hämtar företag… ${scanned.toLocaleString('sv-SE')} av ${best.estimated ? 'ca ' : ''}${target.toLocaleString('sv-SE')} genomgångna, ${results.length.toLocaleString('sv-SE')} träffar`);
        const page = await scb(DIM[best.dim].path(part.v) + '/full' + `?limit=${PAGE_LIMIT}` + (cursor != null ? `&cursorId=${cursor}` : ''));
        if (!page) break;
        for (const je of page.jes || []) {
          scanned++;
          if (seen.has(je.peOrgNr)) continue;
          seen.add(je.peOrgNr);
          if (matches(je, n)) results.push(je);
        }
        cursor = page.pagination && page.pagination.hasMore ? page.pagination.nextCursorId : null;
      } while (cursor != null);
      if (truncated) break;
    }
    const leads = loadLeads();
    const out = results.map((je) => enrich(je, meta, leads)).sort((a, b) => b.score - a.score);
    return { strategy: { dimension: best.dim, candidates: Math.round(best.total), estimated: !!best.estimated },
      scanned, truncated, matched: out.length, results: out, ms: Date.now() - t0 };
  }

  // Hämta en lista företag via organisationsnummer (t.ex. från jobbannonser) och filtrera lokalt.
  async function runByOrgnrs(orgnrs, filters, progress) {
    const t0 = Date.now();
    const meta = await getMeta();
    const n = normalizeFilters(filters, meta);
    n.kommun = []; n.lan = []; // geografi filtreras redan på annonsens arbetsplats
    const leads = loadLeads();
    const out = [];
    let i = 0;
    for (const nr of orgnrs) {
      i++;
      progress && progress(`Hämtar företagen från SCB… ${i} av ${orgnrs.length}`);
      const je = await scb(`/juridiskaenheter/16${nr}/full`).catch((e) => { if (e.status === 429) throw e; return null; });
      const rec = je && (je.jes ? je.jes[0] : je);
      if (!rec || !matches(rec, n)) continue;
      if ((rec.naringsgrenar || []).some((x) => x.rangordning === 1 && String(x.naringsgren).startsWith('78'))) continue; // bemanning/rekrytering
      out.push(enrich(rec, meta, leads));
    }
    out.sort((a, b) => b.score - a.score);
    return { strategy: { dimension: 'jobbannonser', candidates: orgnrs.length }, scanned: orgnrs.length, truncated: false, matched: out.length, results: out, ms: Date.now() - t0 };
  }

  // ---- poäng ----
  function scoreLead(je) {
    const reasons = []; let s = 0;
    const anst = Number(je.anstKl);
    if (anst >= 3 && anst <= 6) { s += 25; reasons.push('5–99 anställda (+25)'); }
    else if (anst === 2) { s += 15; reasons.push('1–4 anställda (+15)'); }
    else if (anst >= 7 && anst <= 8) { s += 15; reasons.push('100–499 anställda (+15)'); }
    const oms = Number(je.omsKl);
    if (oms >= 3 && oms <= 7) { s += 20; reasons.push('Omsättning 1–100 mkr (+20)'); }
    else if (oms === 2 || oms === 8) { s += 10; reasons.push('Omsättning 0,5–1 mkr / 100–500 mkr (+10)'); }
    if (je.tel) { s += 10; reasons.push('Telefon finns (+10)'); }
    if (je.epost) { s += 10; reasons.push('E-post finns (+10)'); }
    if (je.arbGivStat === '1') { s += 10; reasons.push('Registrerad arbetsgivare (+10)'); }
    if (String(je.jurform) === '49') { s += 10; reasons.push('Aktiebolag (+10)'); }
    if (je.startDat) {
      const days = (Date.now() - Date.parse(je.startDat)) / 864e5;
      if (days < 365) { s += 15; reasons.push('Startat senaste året (+15)'); }
      else if (days < 3 * 365) { s += 8; reasons.push('Startat senaste 3 åren (+8)'); }
    }
    return { score: Math.min(100, s), reasons };
  }
  const label = (list, kod) => { const h = (list || []).find((x) => String(x.kod) === String(kod)); return h ? h.klartext : kod; };
  function enrich(je, meta, leads) {
    const { score, reasons } = scoreLead(je);
    const primary = (je.naringsgrenar || []).find((x) => x.rangordning === 1) || je.primarNaringsgren;
    return {
      peOrgNr: je.peOrgNr, orgNr: je.orgNr, namn: je.foretagsnamn || je.namn, juridisktNamn: je.namn,
      adress: je.postAdress || {}, kommun: label(meta.kommun, je.kommunSate), lan: label(meta.lan, je.lanSate),
      anstalldaKlass: label(meta.anstKl, je.anstKl), anstKl: Number(je.anstKl),
      omsattningsKlass: label(meta.omsKl, je.omsKl), omsKl: Number(je.omsKl), omsAr: je.omsAr,
      jurform: label(meta.jurform, je.jurform),
      sni: primary ? primary.naringsgren : '', sniText: primary ? label(meta.naringsgren, primary.naringsgren) : '',
      naringsgrenar: (je.naringsgrenar || []).map((x) => ({ ...x, text: label(meta.naringsgren, x.naringsgren) })),
      tel: je.tel || '', epost: je.epost || '',
      telefonSparr: !!(je.telefonSparrTyp && je.telefonSparrTyp !== 1), epostSparr: je.epostSparrTyp === 2, reklamSparr: je.reklamSparrTyp === 2,
      startDat: je.startDat ? je.startDat.slice(0, 10) : '', aeAnt: je.aeAnt, arbetsgivare: je.arbGivStat === '1',
      score, reasons, saved: !!leads[je.peOrgNr],
    };
  }

  // ---- leads i localStorage ----
  const loadLeads = () => store.get(LS_LEADS, {});
  const saveLeadsMap = (m) => { if (!store.set(LS_LEADS, m)) throw new ApiError(500, 'Kunde inte spara i webbläsaren (lagringen full eller blockerad).'); };

  function toCsv(rows) {
    const cols = ['namn', 'orgNr', 'score', 'status', 'sni', 'sniText', 'anstalldaKlass', 'omsattningsKlass', 'kommun', 'lan',
      'gatuAdress', 'postNr', 'postOrt', 'tel', 'epost', 'telefonSparr', 'startDat', 'jobbannonser', 'webbplats', 'webbDoman', 'webbBehov', 'mobilPrestanda', 'webbProblem', 'rakenskapsar', 'omsattningKr', 'tillvaxtProcent', 'aretsResultatKr', 'medelantalAnstallda', 'kontaktperson', 'anteckningar'];
    const esc = (v) => { const s = v == null ? '' : String(v); return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const lines = [cols.join(';')];
    for (const r of rows) {
      const f = { ...r, gatuAdress: r.adress?.gatuAdress, postNr: r.adress?.postNr, postOrt: r.adress?.postOrt, telefonSparr: r.telefonSparr ? 'ja' : '' };
      lines.push(cols.map((c) => esc(f[c])).join(';'));
    }
    return '﻿' + lines.join('\r\n');
  }

  // ---- "router" som efterliknar server-API:t ----
  async function api(p, opts = {}) {
    const method = (opts.method || 'GET').toUpperCase();
    const body = opts.body && typeof opts.body === 'string' ? JSON.parse(opts.body) : opts.body;
    let m;
    if (p === '/api/meta') return getMeta();
    if (p === '/api/search') return runSearch(body, opts.progress);
    if (p === '/api/companies') return runByOrgnrs(body.orgnrs || [], body.filters || {}, opts.progress);
    if ((m = p.match(/^\/api\/company\/(\d{10,12})$/))) {
      const meta = await getMeta();
      const id = m[1].length === 10 ? '16' + m[1] : m[1];
      const je = await scb(`/juridiskaenheter/${id}/full`);
      if (!je) throw new ApiError(404, 'Hittades inte');
      const ae = await scb(`/arbetsstallen/peorgnr/${id}/full?limit=100`).catch(() => null);
      return { company: enrich(je.jes ? je.jes[0] : je, meta, loadLeads()), arbetsstallen: Array.isArray(ae) ? ae : (ae && (ae.aes || ae.arbetsstallen)) || [] };
    }
    if (p === '/api/leads' && method === 'GET') return Object.values(loadLeads());
    if (p === '/api/leads' && method === 'POST') {
      const items = Array.isArray(body) ? body : [body];
      const leads = loadLeads(); const now = new Date().toISOString();
      for (const it of items) {
        if (!it || !it.peOrgNr) continue;
        const prev = leads[it.peOrgNr] || { status: 'Ny', anteckningar: '', webbplats: '', kontaktperson: '', sparad: now };
        leads[it.peOrgNr] = { ...prev, ...it, uppdaterad: now };
      }
      saveLeadsMap(leads);
      return { ok: true };
    }
    if ((m = p.match(/^\/api\/leads\/(\d+)$/))) {
      const leads = loadLeads();
      if (method === 'DELETE') { delete leads[m[1]]; saveLeadsMap(leads); return { ok: true }; }
      if (method === 'PATCH') {
        if (!leads[m[1]]) throw new ApiError(404, 'Finns inte');
        for (const k of ['status', 'anteckningar', 'webbplats', 'kontaktperson']) if (k in body) leads[m[1]][k] = body[k];
        leads[m[1]].uppdaterad = new Date().toISOString();
        saveLeadsMap(leads);
        return leads[m[1]];
      }
    }
    throw new ApiError(404, 'Okänd väg ' + p);
  }

  function importLeads(arr) {
    const leads = loadLeads(); let n = 0;
    for (const l of arr || []) if (l && l.peOrgNr) { leads[l.peOrgNr] = { ...(leads[l.peOrgNr] || {}), ...l }; n++; }
    saveLeadsMap(leads);
    return n;
  }

  return { api, toCsv, getKey, setKey, importLeads, loadLeads };
})();
