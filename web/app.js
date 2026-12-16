'use strict';
/* J2 Leadsfinder – frontend (vanilla JS) */

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATUSES = ['Ny', 'Kontaktad', 'Möte bokat', 'Offert skickad', 'Kund', 'Ej intresserad'];
const PAGE_SIZE = 100;

const state = {
  meta: null,
  sni: [],      // valda koder/prefix
  lan: [],
  kommun: [],
  results: [],
  view: [],
  sort: { key: 'score', asc: false },
  page: 0,
  selected: new Set(),
  leads: [],
  stage: 'Alla',
  jobIdx: null,
};

const isoDaysAgo = (d) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10);

// Snabbval – justera fritt efter J2 Digitals målgrupper.
const PRESETS = {
  'Restauranger, caféer & barer': { sni: ['561', '562', '563'], anstKlMin: 2, requirePhone: false },
  'Hantverkare & bygg (1–49 anst.)': { sni: ['41', '43'], anstKlMin: 2, anstKlMax: 5 },
  'Skönhet, frisör & hälsa': { sni: ['962', '86230', '86950', '93130'], anstKlMin: 2 },
  'Fastighetsmäklare': { sni: ['68310'] },
  'Redovisning, revision & juridik': { sni: ['6920', '6910'], anstKlMin: 2 },
  'Detaljhandel & e-handel (5–49 anst.)': { sni: ['47'], anstKlMin: 3, anstKlMax: 5 },
  'Hotell, vandrarhem & boende': { sni: ['55'] },
  'Etablerade SMB: 10–49 anst., 10–50 mkr': { anstKlMin: 4, anstKlMax: 5, omsKlMin: 5, omsKlMax: 6, jurform: ['49'], maxScan: 100000 },
  'Nystartade aktiebolag (senaste 12 mån) i Stockholms län': { lan: ['01'], jurform: ['49'], startedAfter: isoDaysAgo(365), maxScan: 100000 },
};

// ---------- API (körs i webbläsaren, se backend.js) ----------
const api = (path, opts = {}) => SCB.api(path, opts);

function download(name, text, type = 'text/csv;charset=utf-8') {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type })), download: name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

// ---------- API-nyckel ----------
function showKeyDialog(msg) {
  $('#keyMsg').innerHTML = msg || '';
  $('#keyInput').value = SCB.getKey();
  $('#gkeyInput').value = WEB.getGoogleKey();
  $('#bvUrlInput').value = FIN.getTokenUrl();
  $('#keyDialog').classList.remove('hidden');
  $('#keyInput').focus();
}
function setupKeyDialog() {
  $('#keyBtn').onclick = () => showKeyDialog();
  $('#keyCancel').onclick = () => $('#keyDialog').classList.add('hidden');
  $('#keyForm').onsubmit = async (e) => {
    e.preventDefault();
    SCB.setKey($('#keyInput').value);
    WEB.setGoogleKey($('#gkeyInput').value);
    FIN.setTokenUrl($('#bvUrlInput').value);
    $('#keyDialog').classList.add('hidden');
    if (!state.meta) init();
  };
}

// ---------- Init ----------
let booted = false;
async function init() {
  if (!booted) { setupKeyDialog(); booted = true; }
  if (!SCB.getKey()) { showKeyDialog('Välkommen! Ange API-nyckeln du fått från SCB för att börja. Den sparas bara i den här webbläsaren.'); setStatus('Ange din API-nyckel för att börja.'); return; }
  setStatus('<span class="spinner"></span>Hämtar kodtabeller från SCB…');
  try {
    state.meta = await api('/api/meta');
  } catch (e) {
    setStatus(`<span class="error">Kunde inte hämta kodtabeller: ${esc(e.message)}</span>`);
    if (e.status === 401 || e.status === 403) showKeyDialog(`<span class="error">${esc(e.message)}</span>`);
    return;
  }
  const m = state.meta;
  if (m.senasteUppdatering) $('#updated').textContent = 'Registret uppdaterat ' + new Date(m.senasteUppdatering).toLocaleString('sv-SE');

  // presets
  for (const name of Object.keys(PRESETS)) $('#preset').add(new Option(name, name));
  $('#preset').onchange = (e) => { const v = e.target.value; if (v) { applyPreset(PRESETS[v]); e.target.value = v; } };

  // län
  for (const l of m.lan.filter((x) => x.kod !== '00')) $('#lanSelect').add(new Option(l.klartext, l.kod));
  $('#lanSelect').onchange = (e) => { if (e.target.value && !state.lan.includes(e.target.value)) state.lan.push(e.target.value); e.target.value = ''; renderChips(); };

  // storlek/omsättning
  for (const sel of ['#anstMin', '#anstMax']) for (const a of m.anstKl) $(sel).add(new Option(a.klartext.replace(' anställda', ''), a.kod));
  for (const sel of ['#omsMin', '#omsMax']) for (const o of m.omsKl) $(sel).add(new Option(o.klartext, o.kod));
  $('#anstMax').value = String(m.anstKl.at(-1).kod);
  $('#omsMax').value = String(m.omsKl.at(-1).kod);

  for (const j of m.jurform) $('#jurform').add(new Option(`${j.klartext} (${j.kod})`, j.kod));

  setupAutocomplete($('#sniSearch'), $('#sniSuggest'), (q) => sniSuggestions(q), (kod) => { if (!state.sni.includes(kod)) state.sni.push(kod); renderChips(); });
  setupAutocomplete($('#kommunSearch'), $('#kommunSuggest'), (q) => { const ql = q.trim().toLowerCase(); if (!ql) return [];
    return m.kommun.filter((k) => k.kod !== '0000' && k.klartext.toLowerCase().includes(ql))
      .sort((a, b) => (b.klartext.toLowerCase().startsWith(ql) - a.klartext.toLowerCase().startsWith(ql)) || a.klartext.localeCompare(b.klartext, 'sv')).slice(0, 30)
    .map((k) => ({ value: k.kod, html: esc(k.klartext) })); }, (kod) => { if (!state.kommun.includes(kod)) state.kommun.push(kod); renderChips(); });

  $('#searchBtn').onclick = search;
  $('#resetBtn').onclick = resetFilters;
  $('#quickFilter').oninput = () => { state.page = 0; applyView(); };
  $('#selectAll').onchange = (e) => { pageRows().forEach((r) => e.target.checked ? state.selected.add(r.peOrgNr) : state.selected.delete(r.peOrgNr)); renderResults(); };
  $('#saveSelected').onclick = saveSelected;
  $('#analyzeBtn').onclick = analyzeWeb;
  setupHelp();
  $('#finBtn').onclick = fetchFinMany;
  setupJobFilters();
  $('#webFilter').onchange = () => { state.page = 0; applyView(); };
  $('#exportResults').onclick = exportResults;
  $$('#resultTable th[data-sort]').forEach((th) => th.onclick = () => {
    const k = th.dataset.sort;
    state.sort = { key: k, asc: state.sort.key === k ? !state.sort.asc : (k === 'namn' || k === 'kommun' || k === 'sniText') };
    applyView();
  });
  $$('.tab').forEach((t) => t.onclick = () => switchView(t.dataset.view));
  $('#drawerClose').onclick = closeDrawer;
  $('#drawer').onclick = (e) => { if (e.target.id === 'drawer') closeDrawer(); };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDrawer(); });
  $('#leadFilter').oninput = renderLeads;
  $('#leadsCsv').onclick = () => download(`mina-leads-${today()}.csv`, SCB.toCsv(state.leads.map(webCsvFields)));
  $('#leadsBackup').onclick = () => download(`j2-leads-backup-${today()}.json`, JSON.stringify(state.leads, null, 2), 'application/json');
  $('#leadsImport').onchange = async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try { const n = SCB.importLeads(JSON.parse(await f.text())); await loadLeads(); alert(`${n} leads importerade.`); }
    catch (err) { alert('Kunde inte läsa filen: ' + err.message); }
    e.target.value = '';
  };

  await loadLeads();
  setStatus('Välj filter till vänster (eller ett snabbval) och klicka <b>Sök leads</b>.');
}

