/* Jobbannonser från Arbetsförmedlingen (JobTech JobSearch API, öppet, ingen nyckel). */
'use strict';
const JOBS = (() => {
  const BASE = 'https://jobsearch.api.jobtechdev.se';
  const LS_TERM = 'j2.jobs.term.';
  const TTL = 6 * 3600 * 1000;
  const MAX_PER_TERM = 1000;

  // Annonsområden. terms = sökord (en fråga per ord). re = krav på rubrik eller yrke,
  // så att annonser där ordet bara nämns i förbifarten inte räknas.
  const CATS = [
    { id: 'marknad', label: 'Marknadsföring', on: true,
      terms: ['marknadsförare', 'marknadskoordinator', 'marknadsansvarig', 'marknadschef', 'marknadsassistent', 'marketing manager', 'digital marknadsföring'],
      re: /marknad|marketing|growth|varumärke|brand/i },
    { id: 'digitalt', label: 'Digitalt & sociala medier', on: true,
      terms: ['sociala medier', 'social media', 'kommunikatör', 'content creator', 'SEO', 'copywriter', 'webbredaktör'],
      re: /sociala medier|social media|\bsome\b|seo|sem\b|content|digital|kommunikat|copywriter|webbredakt|innehåll/i },
    { id: 'webb', label: 'Webb & e-handel', on: true,
      terms: ['webbutvecklare', 'e-handel', 'e-handelsansvarig', 'e-commerce', 'webbshop', 'wordpress', 'frontendutvecklare'],
      re: /webb|\bweb\b|e-handel|ehandel|e-com|ecom|frontend|front-end|wordpress|shopify|webshop/i },
    { id: 'grafisk', label: 'Grafisk design & foto', on: false,
      terms: ['grafisk formgivare', 'grafisk designer', 'art director', 'fotograf', 'videoproducent', 'motion designer'],
      re: /grafisk|design|art director|foto|video|film|motion/i },
    { id: 'salj', label: 'Sälj & affärsutveckling', on: false,
      terms: ['innesäljare', 'säljare', 'key account manager', 'affärsutvecklare', 'account manager'],
      re: /sälj|sales|account|affärsutveckl|business develop/i },
  ];

  const ls = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  };

  async function get(path) {
    let res;
    try { res = await fetch(BASE + path, { headers: { accept: 'application/json' } }); }
    catch { throw new Error('Kunde inte nå Arbetsförmedlingens annons-API (nätverksfel).'); }
    if (!res.ok) throw new Error(`Arbetsförmedlingens API svarade ${res.status}.`);
    return res.json();
  }

  const compact = (h) => ({
    id: h.id, headline: h.headline || '', yrke: h.occupation?.label || '',
    orgnr: String(h.employer?.organization_number || '').replace(/\D/g, ''),
    arbetsgivare: h.employer?.name || '',
    kommun: h.workplace_address?.municipality_code || '', lan: h.workplace_address?.region_code || '',
    ort: h.workplace_address?.municipality || '',
    publicerad: (h.publication_date || '').slice(0, 10), sista: (h.application_deadline || '').slice(0, 10),
    url: h.webpage_url || `https://arbetsformedlingen.se/platsbanken/annonser/${h.id}`,
  });

  // Rensa gamla sökordscacher så att lagringen inte fylls
  function prune() {
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (!k || !k.startsWith(LS_TERM)) continue;
        const v = ls.get(k, null);
        if (!v || Date.now() - v.t > TTL) localStorage.removeItem(k);
      }
      localStorage.removeItem('j2.jobs.v1'); // gammalt format
    } catch {}
  }

  const mem = new Map();
  async function fetchTerm(term) {
    const key = LS_TERM + term.toLowerCase();
    const m = mem.get(key) || ls.get(key, null);
    if (m && Date.now() - m.t < TTL) { mem.set(key, m); return m.ads; }
    const ads = [];
    let offset = 0, total = Infinity;
    while (offset < Math.min(total, MAX_PER_TERM)) {
      const d = await get(`/search?q=${encodeURIComponent(term)}&limit=100&offset=${offset}`);
      total = d.total?.value ?? 0;
      for (const h of d.hits || []) { const a = compact(h); if (a.orgnr) ads.push(a); }
      if (!(d.hits || []).length) break;
      offset += 100;
    }
    const v = { t: Date.now(), ads };
    mem.set(key, v);
    ls.set(key, v);
    return ads;
  }

  const parseTerms = (s) => [...new Set(String(s || '').split(/[,;\n]/).map((x) => x.trim()).filter((x) => x.length >= 2))].slice(0, 10);

  // config = { cats: ['marknad', ...], terms: ['Fortnox', ...] }
  async function load(config, progress) {
    prune();
    const tasks = [];
    for (const id of config.cats || []) {
      const cat = CATS.find((c) => c.id === id);
      if (cat) for (const t of cat.terms) tasks.push({ term: t, tag: cat.id, re: cat.re });
    }
    for (const t of config.terms || []) tasks.push({ term: t, tag: 'q:' + t, re: null });
    const byId = new Map();
    let done = 0, next = 0;
    const run = async () => {
      while (next < tasks.length) {
        const task = tasks[next++];
        const ads = await fetchTerm(task.term);
        for (const a of ads) {
          if (task.re && !task.re.test(a.headline) && !task.re.test(a.yrke)) continue;
          const cur = byId.get(a.id) || { ...a, cats: [] };
          if (!cur.cats.includes(task.tag)) cur.cats.push(task.tag);
          byId.set(a.id, cur);
        }
        done++;
        progress && progress(`Hämtar jobbannonser från Arbetsförmedlingen… ${done} av ${tasks.length} sökord`);
      }
    };
    await Promise.all([run(), run(), run()]);
    return [...byId.values()];
  }

  function index(ads) {
    const m = new Map();
    for (const a of ads) { if (!m.has(a.orgnr)) m.set(a.orgnr, []); m.get(a.orgnr).push(a); }
    return m;
  }

  // Alla aktuella annonser från en arbetsgivare (alla yrken)
  async function employerAds(orgnr) {
    const d = await get(`/search?employer=${encodeURIComponent(orgnr)}&limit=50`);
    return (d.hits || []).map(compact).filter((a) => a.orgnr === orgnr);
  }

  const catLabel = (id) => (id.startsWith('q:') ? `"${id.slice(2)}"` : (CATS.find((c) => c.id === id) || {}).label || id);

  return { CATS, load, index, employerAds, catLabel, parseTerms };
})();
