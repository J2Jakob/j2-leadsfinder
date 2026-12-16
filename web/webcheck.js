/* Steg 1: hitta webbplats via e-postdomän. Steg 2: analysera den med Google PageSpeed Insights. */
'use strict';
const WEB = (() => {
  const LS_GKEY = 'j2.googleKey', LS_DOMAINS = 'j2.domains', LS_PREFIX = 'j2.web.';
  const TTL = 14 * 864e5;
  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };

  // Vanliga e-post-/internetleverantörer: ger ingen egen domän
  const WEBMAIL = new Set(`gmail.com googlemail.com hotmail.com hotmail.se hotmail.co.uk outlook.com outlook.se live.com live.se msn.com
    yahoo.com yahoo.se ymail.com icloud.com me.com mac.com aol.com protonmail.com proton.me pm.me gmx.com gmx.net gmx.de mail.com
    telia.com telia.se bredband.net bredband2.com bredband.com comhem.se tele2.se spray.se passagen.se swipnet.se home.se glocalnet.net
    bahnhof.se ownit.se tiscali.se tele2.com bostream.nu chello.se algonet.se privat.se hem.utfors.se live.dk hotmail.dk hotmail.no
    online.no yandex.com yandex.ru mail.ru qq.com 163.com`.split(/\s+/).filter(Boolean));

  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ');
  const STOP = new Set(['ab', 'aktiebolag', 'hb', 'kb', 'handelsbolag', 'i', 'och', 'the', 'sverige', 'sweden', 'svenska', 'group', 'publ', 'firma', 'ek', 'for', 'ekonomisk', 'forening']);

  function cleanDomain(d) {
    d = String(d || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[\/?#].*$/, '').replace(/^www\./, '').replace(/^mail\./, '');
    return /^[a-z0-9åäö.-]+\.[a-z]{2,}$/.test(d) ? d : '';
  }

  // Hur troligt är det att domänen hör till företaget?
  function confidence(domain, name) {
    const label = norm(domain.split('.')[0]).replace(/ /g, '');
    const words = norm(name).split(' ').filter((w) => w.length >= 3 && !STOP.has(w));
    const compact = words.join('');
    if (!label) return 'osäker';
    if (compact && (compact.includes(label) || label.includes(compact))) return 'hög';
    if (words.some((w) => w.length >= 4 && label.includes(w))) return 'hög';
    return 'osäker';
  }

  function overrides() { return ls.get(LS_DOMAINS, {}); }
  function setOverride(peOrgNr, domain) {
    const o = overrides();
    if (domain === null) delete o[peOrgNr]; else o[peOrgNr] = domain;
    ls.set(LS_DOMAINS, o);
  }

  // Webbinfo för en rad: { domain, own, source, confidence, analysis }
  function info(row) {
    const o = overrides()[row.peOrgNr];
    if (o !== undefined) {
      const d = cleanDomain(o);
      return { domain: d, own: !!d, source: 'manuell', confidence: d ? 'hög' : '', analysis: d ? cached(d) : null };
    }
    const fromSite = cleanDomain(row.webbplats);
    if (fromSite) return { domain: fromSite, own: true, source: 'sparad', confidence: 'hög', analysis: cached(fromSite) };
    const email = String(row.epost || '').trim().toLowerCase();
    const at = email.lastIndexOf('@');
    if (at < 0) return { domain: '', own: false, source: 'ingen e-post', confidence: '', analysis: null };
    const d = cleanDomain(email.slice(at + 1));
    if (!d || WEBMAIL.has(d)) return { domain: '', own: false, source: 'webbmejl', mailDomain: d, confidence: '', analysis: null };
    return { domain: d, own: true, source: 'e-post', confidence: confidence(d, row.namn + ' ' + (row.juridisktNamn || '')), analysis: cached(d) };
  }

  function cached(domain) {
    const c = ls.get(LS_PREFIX + domain, null);
    return c && Date.now() - c.t < TTL ? c.r : null;
  }

  // ---------- PageSpeed ----------
  const getGoogleKey = () => ls.get(LS_GKEY, '');
  const setGoogleKey = (k) => ls.set(LS_GKEY, String(k || '').trim());

  const pct = (x) => (typeof x === 'number' ? Math.round(x * 100) : null);

  function parsePsi(json, domain) {
    const lr = json.lighthouseResult || {};
    const a = lr.audits || {};
    const c = lr.categories || {};
    const r = {
      status: 'ok', domain,
      finalUrl: lr.finalDisplayedUrl || lr.finalUrl || ('https://' + domain),
      scores: { perf: pct(c.performance?.score), seo: pct(c.seo?.score), a11y: pct(c.accessibility?.score), bp: pct(c['best-practices']?.score) },
      https: a['is-on-https'] ? a['is-on-https'].score === 1 : null,
      viewport: a['viewport'] ? a['viewport'].score === 1 : null,
      metaDesc: a['meta-description'] ? a['meta-description'].score === 1 : null,
      title: a['document-title'] ? a['document-title'].score === 1 : null,
      lcp: a['largest-contentful-paint']?.displayValue || '',
      lcpMs: a['largest-contentful-paint']?.numericValue ?? null,
      cms: (lr.stackPacks || []).map((s) => s.title || s.id),
      analyzedAt: new Date().toISOString(),
    };
    if (lr.runtimeError && lr.runtimeError.code && lr.runtimeError.code !== 'NO_ERROR') {
      return { status: 'down', domain, error: lr.runtimeError.message || lr.runtimeError.code, analyzedAt: r.analyzedAt };
    }
    return withBadScore(r);
  }

  // "Dålig hemsida"-poäng: 0 = toppsajt, 100 = stort förbättringsbehov
  function withBadScore(r) {
    const issues = []; let s = 0;
    const add = (pts, txt) => { s += pts; issues.push(txt); };
    const { perf, seo, a11y, bp } = r.scores;
    if (r.https === false) add(20, 'Ingen HTTPS (osäker anslutning)');
    if (r.viewport === false) add(25, 'Inte mobilanpassad');
    if (perf != null) { if (perf < 50) add(30, `Långsam på mobil (${perf}/100)`); else if (perf < 90) add(15, `Medelsnabb på mobil (${perf}/100)`); }
    if (r.lcpMs != null && r.lcpMs > 4000) add(5, `Huvudinnehållet laddar på ${r.lcp}`);
    if (seo != null && seo < 80) add(15, `Svag teknisk SEO (${seo}/100)`);
    if (a11y != null && a11y < 80) add(10, `Brister i tillgänglighet (${a11y}/100)`);
    if (bp != null && bp < 80) add(10, `Brister i bästa praxis (${bp}/100)`);
    if (r.metaDesc === false) add(5, 'Saknar metabeskrivning');
    if (r.title === false) add(5, 'Saknar sidtitel');
    r.badScore = Math.min(100, s);
    r.issues = issues;
    return r;
  }

  const DOWN_RE = /FAILED_DOCUMENT_REQUEST|ERRORED_DOCUMENT_REQUEST|DNS_FAILURE|NO_FCP|NOT_HTML|INSECURE_DOCUMENT|Unable to process|unreachable|resolve/i;

  class QuotaError extends Error {}

  async function analyze(domain, { force = false } = {}) {
    domain = cleanDomain(domain);
    if (!domain) throw new Error('Ogiltig domän');
    if (!force) { const c = cached(domain); if (c) return c; }
    const key = getGoogleKey();
    const q = new URLSearchParams({ url: 'https://' + domain, strategy: 'mobile', locale: 'sv' });
    for (const cat of ['performance', 'seo', 'accessibility', 'best-practices']) q.append('category', cat);
    if (key) q.set('key', key);
    let res;
    try { res = await fetch('https://www.googleapis.com/pagespeedonline/v5/runPagespeed?' + q); }
    catch { throw new Error('Kunde inte nå Google PageSpeed (nätverksfel).'); }
    const json = await res.json().catch(() => ({}));
    let r;
    if (res.status === 429) throw new QuotaError(key ? 'Google-kvoten för PageSpeed är slut för idag.' : 'Gratiskvoten utan nyckel är slut. Lägg in en Google API-nyckel under Inställningar.');
    if (res.status === 400 && /API key not valid|API_KEY_INVALID/i.test(json.error?.message || '')) throw new QuotaError('Google API-nyckeln är ogiltig. Kontrollera den under Inställningar.');
    if (res.status === 403) throw new QuotaError('Google nekade anropet. Kontrollera att PageSpeed Insights API är aktiverat för nyckeln.');
    if (!res.ok) {
      const msg = json.error?.message || res.statusText;
      if (DOWN_RE.test(msg)) r = { status: 'down', domain, error: msg, analyzedAt: new Date().toISOString() };
      else throw new Error('PageSpeed: ' + msg);
    } else r = parsePsi(json, domain);
    ls.set(LS_PREFIX + domain, { t: Date.now(), r });
    return r;
  }

  // Kör flera analyser, högst 2 samtidigt. onEach(domain, result|error)
  async function analyzeMany(domains, onEach, { force = false } = {}) {
    const list = [...new Set(domains.map(cleanDomain).filter(Boolean))];
    let i = 0, stop = null;
    const worker = async () => {
      while (i < list.length && !stop) {
        const d = list[i++];
        try { onEach(d, await analyze(d, { force })); }
        catch (e) { if (e instanceof QuotaError) stop = e; onEach(d, null, e); }
      }
    };
    await Promise.all([worker(), worker()]);
    if (stop) throw stop;
    return list.length;
  }

  // Sorteringsvärde: hög = större webbmöjlighet
  function opportunity(w) {
    if (!w) return -1;
    if (!w.own) return w.source === 'ingen e-post' ? -1 : 70;
    if (w.analysis) return w.analysis.status === 'down' ? 90 : (w.analysis.badScore ?? -1);
    return -1;
  }

  return { info, analyze, analyzeMany, cleanDomain, setOverride, getGoogleKey, setGoogleKey, opportunity, confidence, parsePsi, cached };
})();