function sniSuggestions(q) {
  const m = state.meta;
  q = q.trim();
  if (!q) return [];
  const out = [];
  if (/^\d{1,5}$/.test(q)) {
    const n = m.naringsgren.filter((x) => x.kod.startsWith(q)).length;
    if (n > 1) out.push({ value: q, html: `<b>Alla koder som börjar på ${esc(q)}</b> <span class="muted">(${n} st)</span>` });
  }
  if (/^[A-U]$/i.test(q)) {
    const av = m.naringsgren.find((x) => x.avdelningKod === q.toUpperCase());
    if (av) out.push({ value: q.toUpperCase(), html: `<b>Avdelning ${esc(q.toUpperCase())}</b>: ${esc(av.avdelningText)}` });
  }
  const ql = q.toLowerCase();
  for (const x of m.naringsgren) {
    if (x.kod === '00000') continue;
    if (x.kod.startsWith(q) || x.klartext.toLowerCase().includes(ql)) out.push({ value: x.kod, html: `<code>${x.kod}</code>${esc(x.klartext)}` });
    if (out.length > 40) break;
  }
  return out;
}

function setupAutocomplete(input, box, source, onPick) {
  let items = [], hl = -1;
  const render = () => {
    box.innerHTML = items.map((it, i) => `<div data-i="${i}" class="${i === hl ? 'hl' : ''}">${it.html}</div>`).join('');
  };
  input.addEventListener('input', () => { items = source(input.value); hl = items.length ? 0 : -1; render(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { hl = Math.min(items.length - 1, hl + 1); render(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { hl = Math.max(0, hl - 1); render(); e.preventDefault(); }
    else if (e.key === 'Enter' && hl >= 0) { onPick(items[hl].value); input.value = ''; items = []; render(); e.preventDefault(); }
  });
  box.addEventListener('mousedown', (e) => {
    const d = e.target.closest('[data-i]');
    if (!d) return;
    onPick(items[d.dataset.i].value); input.value = ''; items = []; render(); e.preventDefault();
  });
  input.addEventListener('blur', () => setTimeout(() => { items = []; render(); }, 150));
}

function sniLabel(code) {
  const m = state.meta;
  const exact = m.naringsgren.find((x) => x.kod === code);
  if (exact) return `${code} ${exact.klartext}`;
  if (/^[A-U]$/.test(code)) return `Avd. ${code}: ${(m.naringsgren.find((x) => x.avdelningKod === code) || {}).avdelningText || ''}`;
  const n = m.naringsgren.filter((x) => x.kod.startsWith(code));
  return `${code}* (${n.length} koder${n[0] ? ', t.ex. ' + n[0].klartext : ''})`;
}

function renderChips() {
  const m = state.meta;
  const chip = (arr, val, label) => `<span class="chip" title="${esc(label)}"><span>${esc(label)}</span><button data-arr="${arr}" data-val="${esc(val)}">×</button></span>`;
  $('#sniChips').innerHTML = state.sni.map((c) => chip('sni', c, sniLabel(c))).join('');
  $('#lanChips').innerHTML = state.lan.map((c) => chip('lan', c, (m.lan.find((x) => x.kod === c) || {}).klartext || c)).join('');
  $('#kommunChips').innerHTML = state.kommun.map((c) => chip('kommun', c, (m.kommun.find((x) => x.kod === c) || {}).klartext || c)).join('');
  $$('.chip button').forEach((b) => b.onclick = () => { state[b.dataset.arr] = state[b.dataset.arr].filter((v) => v !== b.dataset.val); renderChips(); });
}

function resetFilters() {
  state.sni = []; state.lan = []; state.kommun = [];
  $('#anstMin').value = '0'; $('#anstMax').value = String(state.meta.anstKl.at(-1).kod);
  $('#omsMin').value = '0'; $('#omsMax').value = String(state.meta.omsKl.at(-1).kod);
  $$('#jurform option').forEach((o) => (o.selected = false));
  for (const id of ['startedAfter', 'startedBefore', 'namn']) $('#' + id).value = '';
  for (const [id, v] of Object.entries({ onlyActive: true, privateOnly: true, respectReklamSparr: true, excludeTelSparr: false, employerOnly: false, requirePhone: false, requireEmail: false, sniAnyRank: false })) $('#' + id).checked = v;
  $('#maxScan').value = '30000';
  $('#preset').value = '';
  renderChips();
}

function applyPreset(p) {
  const keepGeo = { lan: state.lan, kommun: state.kommun };
  resetFilters();
  state.sni = [...(p.sni || [])];
  state.lan = p.lan ? [...p.lan] : keepGeo.lan;
  state.kommun = keepGeo.kommun;
  if (p.anstKlMin != null) $('#anstMin').value = String(p.anstKlMin);
  if (p.anstKlMax != null) $('#anstMax').value = String(p.anstKlMax);
  if (p.omsKlMin != null) $('#omsMin').value = String(p.omsKlMin);
  if (p.omsKlMax != null) $('#omsMax').value = String(p.omsKlMax);
  if (p.jurform) $$('#jurform option').forEach((o) => (o.selected = p.jurform.includes(o.value)));
  if (p.startedAfter) $('#startedAfter').value = p.startedAfter;
  if (p.requirePhone) $('#requirePhone').checked = true;
  if (p.maxScan) $('#maxScan').value = String(p.maxScan);
  renderChips();
}

function collectFilters() {
  return {
    sni: state.sni, sniAnyRank: $('#sniAnyRank').checked,
    lan: state.lan, kommun: state.kommun,
    anstKlMin: Number($('#anstMin').value), anstKlMax: Number($('#anstMax').value),
    omsKlMin: Number($('#omsMin').value), omsKlMax: Number($('#omsMax').value),
    jurform: $$('#jurform option').filter((o) => o.selected).map((o) => o.value),
    startedAfter: $('#startedAfter').value || null, startedBefore: $('#startedBefore').value || null,
    namn: $('#namn').value,
    onlyActive: $('#onlyActive').checked, privateOnly: $('#privateOnly').checked,
    respectReklamSparr: $('#respectReklamSparr').checked, excludeTelSparr: $('#excludeTelSparr').checked,
    employerOnly: $('#employerOnly').checked, requirePhone: $('#requirePhone').checked, requireEmail: $('#requireEmail').checked,
    maxScan: Number($('#maxScan').value),
  };
}

// ---------- Sök ----------
const DIM_LABEL = { naringsgren: 'bransch', kommun: 'kommun', lan: 'län', anstalldaklass: 'storleksklass', omsattningsklass: 'omsättningsklass', juridiskform: 'bolagsform', namn: 'namn' };

async function search() {
  const btn = $('#searchBtn');
  btn.disabled = true;
  setStatus('<span class="spinner"></span>Söker i SCB:s register… (stora urval kan ta en stund)');
  try {
    if ($('#jobMode').value === 'only') { await searchByJobs(); return; }
    const r = await api('/api/search', { method: 'POST', body: collectFilters(), progress: (t) => setStatus('<span class="spinner"></span>' + esc(t)) });
    state.results = r.results.map((x) => attachJobs(attachWeb(x)));
    state.selected.clear();
    state.page = 0;
    const fmt = (n) => n.toLocaleString('sv-SE');
    let msg = `<b>${fmt(r.matched)}</b> leads hittade. Gick igenom ${fmt(r.scanned)} av ${r.strategy.estimated ? 'uppskattningsvis ' : ''}${fmt(r.strategy.candidates)} företag (urval på ${DIM_LABEL[r.strategy.dimension]}) på ${(r.ms / 1000).toFixed(1)} s.`;
    if (r.truncated) msg += ` <span class="error">Urvalet var för stort, så bara en del gicks igenom. Lägg till fler filter (t.ex. kommun eller bransch) eller höj max poster.</span>`;
    setStatus(msg);
    applyView();
    await matchJobs(msg);
  } catch (e) {
    setStatus(`<span class="error">${esc(e.message)}</span>`);
    if (e.status === 401 || e.status === 403) showKeyDialog(`<span class="error">${esc(e.message)}</span>`);
  } finally {
    btn.disabled = false;
  }
}

function applyView() {
  const q = $('#quickFilter').value.trim().toLowerCase();
  let rows = state.results;
  if (q) rows = rows.filter((r) => [r.namn, r.juridisktNamn, r.orgNr, r.sniText, r.kommun, r.adress.postOrt, r.epost, r.webb?.domain].join(' ').toLowerCase().includes(q));
  const wf = $('#webFilter').value;
  if (wf === 'own') rows = rows.filter((r) => r.webb?.own);
  else if (wf === 'none') rows = rows.filter((r) => r.webb && !r.webb.own && r.webb.source === 'webbmejl');
  else if (wf === 'analyzed') rows = rows.filter((r) => r.webb?.analysis);
  else if (wf === 'needs') rows = rows.filter((r) => r.webbSort >= 40);
  else if (wf === 'jobs') rows = rows.filter((r) => r.jobb?.length);
  else if (wf === 'growth') rows = rows.filter((r) => r.tillvaxt != null && r.tillvaxt >= 10);
  const { key, asc } = state.sort;
  rows = [...rows].sort((a, b) => {
    const x = a[key], y = b[key];
    const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x ?? '').localeCompare(String(y ?? ''), 'sv');
    return asc ? c : -c;
  });
  state.view = rows;
  $$('#resultTable th[data-sort]').forEach((th) => { th.classList.toggle('sorted', th.dataset.sort === key); th.classList.toggle('asc', th.dataset.sort === key && asc); });
  renderResults();
}

const pageRows = () => state.view.slice(state.page * PAGE_SIZE, (state.page + 1) * PAGE_SIZE);
const scoreClass = (s) => (s >= 60 ? 'hi' : s >= 35 ? 'mid' : 'lo');

// ---------- Jobbannonser (steg 3) ----------
function rescore(r) {
  if (r.baseScore == null) { r.baseScore = r.score; r.baseReasons = r.reasons; }
  let s = r.baseScore; const why = [...r.baseReasons];
  if (r.jobb?.length) {
    const cats = [...new Set(r.jobb.flatMap((x) => x.cats || []))].map((c) => JOBS.catLabel(c).toLowerCase()).join(', ');
    s += 15; why.push(`Annonserar just nu inom ${cats} (+15)`);
  }
  if (r.tillvaxt != null && r.tillvaxt >= 10) { s += 10; why.push(`Omsättningen växte ${Math.round(r.tillvaxt)} % senaste året (+10)`); }
  const w = r.webb, wa = w?.analysis;
  if (w && !w.own && w.source === 'webbmejl') { s += 10; why.push('Ingen egen domän, troligen svag webbnärvaro (+10)'); }
  else if (wa?.status === 'down') { s += 15; why.push('Webbplatsen svarar inte (+15)'); }
  else if (wa?.badScore >= 50) { s += 15; why.push(`Stort webbbehov ${wa.badScore}/100 (+15)`); }
  else if (wa?.badScore >= 25) { s += 8; why.push(`Visst webbbehov ${wa.badScore}/100 (+8)`); }
  r.score = Math.min(100, s); r.reasons = why;
  return r;
}

function attachJobs(r) {
  const ads = (state.jobIdx && state.jobIdx.get(r.orgNr)) || [];
  r.jobb = ads.map((x) => ({ headline: x.headline, url: x.url, publicerad: x.publicerad, ort: x.ort, cats: x.cats }));
  r.jobbannonser = ads.map((x) => x.headline).join(' | ');
  attachFin(r);
  return rescore(r);
}

// ---------- Ekonomi (Bolagsverket) ----------
function attachFin(r) {
  const f = FIN.cached(r.orgNr);
  r.fin = f;
  r.tillvaxt = f && f.status === 'ok' && f.growth != null ? f.growth : null;
  return r;
}
const fmtKr = (v) => {
  if (v == null || !isFinite(v)) return '–';
  const a = Math.abs(v);
  if (a >= 1e6) return (v / 1e6).toLocaleString('sv-SE', { maximumFractionDigits: 1 }) + ' mkr';
  if (a >= 1e3) return Math.round(v / 1e3).toLocaleString('sv-SE') + ' tkr';
  return Math.round(v).toLocaleString('sv-SE') + ' kr';
};
const fmtPct = (g) => (g == null ? '' : `<span class="${g >= 0 ? 'up' : 'down'}">${g >= 0 ? '+' : ''}${Math.round(g)} %</span>`);
const fmtSol = (s) => (s == null ? '–' : (Math.abs(s) <= 1.5 ? s * 100 : s).toLocaleString('sv-SE', { maximumFractionDigits: 1 }) + ' %');

function finCell(r) {
  const f = r.fin;
  if (!f) return '';
  if (f.status !== 'ok') return `<div class="sub">${f.status === 'saknas' ? 'ingen digital årsredovisning' : 'årsredovisning gick inte att tolka'}</div>`;
  return `<div class="sub" title="Räkenskapsår ${esc(f.period.from || '')}–${esc(f.period.to || '')}">${fmtKr(f.cur.oms)} ${fmtPct(f.growth)} <span class="muted">(${esc((f.period.to || '').slice(0, 4))})</span></div>`;
}

function renderFin(f, configured) {
  if (!configured) return '<p class="muted">Inte uppsatt. Ekonomi kräver en gratis nyckel från Bolagsverket och en liten token-tjänst, se <code>worker/README.md</code> i projektet. Ange sedan tjänstens adress under <b>Inställningar</b>.</p>';
  if (!f) return '<p class="muted">Inte hämtad ännu.</p>';
  if (f.status === 'saknas') return '<p class="muted">Ingen digitalt inlämnad årsredovisning hos Bolagsverket (finns från 2020, ej pappersinlämnade).</p>';
  if (f.status !== 'ok') return '<p class="muted">Årsredovisningen hittades men nyckeltalen gick inte att läsa ut.</p>';
  const row = (l, c, p) => `<tr><td>${l}</td><td><b>${c}</b></td><td class="muted">${p ?? ''}</td></tr>`;
  return `
    <table class="fin">
      <tr><th></th><th>${esc((f.period.to || '').slice(0, 4))}</th><th>${esc((f.prevTo || '').slice(0, 4))}</th></tr>
      ${row('Nettoomsättning', fmtKr(f.cur.oms) + ' ' + fmtPct(f.growth), fmtKr(f.prev.oms))}
      ${row('Rörelseresultat', fmtKr(f.cur.rres), fmtKr(f.prev.rres))}
      ${row('Årets resultat', fmtKr(f.cur.res), fmtKr(f.prev.res))}
      ${row('Medelantal anställda', f.cur.anst ?? '–', f.prev.anst ?? '–')}
      ${row('Soliditet', fmtSol(f.cur.sol), fmtSol(f.prev.sol))}
      ${row('Eget kapital', fmtKr(f.cur.ek), fmtKr(f.prev.ek))}
    </table>
    <p class="muted small">Räkenskapsår ${esc(f.period.from || '?')} – ${esc(f.period.to || '?')} · registrerad ${esc(f.registrerad || '?')} · källa: Bolagsverket</p>`;
}

async function loadFin(orgnr, force) {
  const box = $('#dFin');
  if (!box) return;
  if (!FIN.configured()) { box.innerHTML = renderFin(null, false); return; }
  const c = !force && FIN.cached(orgnr);
  if (c) { box.innerHTML = renderFin(c, true); return; }
  box.innerHTML = '<p class="muted"><span class="spinner"></span>Hämtar årsredovisning från Bolagsverket…</p>';
  try {
    const f = await FIN.fetchFinancials(orgnr, { force });
    box.innerHTML = renderFin(f, true);
    for (const r of state.results) if (r.orgNr === orgnr) rescore(attachFin(r));
    applyView();
  } catch (e) {
    box.innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}

let finRunning = false;
async function fetchFinMany() {
  if (finRunning) return;
  if (!FIN.configured()) { showKeyDialog('Ange adressen till token-tjänsten för Bolagsverket för att hämta ekonomi (se <code>worker/README.md</code>).'); return; }
  const pool = state.selected.size ? state.view.filter((r) => state.selected.has(r.peOrgNr)) : pageRows();
  const todo = pool.filter((r) => !r.fin).slice(0, 30);
  if (!todo.length) { setStatus(`Ekonomi är redan hämtad för ${state.selected.size ? 'de markerade' : 'raderna på sidan'}.`); return; }
  finRunning = true; $('#finBtn').disabled = true;
  let done = 0, fail = 0;
  try {
    for (const r of todo) {
      setStatus(`<span class="spinner"></span>Hämtar årsredovisningar från Bolagsverket… ${done} av ${todo.length} (ca 2 s per företag)`);
      try { await FIN.fetchFinancials(r.orgNr); } catch (e) { fail++; if (/token|uppsatt|begränsar/i.test(e.message)) throw e; }
      done++;
      rescore(attachFin(r));
      renderResults();
    }
    const growing = todo.filter((r) => r.tillvaxt != null && r.tillvaxt >= 10).length;
    setStatus(`Klart: ekonomi hämtad för ${done - fail} företag${fail ? `, ${fail} misslyckades` : ''}. ${growing} av dem växte minst 10 %. Filtrera med <b>Signal → Växer</b>.`);
  } catch (e) {
    setStatus(`<span class="error">${esc(e.message)}</span>`);
  } finally {
    finRunning = false; $('#finBtn').disabled = false;
    applyView();
  }
}

function jobTag(r) {
  const ads = r.jobb || [];
  if (!ads.length) return '';
  const first = ads[0].headline.length > 42 ? ads[0].headline.slice(0, 40) + '…' : ads[0].headline;
  return `<div><a class="tag job" href="${esc(ads[0].url)}" target="_blank" rel="noopener" title="${esc(ads.map((x) => `${x.headline} (${x.publicerad})`).join('\n'))}">Söker: ${esc(first)}${ads.length > 1 ? ` +${ads.length - 1}` : ''}</a></div>`;
}

// Inställningar för jobbannonser (sparas i webbläsaren)
const JOB_PREFS = 'j2.jobPrefs';
function jobConfig() {
  return {
    mode: $('#jobMode').value,
    cats: JOBS.CATS.filter((c) => $('#jobCat-' + c.id).checked).map((c) => c.id),
    terms: JOBS.parseTerms($('#jobTerms').value),
  };
}
function saveJobPrefs() {
  try { localStorage.setItem(JOB_PREFS, JSON.stringify({ ...jobConfig(), termsRaw: $('#jobTerms').value })); } catch {}
  $('#jobOpts').classList.toggle('hidden', $('#jobMode').value === 'off');
}
function setupJobFilters() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(JOB_PREFS)); } catch {}
  $('#jobCats').innerHTML = JOBS.CATS.map((c) => `<label class="check small"><input type="checkbox" id="jobCat-${c.id}" ${(p ? p.cats.includes(c.id) : c.on) ? 'checked' : ''}> ${esc(c.label)}</label>`).join('');
  if (p) { $('#jobMode').value = p.mode || 'signal'; $('#jobTerms').value = p.termsRaw || ''; }
  for (const el of [$('#jobMode'), $('#jobTerms'), ...$$('#jobCats input')]) el.addEventListener('change', saveJobPrefs);
  saveJobPrefs();
}
const jobAreas = (cfg) => [...cfg.cats.map((id) => JOBS.catLabel(id).toLowerCase()), ...cfg.terms.map((t) => `"${t}"`)].join(', ');

