// J2 Digital – Leadsfinder ovanpå SCB:s allmänna företagsregister (AFR API)
// Inga externa beroenden. Kräver Node 18+.
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

// ---------- Konfiguration ----------
loadEnv(path.join(__dirname, '.env'));
const API_KEY = process.env.SCB_API_KEY;
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const API_BASE = 'https://apiafr.scb.se/v1';
const PAGE_LIMIT = 5000;           // max enligt SCB
const DEFAULT_MAX_SCAN = 30000;    // max antal poster vi läser per sökning
const HARD_MAX_SCAN = 200000;
const DATA_DIR = path.join(__dirname, 'data');
const LEADS_FILE = path.join(DATA_DIR, 'leads.json');
const PUBLIC_DIR = path.join(__dirname, 'public');

if (!API_KEY) {
  console.error('Saknar SCB_API_KEY. Lägg den i .env (se .env.example).');
  process.exit(1);
}

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

// ---------- SCB-klient med cache, retry och samtidighetsgräns ----------
const cache = new Map(); // url -> {t, data}
const CACHE_TTL = 6 * 3600 * 1000;
const CACHE_MAX = 400;
// SCB spärrar nyckeln en stund vid för många anrop, så vi kör ETT anrop i taget
// med en liten paus emellan, och slutar direkt om nyckeln är spärrad.
const MIN_GAP_MS = Number(process.env.SCB_MIN_GAP_MS || 350);
let chain = Promise.resolve();
let lastCall = 0;
let blockedUntil = 0;

function throttled(fn) {
  const run = chain.then(async () => {
    const wait = lastCall + MIN_GAP_MS - Date.now();
    if (wait > 0) await sleep(wait);
    try { return await fn(); } finally { lastCall = Date.now(); }
  });
  chain = run.catch(() => {});
  return run;
}

function blockedError() {
  const t = new Date(blockedUntil).toLocaleTimeString('sv-SE', { timeZone: 'Europe/Stockholm' });
  return new ApiError(429, `SCB har tillfälligt spärrat API-nyckeln p.g.a. för många anrop. Försök igen efter kl. ${t}.`);
}

async function scb(pathAndQuery, { useCache = true } = {}) {
  const url = API_BASE + pathAndQuery;
  const hit = cache.get(url);
  if (useCache && hit && Date.now() - hit.t < CACHE_TTL) return hit.data;
  if (Date.now() < blockedUntil) throw blockedError();

  return throttled(async () => {
    for (let attempt = 0; ; attempt++) {
      if (Date.now() < blockedUntil) throw blockedError();
      let res;
      try {
        res = await fetch(url, { headers: { 'X-API-Key': API_KEY, Accept: 'application/json' } });
      } catch (e) {
        if (attempt < 2) { await sleep(1500 * 2 ** attempt); continue; }
        throw new ApiError(502, 'Kunde inte nå SCB: ' + e.message);
      }
      if (res.status === 429) {
        const body = await res.text();
        const m = body.match(/blocked until ([0-9T:.\-]+Z)/i);
        const ra = Number(res.headers.get('retry-after'));
        blockedUntil = m ? Date.parse(m[1]) : Date.now() + (ra > 0 ? ra * 1000 : 60000);
        if (!m && attempt < 1 && ra > 0 && ra <= 10) { await sleep(ra * 1000); continue; }
        throw blockedError();
      }
      if (res.status >= 500 && res.status !== 503 && attempt < 2) { await sleep(2000 * 2 ** attempt); continue; }
      if (res.status === 404) return null;
      const text = await res.text();
      if (!res.ok) {
        let msg = text;
        try { const j = JSON.parse(text); msg = j.detail || j.title || text; } catch {}
        if (res.status === 401) msg = 'SCB avvisade API-nyckeln (401). Nya nycklar kan ta upp till 30 min att aktiveras.';
        if (res.status === 503) msg = 'SCB:s API är tillfälligt otillgängligt (uppdateras 04:00–04:30).';
        throw new ApiError(res.status, msg);
      }
      const data = text ? JSON.parse(text) : null;
      if (useCache) {
        if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
        cache.set(url, { t: Date.now(), data });
      }
      return data;
    }
  });
}

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Kodtabeller ----------
const CODE_TABLES = {
  naringsgren: 'naringsgrenkoder',
  kommun: 'kommunkoder',
  lan: 'lankoder',
  anstKl: 'anstklkoder',
  omsKl: 'omsklkoder',
  jurform: 'jurformkoder',
  ftgStat: 'ftgstatkoder',
  agKat: 'agarkontrollkoder',
};
const META_FILE = path.join(DATA_DIR, 'kodtabeller-cache.json');
let metaCache = null;
async function getMeta() {
  const DAY = 24 * 3600 * 1000;
  if (!metaCache) { try { metaCache = JSON.parse(fs.readFileSync(META_FILE, 'utf8')); } catch {} }
  if (metaCache && Date.now() - metaCache.t < 7 * DAY) return metaCache.data;
  try {
    const data = {};
    for (const [k, t] of Object.entries(CODE_TABLES)) data[k] = (await scb('/kodtabeller/' + t)) || [];
    const info = await scb('/api-info', { useCache: false }).catch(() => null);
    data.senasteUppdatering = info && info.senasteUppdateringsDatum;
    metaCache = { t: Date.now(), data };
    fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(META_FILE, JSON.stringify(metaCache));
    return data;
  } catch (e) {
    if (metaCache) return metaCache.data; // gammal cache är bättre än inget
    throw e;
  }
}

