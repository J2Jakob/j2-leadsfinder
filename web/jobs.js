/* Steg 3: jobbannonser från Arbetsförmedlingen (JobTech JobSearch API, öppet, ingen nyckel). */
'use strict';
const JOBS = (() => {
  const BASE = 'https://jobsearch.api.jobtechdev.se';
  const LS = 'j2.jobs.v1';
  const TTL = 6 * 3600 * 1000;

  // Kategorier som tyder på att företaget behöver digital hjälp. terms = sökord (en fråga per ord),
  // re = krav på rubrik/yrke för att undvika träffar där ordet bara nämns i texten.
  const CATS = [
    { id: 'marknad', label: 'Marknadsföring', terms: ['marknadsförare', 'marknadskoordinator', 'marknadsansvarig', 'marknadschef', 'marknadsassistent', 'marketing manager', 'digital marknadsföring'],
      re: /marknad|marketing|growth|varumärke|brand/i },
    { id: 'digitalt', label: 'Digitalt & sociala medier', terms: ['sociala medier', 'social media', 'kommunikatör', 'content creator', 'SEO', 'copywriter', 'webbredaktör'],
      re: /sociala medier|social media|\bsome\b|seo|sem\b|content|digital|kommunikat|copywriter|webbredakt|innehåll/i },
    { id: 'webb', label: 'Webb & e-handel', terms: ['webbutvecklare', 'e-handel', 'e-handelsansvarig', 'e-commerce', 'webbshop', 'wordpress', 'frontendutvecklare'],
      re: /webb|\bweb\b|e-handel|ehandel|e-com|ecom|frontend|front-end|wordpress|shopify|webshop/i },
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

  let mem = null;
  // Hämtar alla aktuella annonser i kategorierna (hela Sverige), cachas 6 h.
  async function load(progress, { force = false } = {}) {
    if (!force && mem && Date.now() - mem.t < TTL) return mem.ads;
    const c = !force && ls.get(LS, null);
    if (c && Date.now() - c.t < TTL) { mem = c; return c.ads; }
    const byId = new Map();
    const tasks = CATS.flatMap((cat) => cat.terms.map((term) => ({ cat, term })));
    let done = 0;
    const runOne = async ({ cat, term }) => {
      let offset = 0, total = Infinity;
      while (offset < Math.min(total, 1000)) {

        const d = await get(`/search?q=${encodeURIComponent(term)}&limit=100&offset=${offset}`);
        total = d.total?.value ?? 0;
        for (const h of d.hits || []) {
          if (!cat.re.test(h.headline || '') && !cat.re.test(h.occupation?.label || '')) continue;
          const a = byId.get(h.id) || { ...compact(h), cats: [] };
          if (!a.cats.includes(cat.id)) a.cats.push(cat.id);
          byId.set(h.id, a);
        }
        offset += 100;
        if (!(d.hits || []).length) break;
      }
      done++;
      progress && progress(`Hämtar jobbannonser från Arbetsförmedlingen… ${done} av ${tasks.length} sökord`);
    };
    let next = 0;
    await Promise.all([0, 1, 2].map(async () => { while (next < tasks.length) await runOne(tasks[next++]); }));
    mem = { t: Date.now(), ads: [...byId.values()].filter((a) => a.orgnr) };
    ls.set(LS, mem);
    return mem.ads;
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

  const catLabel = (id) => (CATS.find((c) => c.id === id) || {}).label || id;
  const loadedAt = () => (mem ? new Date(mem.t) : null);

  return { CATS, load, index, employerAds, catLabel, loadedAt };
})();