async function matchJobs(baseMsg) {
  const cfg = jobConfig();
  if (cfg.mode === 'off' || (!cfg.cats.length && !cfg.terms.length)) { state.jobIdx = null; state.results.forEach(attachJobs); applyView(); return; }
  try {
    const ads = await JOBS.load(cfg, (t) => setStatus(baseMsg + ` <span class="muted"><span class="spinner"></span>${esc(t)}</span>`));
    state.jobIdx = JOBS.index(ads);
    state.results.forEach(attachJobs);
    const n = state.results.filter((r) => r.jobb.length).length;
    setStatus(baseMsg + (n ? ` <b>${n}</b> av dem annonserar just nu inom ${esc(jobAreas(cfg))} (filtret <b>Signal → Annonserar nu</b>).` : ` Ingen av dem annonserar just nu inom ${esc(jobAreas(cfg))}.`));
    applyView();
  } catch (e) {
    setStatus(baseMsg + ` <span class="muted">(Jobbannonser kunde inte hämtas: ${esc(e.message)})</span>`);
  }
}

// Läget "Bara företag som annonserar": utgå från annonserna och hämta företagen från SCB
async function searchByJobs() {
  const cfg = jobConfig();
  if (!cfg.cats.length && !cfg.terms.length) { setStatus('<span class="error">Välj minst ett annonsområde eller skriv egna sökord under Jobbannonser.</span>'); return; }
  const prog = (t) => setStatus('<span class="spinner"></span>' + esc(t));
  const ads = await JOBS.load(cfg, prog);
  let sel = ads;
  if (state.kommun.length) sel = sel.filter((x) => state.kommun.includes(x.kommun));
  else if (state.lan.length) sel = sel.filter((x) => state.lan.includes(x.lan));
  const all = [...new Set(sel.map((x) => x.orgnr))].filter((nr) => /^\d{10}$/.test(nr));
  const MAX = 300;
  const orgnrs = all.slice(0, MAX);
  if (!orgnrs.length) { state.results = []; applyView(); setStatus(`Inga aktuella annonser inom ${esc(jobAreas(cfg))} i det valda området.`); return; }
  const r = await api('/api/companies', { method: 'POST', body: { orgnrs, filters: collectFilters() }, progress: prog });
  state.jobIdx = JOBS.index(ads);
  state.results = r.results.map((x) => attachJobs(attachWeb(x)));
  state.selected.clear(); state.page = 0;
  const geo = state.kommun.length ? ' i valda kommuner' : state.lan.length ? ' i valda län' : ' i hela Sverige';
  setStatus(`<b>${r.matched}</b> företag${geo} annonserar just nu inom ${esc(jobAreas(cfg))}. ${all.length} arbetsgivare hade sådana annonser; rekryteringsföretag och företag som inte matchar dina övriga filter är borträknade.${all.length > MAX ? ` <span class="error">Bara de första ${MAX} kontrollerades. Välj län eller kommun för att snäva in.</span>` : ''}`);
  applyView();
}

