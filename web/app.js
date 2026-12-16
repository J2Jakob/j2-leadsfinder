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
  $('#keyDialog').classList.remove('hidden');
  $('#keyInput').focus();
}
function setupKeyDialog() {
  $('#keyBtn').onclick = () => showKeyDialog();
  $('#keyCancel').onclick = () => $('#keyDialog').classList.add('hidden');
  $('#keyForm').onsubmit = async (e) => {
    e.preventDefault();
    SCB.setKey($('#keyInput').value);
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
  $('#leadsCsv').onclick = () => download(`mina-leads-${today()}.csv`, SCB.toCsv(state.leads));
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
    const r = await api('/api/search', { method: 'POST', body: collectFilters(), progress: (t) => setStatus('<span class="spinner"></span>' + esc(t)) });
    state.results = r.results;
    state.selected.clear();
    state.page = 0;
    const fmt = (n) => n.toLocaleString('sv-SE');
    let msg = `<b>${fmt(r.matched)}</b> leads hittade. Gick igenom ${fmt(r.scanned)} av ${r.strategy.estimated ? 'uppskattningsvis ' : ''}${fmt(r.strategy.candidates)} företag (urval på ${DIM_LABEL[r.strategy.dimension]}) på ${(r.ms / 1000).toFixed(1)} s.`;
    if (r.truncated) msg += ` <span class="error">Urvalet var för stort, så bara en del gicks igenom. Lägg till fler filter (t.ex. kommun eller bransch) eller höj max poster.</span>`;
    setStatus(msg);
    applyView();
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
  if (q) rows = rows.filter((r) => [r.namn, r.juridisktNamn, r.orgNr, r.sniText, r.kommun, r.adress.postOrt, r.epost].join(' ').toLowerCase().includes(q));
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
          <div class="sub">${esc(r.orgNr)} · ${esc(r.jurform)}</div></td>
      <td>${esc(r.sniText)}<div class="sub">${esc(r.sni)}</div></td>
      <td>${esc(r.anstalldaKlass.replace(' anställda', ''))}</td>
      <td>${esc(r.omsattningsKlass)}</td>
      <td>${esc(r.adress.postOrt || r.kommun)}<div class="sub">${esc(r.kommun)}</div></td>
      <td>${contactCell(r)}</td>
      <td>${esc(r.startDat)}</td>
      <td><button class="ghost small" data-save="${r.peOrgNr}" ${r.saved ? 'disabled' : ''}>${r.saved ? '✓' : 'Spara'}</button></td>
    </tr>`).join('') || `<tr><td colspan="10" class="muted">Inga resultat.</td></tr>`;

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
}

async function saveSelected() {
  await saveLeads(state.results.filter((r) => state.selected.has(r.peOrgNr)));
  state.selected.clear();
  renderResults();
}

async function saveLeads(rows) {
  if (!rows.length) return;
  const payload = rows.map(({ saved, ...r }) => r);
  await api('/api/leads', { method: 'POST', body: payload });
  rows.forEach((r) => (r.saved = true));
  await loadLeads();
  renderResults();
}

function exportResults() {
  download(`leads-${today()}.csv`, SCB.toCsv(state.view));
}

// ---------- Detaljvy ----------
async function openCompany(id) {
  $('#drawer').classList.remove('hidden');
  $('#drawerBody').innerHTML = '<span class="spinner"></span>Hämtar…';
  try {
    const { company: c, arbetsstallen } = await api('/api/company/' + id);
    const q = encodeURIComponent(`${c.namn} ${c.adress.postOrt || ''}`);
    const aes = (arbetsstallen || []).filter((a) => a.aeStat !== 9);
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
      ${aes.length ? `<h3>Aktiva arbetsställen</h3>${aes.slice(0, 30).map((a) => `
        <div class="ae"><b>${esc(a.ben || '')}</b> ${esc(a.postAdress?.gatuAdress || '')}, ${esc(a.postAdress?.postOrt || '')}
        ${a.tel ? `<br>☎ ${esc(a.tel)}` : ''}${a.epost ? ` · ✉ ${esc(a.epost)}` : ''}</div>`).join('')}` : ''}
    `;
    const s = $('#drawerSave');
    if (s) s.onclick = async () => { await saveLeads([state.results.find((r) => r.peOrgNr === c.peOrgNr) || c]); openCompany(id); };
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
      <td><span class="name" data-open="${l.peOrgNr}">${esc(l.namn)}</span><div class="sub">${esc(l.orgNr)}</div>
          <input data-f="kontaktperson" placeholder="Kontaktperson" value="${esc(l.kontaktperson || '')}"></td>
      <td>${esc(l.sniText)}<div class="sub">${esc(l.anstalldaKlass || '')}</div></td>
      <td>${esc(l.adress?.postOrt || l.kommun || '')}</td>
      <td>${contactCell(l)}</td>
      <td><select data-f="status">${STATUSES.map((s) => `<option ${s === l.status ? 'selected' : ''}>${s}</option>`).join('')}</select></td>
      <td><input data-f="webbplats" placeholder="https://…" value="${esc(l.webbplats || '')}">
          ${l.webbplats ? `<a target="_blank" rel="noopener" href="${esc(/^https?:/.test(l.webbplats) ? l.webbplats : 'https://' + l.webbplats)}">öppna</a>` : ''}</td>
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

function switchView(v) {
  $$('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === v));
  $('#view-search').classList.toggle('hidden', v !== 'search');
  $('#view-leads').classList.toggle('hidden', v !== 'leads');
  if (v === 'search') renderResults();
}

function setStatus(html) { $('#status').innerHTML = html; }

init();