// ---------- Sökning ----------
// SCB:s endpoints filtrerar på EN dimension åt gången. Vi räknar antal träffar per
// dimension, väljer den snävaste, hämtar den och filtrerar resten lokalt.
function rangeCodes(min, max) {
  const out = [];
  for (let i = Number(min); i <= Number(max); i++) out.push(String(i));
  return out;
}

function normalizeFilters(f, meta) {
  const n = {};
  // SNI: tillåt både hela koder och prefix (t.ex. "62" eller "4321")
  const sniInput = (f.sni || []).map((s) => String(s).trim()).filter(Boolean);
  const allSni = meta.naringsgren.map((x) => x.kod);
  const sni = new Set();
  for (const s of sniInput) {
    if (/^[A-U]$/i.test(s)) { // avdelning
      meta.naringsgren.filter((x) => x.avdelningKod === s.toUpperCase()).forEach((x) => sni.add(x.kod));
    } else {
      allSni.filter((k) => k.startsWith(s)).forEach((k) => sni.add(k));
    }
  }
  n.sni = [...sni];
  n.sniAnyRank = !!f.sniAnyRank;
  n.kommun = (f.kommun || []).map(String);
  n.lan = (f.lan || []).map(String);
  const anstMin = f.anstKlMin ?? 0, anstMax = f.anstKlMax ?? 16;
  n.anstKl = (anstMin > 0 || anstMax < 16) ? rangeCodes(anstMin, anstMax) : [];
  const omsMin = f.omsKlMin ?? 0, omsMax = f.omsKlMax ?? 12;
  n.omsKl = (omsMin > 0 || omsMax < 12) ? rangeCodes(omsMin, omsMax) : [];
  n.jurform = (f.jurform || []).map(String);
  n.namn = (f.namn || '').trim();
  n.onlyActive = f.onlyActive !== false;
  n.respectReklamSparr = f.respectReklamSparr !== false;
  n.excludeTelSparr = !!f.excludeTelSparr;
  n.requirePhone = !!f.requirePhone;
  n.requireEmail = !!f.requireEmail;
  n.employerOnly = !!f.employerOnly;
  n.privateOnly = f.privateOnly !== false;
  n.startedAfter = f.startedAfter || null;
  n.startedBefore = f.startedBefore || null;
  n.maxScan = Math.min(Number(f.maxScan) || DEFAULT_MAX_SCAN, HARD_MAX_SCAN);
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

const DIMENSIONS = {
  naringsgren: { key: 'sni', path: (v) => `/juridiskaenheter/naringsgren/${v}` },
  kommun: { key: 'kommun', path: (v) => `/juridiskaenheter/kommun/${v}` },
  lan: { key: 'lan', path: (v) => `/juridiskaenheter/lan/${v}` },
  anstalldaklass: { key: 'anstKl', path: (v) => `/juridiskaenheter/anstalldaklass/${v}` },
  omsattningsklass: { key: 'omsKl', path: (v) => `/juridiskaenheter/omsattningsklass/${v}` },
  juridiskform: { key: 'jurform', path: (v) => `/juridiskaenheter/juridiskform/${v}` },
  namn: { key: 'namn', path: (v) => `/juridiskaenheter/namn/${encodeURIComponent(v)}` },
};

async function planSearch(n) {
  const candidates = [];
  for (const [dim, d] of Object.entries(DIMENSIONS)) {
    let vals = n[d.key];
    if (dim === 'namn') vals = n.namn ? [n.namn] : [];
    if (!vals || !vals.length) continue;
    if (dim === 'lan' && n.kommun.length) continue; // kommun är alltid snävare
    if (dim === 'naringsgren' && n.sniAnyRank) continue; // endpointen täcker bara rang 1
    if (vals.length > 400) continue;
    candidates.push({ dim, vals });
  }
  if (!candidates.length) {
    throw new ApiError(400, 'Välj minst ett filter (bransch, kommun/län, storlek, omsättning, bolagsform eller namn).');
  }
  // Räkna bara de dimensioner som har få värden (varje värde = ett anrop) för att
  // hålla nere antalet anrop mot SCB. Övriga får en grov uppskattning.
  const MAX_COUNT_CALLS = 25;
  let budget = MAX_COUNT_CALLS;
  const ROUGH = { namn: 1e3, kommun: 5e4, naringsgren: 2e4, lan: 2e5, juridiskform: 5e5, omsattningsklass: 5e5, anstalldaklass: 5e5 };
  candidates.sort((a, b) => a.vals.length - b.vals.length);
  for (const c of candidates) {
    if (c.vals.length <= budget) {
      budget -= c.vals.length;
      const counts = [];
      for (const v of c.vals) {
        const r = await scb(DIMENSIONS[c.dim].path(v) + '/count');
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
  candidates.sort((a, b) => a.total - b.total);
  return candidates;
}

async function runSearch(filters) {
  const meta = await getMeta();
  const n = normalizeFilters(filters, meta);
  const plan = await planSearch(n);
  const best = plan[0];
  let scanned = 0;
  let truncated = false;
  const seen = new Set();
  const results = [];

  // största delarna sist så att små grupper alltid kommer med fullt ut
  const parts = [...best.parts].sort((a, b) => a.count - b.count);
  for (const part of parts) {
    let cursor = null;
    do {
      if (scanned >= n.maxScan) { truncated = true; break; }
      const q = `?limit=${PAGE_LIMIT}` + (cursor != null ? `&cursorId=${cursor}` : '');
      const page = await scb(DIMENSIONS[best.dim].path(part.v) + '/full' + q);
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
  const out = results.map((je) => enrich(je, meta, leads));
  out.sort((a, b) => b.score - a.score);
  return {
    strategy: { dimension: best.dim, candidates: Math.round(best.total), estimated: !!best.estimated, alternatives: plan.map((p) => ({ dimension: p.dim, total: p.total })) },
    scanned,
    truncated,
    matched: out.length,
    results: out,
  };
}

// ---------- Leadspoäng ----------
function scoreLead(je) {
  const reasons = [];
  let s = 0;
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
    const ageDays = (Date.now() - Date.parse(je.startDat)) / 86400000;
    if (ageDays < 365) { s += 15; reasons.push('Startat senaste året (+15)'); }
    else if (ageDays < 3 * 365) { s += 8; reasons.push('Startat senaste 3 åren (+8)'); }
  }
  return { score: Math.min(100, s), reasons };
}

function label(list, kod) {
  const hit = list.find((x) => String(x.kod) === String(kod));
  return hit ? hit.klartext : kod;
}

function enrich(je, meta, leads) {
  const { score, reasons } = scoreLead(je);
  const primary = (je.naringsgrenar || []).find((x) => x.rangordning === 1);
  return {
    peOrgNr: je.peOrgNr,
    orgNr: je.orgNr,
    namn: je.foretagsnamn || je.namn,
    juridisktNamn: je.namn,
    adress: je.postAdress || {},
    kommun: label(meta.kommun, je.kommunSate),
    lan: label(meta.lan, je.lanSate),
    anstalldaKlass: label(meta.anstKl, je.anstKl),
    anstKl: Number(je.anstKl),
    omsattningsKlass: label(meta.omsKl, je.omsKl),
    omsKl: Number(je.omsKl),
    omsAr: je.omsAr,
    jurform: label(meta.jurform, je.jurform),
    sni: primary ? primary.naringsgren : '',
    sniText: primary ? label(meta.naringsgren, primary.naringsgren) : '',
    naringsgrenar: (je.naringsgrenar || []).map((x) => ({ ...x, text: label(meta.naringsgren, x.naringsgren) })),
    tel: je.tel || '',
    epost: je.epost || '',
    telefonSparr: je.telefonSparrTyp && je.telefonSparrTyp !== 1,
    epostSparr: je.epostSparrTyp === 2,
    reklamSparr: je.reklamSparrTyp === 2,
    startDat: je.startDat ? je.startDat.slice(0, 10) : '',
    aeAnt: je.aeAnt,
    arbetsgivare: je.arbGivStat === '1',
    score,
    reasons,
    saved: !!leads[je.peOrgNr],
  };
}

// ---------- Sparade leads (lokal JSON-fil) ----------
function loadLeads() {
  try { return JSON.parse(fs.readFileSync(LEADS_FILE, 'utf8')); } catch { return {}; }
}
function saveLeads(leads) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = LEADS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(leads, null, 2));
  fs.renameSync(tmp, LEADS_FILE);
}

function toCsv(rows) {
  const cols = ['namn', 'orgNr', 'score', 'status', 'sni', 'sniText', 'anstalldaKlass', 'omsattningsKlass', 'kommun', 'lan',
    'gatuAdress', 'postNr', 'postOrt', 'tel', 'epost', 'telefonSparr', 'startDat', 'webbplats', 'kontaktperson', 'anteckningar'];
  const esc = (v) => {
    const s = v == null ? '' : String(v);
    return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const lines = [cols.join(';')];
  for (const r of rows) {
    const flat = { ...r, gatuAdress: r.adress?.gatuAdress, postNr: r.adress?.postNr, postOrt: r.adress?.postOrt,
      telefonSparr: r.telefonSparr ? 'ja' : '' };
    lines.push(cols.map((c) => esc(flat[c])).join(';'));
  }
  return '﻿' + lines.join('\r\n'); // BOM + semikolon => öppnas rätt i svensk Excel
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

function send(res, status, body, type = 'application/json; charset=utf-8', extra = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = '';
    req.on('data', (c) => { d += c; if (d.length > 5e6) { reject(new ApiError(413, 'För stor request')); req.destroy(); } });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch { reject(new ApiError(400, 'Ogiltig JSON')); } });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  try {
    if (p === '/api/meta' && req.method === 'GET') return send(res, 200, await getMeta());

    if (p === '/api/search' && req.method === 'POST') {
      const t0 = Date.now();
      const out = await runSearch(await readBody(req));
      out.ms = Date.now() - t0;
      return send(res, 200, out);
    }

    let m;
    if ((m = p.match(/^\/api\/company\/(\d{10,12})$/)) && req.method === 'GET') {
      const meta = await getMeta();
      const id = m[1].length === 10 ? '16' + m[1] : m[1];
      const je = await scb(`/juridiskaenheter/${id}/full`);
      if (!je) return send(res, 404, { error: 'Hittades inte' });
      const ae = await scb(`/arbetsstallen/peorgnr/${id}/full?limit=100`).catch(() => null);
      const record = je.jes ? je.jes[0] : je;
      return send(res, 200, {
        company: enrich(record, meta, loadLeads()),
        arbetsstallen: (ae && (ae.aes || ae.arbetsstallen)) || (Array.isArray(ae) ? ae : []),
      });
    }

    if (p === '/api/leads' && req.method === 'GET') return send(res, 200, Object.values(loadLeads()));

    if (p === '/api/leads' && req.method === 'POST') {
      const body = await readBody(req);
      const items = Array.isArray(body) ? body : [body];
      const leads = loadLeads();
      const now = new Date().toISOString();
      for (const it of items) {
        if (!it || !it.peOrgNr) continue;
        const prev = leads[it.peOrgNr] || { status: 'Ny', anteckningar: '', webbplats: '', kontaktperson: '', sparad: now };
        leads[it.peOrgNr] = { ...prev, ...it, uppdaterad: now };
      }
      saveLeads(leads);
      return send(res, 200, { ok: true, count: items.length });
    }

    if ((m = p.match(/^\/api\/leads\/(\d+)$/))) {
      const leads = loadLeads();
      if (req.method === 'DELETE') { delete leads[m[1]]; saveLeads(leads); return send(res, 200, { ok: true }); }
      if (req.method === 'PATCH') {
        if (!leads[m[1]]) return send(res, 404, { error: 'Finns inte' });
        const body = await readBody(req);
        const allowed = ['status', 'anteckningar', 'webbplats', 'kontaktperson', 'nastaSteg'];
        for (const k of allowed) if (k in body) leads[m[1]][k] = body[k];
        leads[m[1]].uppdaterad = new Date().toISOString();
        saveLeads(leads);
        return send(res, 200, leads[m[1]]);
      }
    }

    if (p === '/api/leads.csv' && req.method === 'GET') {
      return send(res, 200, toCsv(Object.values(loadLeads())), 'text/csv; charset=utf-8',
        { 'Content-Disposition': 'attachment; filename="j2-leads.csv"' });
    }

    if (p === '/api/export.csv' && req.method === 'POST') {
      const body = await readBody(req);
      return send(res, 200, toCsv(body.rows || []), 'text/csv; charset=utf-8',
        { 'Content-Disposition': 'attachment; filename="sokresultat.csv"' });
    }

    // statiska filer
    if (req.method === 'GET') {
      const file = path.normalize(path.join(PUBLIC_DIR, p === '/' ? 'index.html' : p));
      if (file.startsWith(PUBLIC_DIR) && fs.existsSync(file) && fs.statSync(file).isFile()) {
        return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
      }
    }
    send(res, 404, { error: 'Not found' });
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500) console.error(e);
    send(res, status, { error: e.message || 'Serverfel' });
  }
});

if (require.main === module) {
  server.listen(PORT, HOST, () => console.log(`J2 Leadsfinder kör på http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`));
}
module.exports = { scoreLead, matches, normalizeFilters, toCsv };