async function loadEmployerAds(orgnr) {
  const box = $('#dJobs');
  if (!box) return;
  try {
    const ads = await JOBS.employerAds(orgnr);
    const digital = new Set(((state.jobIdx && state.jobIdx.get(orgnr)) || []).map((x) => x.id));
    box.innerHTML = ads.length
      ? `<p class="muted small">${ads.length} aktuella annonser i Platsbanken. Rekrytering tyder på tillväxt.</p>` + ads.map((x) => `
        <div class="ae"><a href="${esc(x.url)}" target="_blank" rel="noopener"><b>${esc(x.headline)}</b></a>${digital.has(x.id) ? ' <span class="tag job">digital kompetens</span>' : ''}
        <div class="sub">${esc(x.yrke)}${x.ort ? ' · ' + esc(x.ort) : ''} · publicerad ${esc(x.publicerad)}${x.sista ? ' · sista ansökan ' + esc(x.sista) : ''}</div></div>`).join('')
      : '<p class="muted">Inga aktuella annonser i Platsbanken.</p>';
  } catch (e) {
    box.innerHTML = `<p class="muted">${esc(e.message)}</p>`;
  }
}

// ---------- Webbplats (steg 1–2) ----------
function attachWeb(r) { r.webb = WEB.info(r); r.webbSort = WEB.opportunity(r.webb); return r; }
const siteUrl = (d) => 'https://' + d;

function webBadge(w, withLink = true) {
  if (!w) return '';
  if (!w.own) {
    return w.source === 'webbmejl'
      ? `<span class="wtag hi" title="E-post via ${esc(w.mailDomain || 'webbmejl')}: troligen ingen egen domän eller webbplats">Ingen egen domän</span>`
      : '<span class="muted">–</span>';
  }
  const link = withLink ? `<a href="${esc(siteUrl(w.domain))}" target="_blank" rel="noopener">${esc(w.domain)}</a>` : '';
  const unsure = w.confidence === 'osäker' ? ' <span class="wtag lo" title="Domänen liknar inte företagsnamnet (kan vara t.ex. redovisningsbyråns). Kontrollera i detaljvyn.">?</span>' : '';
  const a = w.analysis;
  if (!a) return `${link}${unsure}<div class="sub">ej analyserad</div>`;
  if (a.status === 'down') return `${link}${unsure}<div><span class="wtag hi" title="${esc(a.error || '')}">Svarar inte</span></div>`;
  const cls = a.badScore >= 50 ? 'hi' : a.badScore >= 25 ? 'mid' : 'lo';
  return `${link}${unsure}<div><span class="wtag ${cls}" title="${esc((a.issues || []).join('\n') || 'Inga större brister')}">Webbbehov ${a.badScore}</span>
    <span class="sub">mobil ${a.scores.perf ?? '–'}</span></div>`;
}

function renderAnalysis(a, domain) {
  if (!domain) return '<p class="muted">Ingen webbplats känd. Googla företaget och skriv in domänen ovan om den finns. Ingen webbplats alls är en tydlig lead.</p>';
  if (!a) return '<p class="muted">Inte analyserad ännu.</p>';
  const report = `<a target="_blank" rel="noopener" href="https://pagespeed.web.dev/analysis?url=${encodeURIComponent(siteUrl(domain))}">Fullständig rapport hos Google</a>`;
  if (a.status === 'down') return `<p><span class="wtag hi">Webbplatsen svarar inte</span></p><p class="muted small">${esc(a.error || '')}</p><p>${report}</p>`;
  const bar = (label, v) => `<div class="bar"><span>${label}</span><div class="track"><div class="fill ${v == null ? '' : v >= 90 ? 'g' : v >= 50 ? 'o' : 'r'}" style="width:${v ?? 0}%"></div></div><b>${v ?? '–'}</b></div>`;
  return `
    <p><span class="wtag ${a.badScore >= 50 ? 'hi' : a.badScore >= 25 ? 'mid' : 'lo'}">Webbbehov ${a.badScore}/100</span>
      <span class="muted small">analyserad ${esc((a.analyzedAt || '').slice(0, 10))} (mobil)</span></p>
    ${bar('Prestanda', a.scores.perf)}${bar('SEO', a.scores.seo)}${bar('Tillgänglighet', a.scores.a11y)}${bar('Bästa praxis', a.scores.bp)}
    ${a.issues?.length ? `<h4>Säljargument</h4><ul class="reasons">${a.issues.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : '<p class="muted">Inga större tekniska brister. Fokusera på design, konvertering eller innehåll.</p>'}
    <p class="small">${a.cms?.length ? `Plattform: <b>${esc(a.cms.join(', '))}</b> · ` : ''}${a.lcp ? `Laddtid huvudinnehåll: ${esc(a.lcp)} · ` : ''}
      <a target="_blank" rel="noopener" href="${esc(a.finalUrl || siteUrl(domain))}">Öppna sajten</a> · ${report}</p>`;
}

function refreshWeb(domain) {
  for (const r of state.results) if (!domain || r.webb?.domain === domain) rescore(attachWeb(r));
}

let analyzing = false;
async function analyzeWeb() {
  if (analyzing) return;
  const pool = state.selected.size ? state.view.filter((r) => state.selected.has(r.peOrgNr)) : pageRows();
  const domains = [...new Set(pool.filter((r) => r.webb?.own && !r.webb.analysis).map((r) => r.webb.domain))];
  const MAX = 40;
  if (!domains.length) { setStatus(`Inga oanalyserade webbplatser bland ${state.selected.size ? 'de markerade' : 'raderna på den här sidan'}.`); return; }
  const list = domains.slice(0, MAX);
  analyzing = true;
  $('#analyzeBtn').disabled = true;
  let done = 0, failed = 0;
  const msg = () => `<span class="spinner"></span>Analyserar webbplatser med Google PageSpeed… ${done} av ${list.length} klara (ca 15–30 s per sajt, två åt gången)`;
  setStatus(msg());
  try {
    await WEB.analyzeMany(list, (d, res, err) => {
      done++; if (err) failed++;
      refreshWeb(d);
      setStatus(msg());
      renderResults();
    });
    setStatus(`Klart: ${list.length - failed} webbplatser analyserade${failed ? `, ${failed} misslyckades` : ''}.${domains.length > MAX ? ` Max ${MAX} per omgång, klicka igen för fler.` : ''} Sortera på kolumnen <b>Webb</b> för att se de största behoven.`);
  } catch (e) {
    setStatus(`<span class="error">${esc(e.message)}</span>`);
    if (!WEB.getGoogleKey()) showKeyDialog(`<span class="error">${esc(e.message)}</span>`);
  } finally {
    analyzing = false;
    $('#analyzeBtn').disabled = false;
    applyView();
  }
}

const webCsvFields = (r) => {
  const w = WEB.info(r), a = w.analysis;
  return { ...r, webbDoman: w.domain, webbBehov: !w.own ? (w.source === 'webbmejl' ? 'ingen egen domän' : '') : a ? (a.status === 'down' ? 'svarar inte' : a.badScore) : '',
    mobilPrestanda: a?.scores?.perf ?? '', webbProblem: (a?.issues || []).join(', '),
    ...(() => { const f = FIN.cached(r.orgNr); return f && f.status === 'ok'
      ? { rakenskapsar: (f.period.to || '').slice(0, 4), omsattningKr: f.cur.oms ?? '', tillvaxtProcent: f.growth != null ? Math.round(f.growth) : '', aretsResultatKr: f.cur.res ?? '', medelantalAnstallda: f.cur.anst ?? '' } : {}; })() };
};

function contactCell(r) {
  const parts = [];
  if (r.tel) parts.push(`<a href="tel:${esc(r.tel)}">${esc(r.tel)}</a>${r.telefonSparr ? '<span class="tag bad" title="Telefonspärr/NIX – ring inte för telemarketing">spärr</span>' : ''}`);
  if (r.epost) parts.push(`<a href="mailto:${esc(r.epost)}">${esc(r.epost)}</a>${r.epostSparr ? '<span class="tag bad">spärr</span>' : ''}`);
  return parts.join('<br>') || '<span class="muted">–</span>';
}

function renderResults() {
  const rows = pageRows();
  $('#resultTable tbody').innerHTML = rows.map((r) => `
    <tr>
      <td><input type="checkbox" data-id="${r.peOrgNr}" ${state.selected.has(r.peOrgNr) ? 'checked' : ''}></td>
      <td><span class="score ${scoreClass(r.score)}" title="${esc(r.reasons.join('\n'))}">${r.score}</span></td>
      <td><span class="name" data-open="${r.peOrgNr}">${esc(r.namn)}</span>${r.saved ? '<span class="tag ok">sparad</span>' : ''}
          <div class="sub">${esc(r.orgNr)} · ${esc(r.jurform)}</div>${jobTag(r)}</td>
      <td>${esc(r.sniText)}<div class="sub">${esc(r.sni)}</div></td>
      <td>${esc(r.anstalldaKlass.replace(' anställda', ''))}</td>
      <td>${esc(r.omsattningsKlass)}${finCell(r)}</td>
      <td>${esc(r.adress.postOrt || r.kommun)}<div class="sub">${esc(r.kommun)}</div></td>
      <td>${contactCell(r)}</td>
      <td class="webcell">${webBadge(r.webb)}</td>
      <td>${esc(r.startDat)}</td>
      <td><button class="ghost small" data-save="${r.peOrgNr}" ${r.saved ? 'disabled' : ''}>${r.saved ? '✓' : 'Spara'}</button></td>
    </tr>`).join('') || `<tr><td colspan="11" class="muted">Inga resultat.</td></tr>`;

  $$('#resultTable [data-id]').forEach((c) => c.onchange = () => { c.checked ? state.selected.add(c.dataset.id) : state.selected.delete(c.dataset.id); updateButtons(); });
  $$('#resultTable [data-open]').forEach((n) => n.onclick = () => openCompany(n.dataset.open));
  $$('#resultTable [data-save]').forEach((b) => b.onclick = () => saveLeads([state.results.find((r) => r.peOrgNr === b.dataset.save)]));
  $('#selectAll').checked = rows.length > 0 && rows.every((r) => state.selected.has(r.peOrgNr));

  const pages = Math.ceil(state.view.length / PAGE_SIZE);
  $('#pager').innerHTML = pages > 1
    ? `<button ${state.page === 0 ? 'disabled' : ''} data-p="-1">‹ Föregående</button><span class="muted">Sida ${state.page + 1} av ${pages} (${state.view.length.toLocaleString('sv-SE')} rader)</span><button ${state.page >= pages - 1 ? 'disabled' : ''} data-p="1">Nästa ›</button>`
    : '';
  $$('#pager [data-p]').forEach((b) => b.onclick = () => { state.page += Number(b.dataset.p); renderResults(); $('.tablewrap').scrollTop = 0; });
  updateButtons();
}

function updateButtons() {
  $('#saveSelected').disabled = state.selected.size === 0;
  $('#saveSelected').textContent = state.selected.size ? `Spara markerade (${state.selected.size})` : 'Spara markerade';
  $('#exportResults').disabled = state.view.length === 0;
  $('#analyzeBtn').disabled = analyzing || state.view.length === 0;
  $('#finBtn').disabled = finRunning || state.view.length === 0;
  $('#finBtn').textContent = state.selected.size ? `Hämta ekonomi (${state.selected.size})` : 'Hämta ekonomi (sidan)';
  $('#analyzeBtn').textContent = state.selected.size ? `Analysera webb (${state.selected.size})` : 'Analysera webb (sidan)';
}

async function saveSelected() {
  await saveLeads(state.results.filter((r) => state.selected.has(r.peOrgNr)));
  state.selected.clear();
  renderResults();
}

async function saveLeads(rows) {
  if (!rows.length) return;
  const payload = rows.map(({ saved, webb, webbSort, baseScore, baseReasons, fin, ...r }) => ({ ...r, ...(webb?.own && webb.confidence === 'hög' && !r.webbplats ? { webbplats: webb.domain } : {}) }));
  await api('/api/leads', { method: 'POST', body: payload });
  rows.forEach((r) => (r.saved = true));
  await loadLeads();
  renderResults();
}

function exportResults() {
  download(`leads-${today()}.csv`, SCB.toCsv(state.view.map(webCsvFields)));
}

// ---------- Detaljvy ----------
async function openCompany(id) {
  $('#drawer').classList.remove('hidden');
  $('#drawerBody').innerHTML = '<span class="spinner"></span>Hämtar…';
  try {
    const { company: c, arbetsstallen } = await api('/api/company/' + id);
    const q = encodeURIComponent(`${c.namn} ${c.adress.postOrt || ''}`);
    const aes = (arbetsstallen || []).filter((a) => a.aeStat !== 9);
    const savedLead = state.leads.find((l) => l.peOrgNr === c.peOrgNr);
    const cw = WEB.info({ ...c, webbplats: savedLead?.webbplats });
    $('#drawerBody').innerHTML = `
      <h2>${esc(c.namn)}</h2>
      <div class="muted">${esc(c.juridisktNamn !== c.namn ? c.juridisktNamn + ' · ' : '')}${esc(c.orgNr)} · ${esc(c.jurform)}</div>
      <p><span class="score ${scoreClass(c.score)}">${c.score}</span> leadspoäng</p>
      <ul class="reasons">${c.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul>
      <div class="links">
        <a class="button" target="_blank" rel="noopener" href="https://www.google.com/search?q=${q}">Googla (hitta webbplats)</a>
        <a class="button" target="_blank" rel="noopener" href="https://www.allabolag.se/${esc(c.orgNr)}">Allabolag</a>
        <a class="button" target="_blank" rel="noopener" href="https://www.linkedin.com/search/results/companies/?keywords=${encodeURIComponent(c.namn)}">LinkedIn</a>
        <a class="button" target="_blank" rel="noopener" href="https://www.google.com/maps/search/${q}">Karta</a>
        ${c.saved ? '<span class="tag ok">Sparad i Mina leads</span>' : `<button class="primary" id="drawerSave">Spara som lead</button>`}
      </div>
      <div class="kv">
        <div>Bransch</div><div>${c.naringsgrenar.map((n) => `${esc(n.text)} <span class="muted">(${n.naringsgren}, ${n.andelProcent}%)</span>`).join('<br>')}</div>
        <div>Anställda</div><div>${esc(c.anstalldaKlass)}${c.arbetsgivare ? ' · arbetsgivare' : ''}</div>
        <div>Omsättning</div><div>${esc(c.omsattningsKlass)}${c.omsAr ? ` <span class="muted">(år ${c.omsAr})</span>` : ''}</div>
        <div>Adress</div><div>${esc(c.adress.coAdress ? 'c/o ' + c.adress.coAdress + ', ' : '')}${esc(c.adress.gatuAdress)}<br>${esc(c.adress.postNr)} ${esc(c.adress.postOrt)}</div>
        <div>Kommun / län</div><div>${esc(c.kommun)}, ${esc(c.lan)}</div>
        <div>Telefon</div><div>${c.tel ? esc(c.tel) : '–'}${c.telefonSparr ? ' <span class="tag bad">telefonspärr/NIX</span>' : ''}</div>
        <div>E-post</div><div>${c.epost ? esc(c.epost) : '–'}${c.epostSparr ? ' <span class="tag bad">e-postspärr</span>' : ''}</div>
        <div>Reklam</div><div>${c.reklamSparr ? '<span class="tag bad">Har frånsagt sig reklam</span>' : 'Tar emot reklam'}</div>
        <div>Startdatum</div><div>${esc(c.startDat)}</div>
        <div>Arbetsställen</div><div>${c.aeAnt ?? '–'}</div>
      </div>
      <h3>Webbplats</h3>
      <form id="dWebForm" class="webrow">
        <input id="dDomain" value="${esc(cw.domain)}" placeholder="foretaget.se (tomt = ingen webbplats)" />
        <button class="primary" id="dAnalyze">Analysera</button>
      </form>
      <div class="muted small">${cw.source === 'e-post' ? `Hittad via e-postadressen (säkerhet: ${esc(cw.confidence)}).` : cw.source === 'webbmejl' ? `E-post via ${esc(cw.mailDomain || 'webbmejl')}: ingen egen domän hittad.` : cw.source === 'manuell' ? 'Inskriven manuellt.' : cw.source === 'sparad' ? 'Från sparat lead.' : 'Ingen e-post i registret.'}</div>
      <div id="dWeb">${renderAnalysis(cw.analysis, cw.domain)}</div>
      <h3>Ekonomi <button type="button" class="ghost small" id="dFinRefresh" title="Hämta på nytt från Bolagsverket">Uppdatera</button></h3>
      <div id="dFin"></div>
      <h3>Jobbannonser</h3>
      <div id="dJobs"><p class="muted"><span class="spinner"></span>Hämtar från Platsbanken…</p></div>
      ${aes.length ? `<h3>Aktiva arbetsställen</h3>${aes.slice(0, 30).map((a) => `
        <div class="ae"><b>${esc(a.ben || '')}</b> ${esc(a.postAdress?.gatuAdress || '')}, ${esc(a.postAdress?.postOrt || '')}
        ${a.tel ? `<br>☎ ${esc(a.tel)}` : ''}${a.epost ? ` · ✉ ${esc(a.epost)}` : ''}</div>`).join('')}` : ''}
    `;
    loadEmployerAds(c.orgNr);
    loadFin(c.orgNr);
    $('#dFinRefresh').onclick = () => loadFin(c.orgNr, true);
    const s = $('#drawerSave');
    if (s) s.onclick = async () => { await saveLeads([state.results.find((r) => r.peOrgNr === c.peOrgNr) || attachWeb(c)]); openCompany(id); };
    $('#dWebForm').onsubmit = async (e) => {
      e.preventDefault();
      const raw = $('#dDomain').value.trim();
      const d = WEB.cleanDomain(raw);
      if (raw && !d) { $('#dWeb').innerHTML = '<p class="error">Skriv en domän, t.ex. foretaget.se</p>'; return; }
      if (d !== cw.domain) WEB.setOverride(c.peOrgNr, d);
      if (savedLead && d !== WEB.cleanDomain(savedLead.webbplats)) {
        await api('/api/leads/' + c.peOrgNr, { method: 'PATCH', body: { webbplats: d } });
        savedLead.webbplats = d;
      }
      refreshWeb();
      if (!d) { $('#dWeb').innerHTML = renderAnalysis(null, ''); applyView(); renderLeads(); return; }
      const btn = $('#dAnalyze');
      btn.disabled = true;
      $('#dWeb').innerHTML = '<p><span class="spinner"></span>Analyserar med Google PageSpeed (15–30 s)…</p>';
      try {
        const res = await WEB.analyze(d, { force: true });
        $('#dWeb').innerHTML = renderAnalysis(res, d);
      } catch (err) {
        $('#dWeb').innerHTML = `<p class="error">${esc(err.message)}</p>`;
        if (!WEB.getGoogleKey()) showKeyDialog(`<span class="error">${esc(err.message)}</span>`);
      } finally {
        btn.disabled = false;
        refreshWeb(d); applyView(); renderLeads();
      }
    };
  } catch (e) {
    $('#drawerBody').innerHTML = `<p class="error">${esc(e.message)}</p>`;
  }
}
const closeDrawer = () => $('#drawer').classList.add('hidden');

// ---------- Mina leads ----------
async function loadLeads() {
  state.leads = await api('/api/leads');
  $('#leadCount').textContent = state.leads.length;
  renderLeads();
}

function renderLeads() {
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  state.leads.forEach((l) => (counts[l.status] = (counts[l.status] || 0) + 1));
  $('#stageFilter').innerHTML = ['Alla', ...STATUSES].map((s) =>
    `<button class="${state.stage === s ? 'active' : ''}" data-stage="${esc(s)}">${esc(s)} <span class="muted">${s === 'Alla' ? state.leads.length : counts[s] || 0}</span></button>`).join('');
  $$('#stageFilter button').forEach((b) => b.onclick = () => { state.stage = b.dataset.stage; renderLeads(); });

  const q = $('#leadFilter').value.trim().toLowerCase();
  const rows = state.leads
    .filter((l) => state.stage === 'Alla' || l.status === state.stage)
    .filter((l) => !q || [l.namn, l.orgNr, l.sniText, l.kommun, l.anteckningar, l.kontaktperson].join(' ').toLowerCase().includes(q))
    .sort((a, b) => (b.score || 0) - (a.score || 0));

  $('#leadTable tbody').innerHTML = rows.map((l) => `
    <tr data-id="${l.peOrgNr}">
      <td><span class="score ${scoreClass(l.score)}">${l.score ?? ''}</span></td>
      <td><span class="name" data-open="${l.peOrgNr}">${esc(l.namn)}</span><div class="sub">${esc(l.orgNr)}</div>${jobTag(l)}
          <input data-f="kontaktperson" placeholder="Kontaktperson" value="${esc(l.kontaktperson || '')}"></td>
      <td>${esc(l.sniText)}<div class="sub">${esc(l.anstalldaKlass || '')}</div></td>
      <td>${esc(l.adress?.postOrt || l.kommun || '')}</td>
      <td>${contactCell(l)}</td>
      <td><select data-f="status">${STATUSES.map((s) => `<option ${s === l.status ? 'selected' : ''}>${s}</option>`).join('')}</select></td>
      <td><input data-f="webbplats" placeholder="https://…" value="${esc(l.webbplats || '')}">
          ${l.webbplats ? `<a target="_blank" rel="noopener" href="${esc(/^https?:/.test(l.webbplats) ? l.webbplats : 'https://' + l.webbplats)}">öppna</a>` : ''}
          <div class="webcell">${webBadge(WEB.info(l), false)}</div></td>
      <td><textarea data-f="anteckningar" placeholder="Anteckningar…">${esc(l.anteckningar || '')}</textarea></td>
      <td><button class="ghost" data-del="${l.peOrgNr}" title="Ta bort">🗑</button></td>
    </tr>`).join('') || `<tr><td colspan="9" class="muted">Inga sparade leads ännu. Sök och klicka "Spara".</td></tr>`;

  $$('#leadTable [data-f]').forEach((el) => el.onchange = async () => {
    const id = el.closest('tr').dataset.id;
    const updated = await api('/api/leads/' + id, { method: 'PATCH', body: { [el.dataset.f]: el.value } });
    Object.assign(state.leads.find((l) => l.peOrgNr === id), updated);
    if (el.dataset.f !== 'anteckningar' && el.dataset.f !== 'kontaktperson') renderLeads();
  });
  $$('#leadTable [data-del]').forEach((b) => b.onclick = async () => {
    if (!confirm('Ta bort leadet?')) return;
    await api('/api/leads/' + b.dataset.del, { method: 'DELETE' });
    const r = state.results.find((x) => x.peOrgNr === b.dataset.del);
    if (r) r.saved = false;
    await loadLeads();
  });
  $$('#leadTable [data-open]').forEach((n) => n.onclick = () => openCompany(n.dataset.open));
}

// ---------- Hjälp ----------
function openHelp(section) {
  $('#helpDialog').classList.remove('hidden');
  const el = section && $('#help-' + section);
  if (el) el.scrollIntoView({ block: 'start' }); else $('#helpDialog .dialog').scrollTop = 0;
}
function setupHelp() {
  $('#helpBtn').onclick = () => openHelp();
  $('#helpClose').onclick = () => $('#helpDialog').classList.add('hidden');
  $('#helpDialog').onclick = (e) => { if (e.target.id === 'helpDialog') $('#helpDialog').classList.add('hidden'); };
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('#helpDialog').classList.add('hidden'); });
  $$('[data-help]').forEach((el) => el.addEventListener('click', (e) => { e.stopPropagation(); openHelp(el.dataset.help); }));
}

function switchView(v) {
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === v));
  $('#view-search').classList.toggle('hidden', v !== 'search');
  $('#view-leads').classList.toggle('hidden', v !== 'leads');
  if (v === 'search') renderResults();
}

function setStatus(html) { $('#status').innerHTML = html; }

init();
