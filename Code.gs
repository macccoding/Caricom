/** ==============================
 *  OCR WebApp — Server (clean reset)
 *  Mode-aware (ADMIN/MOBILE/REVIEW/TEST/PRACTICE)
 *  ============================== */
const ENABLE_REFINEMENT_LOGGING = false;
/** ===== SHEET IDS & TABS ===== **/
const OUTPUT_SHEET_ID = '1NNlEf0zhTn9JfLoJJxUsAHmlf061ZsBA7SSmSgzBQJo'; // PROD
const OUTPUT_SHEET_ID_TEST = '1c1_u2X71cN1Cq82UZOO52CCvAcwlb-esMGZWBPLlitQ'; // TEST
const SHEET_ID_PRACTICE = '1nvPuQx43CFU7jkXpeEt2V_GCJ99fjQzQFO9BOMq9_5g'; // PRACTICE
/** ==============================
 *  Env / Mode wiring
 *  ============================== */

// EXPECTED EXISTING VARS (keep yours):
// var OUTPUT_SHEET_ID        = '...';           // PROD
// var OUTPUT_SHEET_ID_TEST   = '...';           // PRACTICE/TEST sheet

// Read env switch (set in Script Properties)
var USE_TYPE = (function () {
  var v = (PropertiesService.getScriptProperties().getProperty('USE_TYPE') || 'PROD').toUpperCase();
  return (v === 'TEST') ? 'TEST' : 'PROD';
})();

/**
 * If USE_TYPE=TEST → force ADMIN UX but use PRACTICE sheet id for storage.
 * This assignment keeps the rest of your code unchanged: any place that
 * already uses OUTPUT_SHEET_ID will automatically point at the practice sheet.
 */
if (USE_TYPE === 'TEST' && typeof OUTPUT_SHEET_ID_TEST !== 'undefined' && OUTPUT_SHEET_ID_TEST) {
  OUTPUT_SHEET_ID = OUTPUT_SHEET_ID_TEST; // redirect storage to PRACTICE
}

/** Compute the effective app mode given any existing logic */
function getEffectiveMode_(requestedMode) {
  // FORCE ADMIN when USE_TYPE=TEST; otherwise fall back to your existing default
  if (USE_TYPE === 'TEST') return 'ADMIN';
  var m = String(requestedMode || '').toUpperCase();
  return m || 'ADMIN';
}

/** Optional: expose a small boot config for the client to show a “TEST” badge */
function getBootConfig() {
  return {
    useType: USE_TYPE,                                  // 'PROD' | 'TEST'
    mode: getEffectiveMode_('ADMIN'),                   // 'ADMIN' if TEST
    outputSheetId: OUTPUT_SHEET_ID,                     // already redirected if TEST
    practiceSheetId: (typeof OUTPUT_SHEET_ID_TEST !== 'undefined') ? OUTPUT_SHEET_ID_TEST : null
  };
}

const OUTPUT_TAB = 'Scanned Packages';
const LABEL_TYPES_TAB = 'LabelTypes';
const REFINE_TAB = 'RefinementData';
const LOCKS_TAB = '_ReviewLocks';

const STATUS = { CAPTURED: 'CAPTURED', IN_REVIEW: 'IN_REVIEW', FINALIZED: 'FINALIZED', DELETED: 'DELETED' };
const REVIEW_TTL_MIN = 20;
const LOCK_TTL_MS = 15 * 60 * 1000;   // how long a lock is valid
const HEARTBEAT_REFRESHMS = 8 * 60 * 1000;   // client heartbeat interval

const H = {
  timestamp: 'Timestamp',
  carrier: 'Carrier',
  tracking: 'Tracking',
  ref: 'REF',
  consignee: 'Consignee',
  consigneePhone: 'Consignee Phone',
  customerEmail: 'Customer Email',
  customerPhone: 'Customer Phone1',
  forwarder: 'Forwarder',
  shipperName: 'Shipper Name',
  shipperPhone: 'Shipper Phone',
  shipperAddress: 'Shipper Address',
  weight: 'Weight',
  len: 'Length (in)',
  wid: 'Width (in)',
  hgt: 'Height (in)',
  date: 'Date',
  parcel: 'Parcel Count',
  labelUrl: 'Label Photo URL',
  pkg1: 'Package Photo URL 1',
  pkg2: 'Package Photo URL 2',
  pkg3: 'Package Photo URL 3',
  pkg4: 'Package Photo URL 4',
  pkg5: 'Package Photo URL 5',
  notes: 'Additional Info',
  tempId: 'Temp ID',
  status: 'Status',
  labelType: 'Label Type',
  ocrJson: 'OCR JSON',
  ocrStatus: 'OCR Status',
  ocrTs: 'OCR Timestamp',
  reviewer: 'Reviewer',
  reviewTs: 'Review Timestamp'
};

const SYNONYMS = {
  [H.status]: ['Action'],
  [H.labelUrl]: ['Label URL', 'Label Photo', 'Label'],
  [H.pkg1]: ['Package URL', 'Package URL 1', 'Package Photo URL', 'Package Photo URL 1'],
  [H.pkg2]: ['Package URL 2', 'Package Photo URL 2'],
  [H.pkg3]: ['Package URL 3'],
  [H.pkg4]: ['Package URL 4'],
  [H.pkg5]: ['Package URL 5'],
  [H.notes]: ['Notes', 'Additional Information', 'AdditionalInfo', 'Additional-Info'],
  [H.tempId]: ['TMP ID', 'Tmp ID'],
  [H.labelType]: ['LabelType', 'Type']
};

// Optional historical index compatibility
const COL_TRACKING = 3; // C
const COL_REF = 4; // D

/** ===== Cloudinary & Vision (from Properties) ===== **/
const CLOUDINARY_CLOUD_NAME = 'dtiou6oab';
const CLOUDINARY_API_KEY = '757993783652868'; // public key; secret in properties

function getVisionApiKey_() {
  const k = PropertiesService.getScriptProperties().getProperty('VISION_API_KEY');
  if (!k) throw new Error('VISION_API_KEY missing in Script Properties.');
  return k;
}
function getCloudinarySecret_() {
  const s = PropertiesService.getScriptProperties().getProperty('CLOUDINARY_API_SECRET');
  if (!s) throw new Error('CLOUDINARY_API_SECRET missing in Script Properties.');
  return s;
}

/** ===== Mode / DB helpers ===== **/
function sheetIdForMode(mode) {
  switch (String(mode || '').toUpperCase()) {
    case 'PRACTICE': return SHEET_ID_PRACTICE;
    case 'TEST': return OUTPUT_SHEET_ID_TEST;
    case 'REVIEW':   // shares main by default; change if you segregate
    case 'ADMIN':
    case 'MOBILE':
    default: return OUTPUT_SHEET_ID;
  }
}
function openDb_(mode) { return SpreadsheetApp.openById(sheetIdForMode(mode)); }
function _resolveMode_(opt) { return String(opt && (opt.mode || opt.USE_TYPE || opt.use) || '').toUpperCase(); }

function include(name) { return HtmlService.createHtmlOutputFromFile(name).getContent(); }
function doGet(e) {
  e = e || {}; const p = e.parameter || {};
  if (String(p.preview || '') === '1' && p.img) return serveOgPreview_(p);
  const t = HtmlService.createTemplateFromFile('Index');
  t.USE_TYPE = (p.USE_TYPE || p.use || p.mode || '') || '';
  return t.evaluate().setTitle('OCR — Scan • Cleaned • Raw')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** ===== HTML helpers for OG preview ===== **/
// ---- Date helpers (drop-in) ----
const TIMEZONE = 'America/New_York'; // keep explicit to avoid surprises

function isDate_(v) {
  return v instanceof Date && !isNaN(v.valueOf());
}

// Parse DisplayValue fallback like "10/08/25" -> Date
function parseDisplayDate_(disp) {
  const s = String(disp || '').trim();
  if (!s) return null;

  // mm/dd/yy or mm/dd/yyyy
  let m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/);
  if (m) {
    let mm = +m[1], dd = +m[2], yy = +m[3];
    if (yy < 100) yy += 2000;
    return new Date(yy, mm - 1, dd);
  }

  // Generic parse as last resort (can be TZ-sensitive)
  const t = Date.parse(s);
  return isNaN(t) ? null : new Date(t);
}

// Convert a sheet cell (raw + display) to safe client forms
function coerceForClientDate_(raw, disp) {
  // 1) Get a Date object if possible (prefer raw Date)
  const d =
    isDate_(raw) ? raw :
      parseDisplayDate_(disp);

  if (!d) {
    // no valid date -> return strings as-is (so UI can still show something)
    return {
      ymd: disp ? String(disp) : '',
      iso: '',
      epochMs: null,
      source: 'none'
    };
  }

  // 2) Format for client
  const ymd = Utilities.formatDate(d, TIMEZONE, 'yyyy-MM-dd');          // date-only
  const iso = Utilities.formatDate(d, TIMEZONE, "yyyy-MM-dd'T'HH:mm:ssZ"); // datetime with -0400 / -0500

  return {
    ymd,         // "2025-10-08"
    iso,         // "2025-10-08T14:59:35-0400"
    epochMs: d.getTime(),
    source: isDate_(raw) ? 'raw' : 'display'
  };
}
function escapeHtml_(s) { return String(s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function ogSizedImage_(url) {
  const u = String(url || '');
  if (!/res\.cloudinary\.com\/[^/]+\/image\/upload\//i.test(u)) return u;
  return u.replace(/\/image\/upload\/(?!c_[^/]*,?w_\d+[^/]*)/i, '/image/upload/c_fill,w_1200,h_630,q_auto,f_jpg/');
}
function baseWebAppUrl_() {
  try { return ScriptApp.getService().getUrl(); }
  catch (_) { return PropertiesService.getScriptProperties().getProperty('WEBAPP_BASE_URL') || ''; }
}
function serveOgPreview_(p) {
  const title = p.title ? String(p.title) : 'Package Photo';
  const desc = p.desc ? String(p.desc) : 'Shared from Caricom Freight';
  const rawImg = String(p.img || '');
  const html = `<!doctype html><html><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml_(title)}</title>
<meta property="og:type" content="website">
<meta property="og:title" content="${escapeHtml_(title)}">
<meta property="og:description" content="${escapeHtml_(desc)}">
<meta property="og:image" content="${escapeHtml_(ogSizedImage_(rawImg))}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml_(title)}">
<meta name="twitter:description" content="${escapeHtml_(desc)}">
<meta name="twitter:image" content="${escapeHtml_(ogSizedImage_(rawImg))}">
</head><body style="margin:0;font-family:system-ui">
<a href="${escapeHtml_(rawImg)}"><img alt="preview" src="${escapeHtml_(rawImg)}" style="max-width:100%;display:block;margin:0 auto"></a>
</body></html>`;
  return HtmlService.createHtmlOutput(html).setTitle(title)
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/** ===== Sheet header helpers ===== */
function _headers_(sh) { return sh.getRange(1, 1, 1, Math.max(1, sh.getLastColumn())).getValues()[0].map(String); }
function _colEx_(headers, canonicalName) {
  const want = String(canonicalName).trim().toUpperCase();
  let idx = headers.findIndex(h => String(h).trim().toUpperCase() === want);
  if (idx >= 0) return idx + 1;
  const syns = SYNONYMS[canonicalName] || [];
  for (let s of syns) {
    const j = headers.findIndex(h => String(h).trim().toUpperCase() === String(s).trim().toUpperCase());
    if (j >= 0) return j + 1;
  }
  return 0;
}
function _ensureRequiredColumns_(sh) {
  let headers = _headers_(sh);
  const need = Object.values(H);
  let changed = false;
  need.forEach(name => {
    if (_colEx_(headers, name) === 0) {
      const col = headers.length + 1;
      sh.getRange(1, col).setValue(name);
      headers.push(name);
      changed = true;
    }
  });
  return changed ? _headers_(sh) : headers;
}
/** Write Status and its synonym "Action" in sync */
function _setStatusBoth_(sh, headers, row, value) {
  const cS = _colEx_(headers, H.status);
  if (cS) sh.getRange(row, cS).setValue(value);
  const actionIdx = headers.findIndex(h => String(h).trim().toUpperCase() === 'ACTION');
  if (actionIdx >= 0) sh.getRange(row, actionIdx + 1).setValue(value);
}

/** ===== Cloudinary upload (no deletions) ===== **/
function cloudinarySign_(params) {
  const entries = Object.keys(params)
    .filter(k => params[k] !== undefined && params[k] !== null && params[k] !== '')
    .sort()
    .map(k => k + '=' + String(params[k]));
  const toSign = entries.join('&') + getCloudinarySecret_();
  const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_1, toSign);
  return bytes.map(b => (b < 0 ? b + 256 : b).toString(16).padStart(2, '0')).join('');
}
function cloudinaryUpload_(dataUrlOrHttp, folder, publicId) {
  if (!dataUrlOrHttp) return '';
  if (/^https?:\/\//i.test(String(dataUrlOrHttp))) return String(dataUrlOrHttp);
  const url = 'https://api.cloudinary.com/v1_1/' + CLOUDINARY_CLOUD_NAME + '/image/upload';
  const ts = String(Math.floor(Date.now() / 1000));
  const payload = {
    file: dataUrlOrHttp,
    folder: String(folder || ''),
    public_id: String(publicId || ''),
    timestamp: ts,
    api_key: CLOUDINARY_API_KEY,
    signature: cloudinarySign_({ folder: folder || '', public_id: publicId || '', timestamp: ts })
  };
  const resp = UrlFetchApp.fetch(url, { method: 'post', payload, muteHttpExceptions: true });
  const code = resp.getResponseCode();
  let json = {};
  try { json = JSON.parse(resp.getContentText() || '{}'); } catch (_) { }
  if (code >= 200 && code < 300 && json.secure_url) return String(json.secure_url);
  throw new Error('Cloudinary upload failed: ' + (json && json.error && json.error.message || ('HTTP ' + code)));
}

/** ===== OCR ===== **/
function ocrLabel(req) {
  if (!req || !req.dataUrl) throw new Error('No image received.');
  const base64 = String(req.dataUrl).split(',')[1];
  const url = 'https://vision.googleapis.com/v1/images:annotate?key=' + getVisionApiKey_();
  const body = { requests: [{ image: { content: base64 }, features: [{ type: 'DOCUMENT_TEXT_DETECTION' }, { type: 'LOGO_DETECTION' }], imageContext: { languageHints: ['en'] } }] };
  const resp = UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true });
  const json = JSON.parse(resp.getContentText() || '{}');
  const r0 = json.responses && json.responses[0] || {};
  const text = (r0.fullTextAnnotation && r0.fullTextAnnotation.text) || '';
  const lines = String(text).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  return { ok: true, text, lines };
}
function ocrLabelFromUrl_(url) {
  const get = UrlFetchApp.fetch(url, { muteHttpExceptions: true });
  const blob = get.getBlob();
  const base64 = Utilities.base64Encode(blob.getBytes());
  const api = 'https://vision.googleapis.com/v1/images:annotate?key=' + getVisionApiKey_();
  const body = { requests: [{ image: { content: base64 }, features: [{ type: 'DOCUMENT_TEXT_DETECTION' }, { type: 'LOGO_DETECTION' }], imageContext: { languageHints: ['en'] } }] };
  const r = UrlFetchApp.fetch(api, { method: 'post', contentType: 'application/json', payload: JSON.stringify(body), muteHttpExceptions: true });
  const j = JSON.parse(r.getContentText() || '{}');
  const r0 = j.responses && j.responses[0] || {};
  const text = (r0.fullTextAnnotation && r0.fullTextAnnotation.text) || '';
  const lines = String(text).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  return { ok: true, text, lines };
}

/** ===== Analyzer (router stub + helpers) ===== **/
var EngineRouter = (typeof EngineRouter === 'object' && EngineRouter) || { analyze: function (lines) { return {}; } };

var CommonDetect = (function () {
  function detectGenericTracking_(lines) {
    const T = (lines || []).map(String).join('\n').toUpperCase();
    const compact = T.replace(/[\s-]/g, '');
    let hits = [];
    const m1z = compact.match(/1Z[0-9A-Z]{16}/g); if (m1z) hits = hits.concat(m1z);
    const amz = T.match(/\bTBA[0-9A-Z-]+\b/g); if (amz) hits = hits.concat(amz.map(s => s.replace(/-/g, '')));
    const nums = T.match(/\b\d{12,22}\b/g); if (nums) hits = hits.concat(nums);
    hits = Array.from(new Set(hits));
    return { tracking: pickBestTracking_(hits), candidates: hits };
  }
  function pickBestTracking_(cands) {
    if (!cands || !cands.length) return '';
    function rank(s) {
      s = String(s).toUpperCase();
      if (/^1Z[0-9A-Z]{16}$/.test(s)) return 100;
      if (/^TBA[A-Z0-9]+$/.test(s)) return 90;
      if (/^\d{20,22}$/.test(s)) return 80;
      if (/^\d{15}$/.test(s)) return 70;
      if (/^\d{12}$/.test(s)) return 60;
      return 10;
    }
    return cands.slice().sort((a, b) => rank(b) - rank(a))[0];
  }
  function extractNameCandidates_(lines) {
    const out = [];
    (lines || []).forEach(s => {
      const t = String(s || '').trim();
      if (!t || /\d/.test(t) || t.length < 3 || !/[AEIOUY]/i.test(t)) return;
      out.push(t);
    });
    return Array.from(new Set(out));
  }
  function detectDimensions_(lines) {
    const T = (lines || []).join(' ').toUpperCase();
    const m = T.match(/(\d+(?:\.\d+)?)\s*[X×]\s*(\d+(?:\.\d+)?)\s*[X×]\s*(\d+(?:\.\d+)?)/);
    return m ? { L: m[1], W: m[2], H: m[3] } : { L: '', W: '', H: '' };
  }
  function detectShipper_(lines) {
    const T = (lines || []).join(' ').toUpperCase();
    if (T.includes('WALMART')) return { name: 'WALMART', address: '', phone: '' };
    if (T.includes('AMAZON')) return { name: 'AMAZON', address: '', phone: '' };
    return { name: '', address: '', phone: '' };
  }
  function detectWeight_(lines) {
    const T = (lines || []).join(' ').toUpperCase().replace(/\s+/g, ' ');
    const prefer = T.match(/\b(?:WEIGHT|WT|WGT)\s*[:#]?\s*([0-9]+(?:\.[0-9]+)?)\s*(LB|LBS|POUND|POUNDS|KG|KGS|KILOGRAMS?|OZ|OZS|OUNCES?|G|GRAMS?)\b/);
    const spaced = T.match(/\b([0-9]+(?:\.[0-9]+)?)\s*(LB|LBS|POUND|POUNDS|KG|KGS|KILOGRAMS?|OZ|OZS|OUNCES?|G|GRAMS?)\b/);
    const tight = T.match(/\b([0-9]+(?:\.[0-9]+)?)(LB|LBS|KG|KGS|OZ|OZS|G)\b/);
    const m = prefer || spaced || tight;
    if (!m) return '';
    const n = parseFloat(String(m[1]).replace(',', '.'));
    if (!isFinite(n) || n <= 0) return '';
    const u = String(m[2] || '').toUpperCase();
    let lbs = n;
    if (u.startsWith('KG')) lbs = n * 2.20462262;
    else if (u.startsWith('OZ')) lbs = n / 16;
    else if (u === 'G' || u.startsWith('GRAM')) lbs = n / 453.59237;
    return String(Math.round(lbs * 10) / 10);
  }
  return { detectGenericTracking_, pickBestTracking_, extractNameCandidates_, detectDimensions_, detectShipper_, detectWeight_ };
})();

function analyzeScan(obj) {
  const lines = (obj && obj.lines) || [];
  const force = (obj && obj.forceEngine) || '';
  let result = {};
  try { result = EngineRouter.analyze(lines, force) || {}; } catch (_) { result = {}; }

  const generic = CommonDetect.detectGenericTracking_(lines);
  if (!result.tracking) result.tracking = generic.tracking || '';
  if (!result.trackingCandidates) result.trackingCandidates = generic.candidates || [];
  if (!result.carrierGuess || result.carrierGuess === 'Unknown') {
    const t = String(result.tracking || '').toUpperCase();
    if (/^1Z[0-9A-Z]{16}$/.test(t)) result.carrierGuess = 'UPS';
    else if (/^TBA[A-Z0-9]+$/.test(t)) result.carrierGuess = 'AMAZON';
    else if (/^\d{12}$/.test(t)) result.carrierGuess = 'FEDEX';
    else if (/^\d{20,22}$/.test(t)) result.carrierGuess = 'USPS';
    else result.carrierGuess = 'Unknown';
  }
  const dims = CommonDetect.detectDimensions_(lines);
  result.lengthIn = result.lengthIn || dims.L || '';
  result.widthIn = result.widthIn || dims.W || '';
  result.heightIn = result.heightIn || dims.H || '';
  result.weight = result.weight || CommonDetect.detectWeight_(lines) || '';

  const names = CommonDetect.extractNameCandidates_(lines).slice(0, 6);
  if (!result.nameSuggestions) result.nameSuggestions = names;

  const ship = CommonDetect.detectShipper_(lines);
  result.shipperName = result.shipperName || ship.name || '';
  result.shipperAddress = result.shipperAddress || ship.address || '';
  result.shipperPhone = result.shipperPhone || ship.phone || '';
  result.cleanedLines = result.cleanedLines || lines;

  // Simple customer match (optional list)
  try {
    const customers = loadCustomers_();
    const match = matchCustomer_(result.cleanedLines, result.nameSuggestions, customers);
    result.matchName = result.matchName || match.matchName || '';
    result.matchFound = !!result.matchName;
  } catch (_) { }
   // ←–––––––– ensure REF is set (e.g., LB121) and surfaced in cleanedLines for UI
   result = finalizeParsed_(result, lines);
  return result;
}

/** ===== Hot snapshot (dup index + queue) ===== **/
const SNAPSHOT_CACHE_TTL_SEC = 90;
const SNAPSHOT_VERSION_KEY = 'OCR_SNAPSHOT_VERSION';
function _getSnapshotVersion_() { const p = PropertiesService.getScriptProperties(); return Number(p.getProperty(SNAPSHOT_VERSION_KEY) || '0') || 0; }
function _bumpSnapshotVersion_() { const p = PropertiesService.getScriptProperties(); const next = _getSnapshotVersion_() + 1; p.setProperty(SNAPSHOT_VERSION_KEY, String(next)); return next; }

function _statusCol_(headers, sh, last) {
  let c = _colEx_(headers, H.status);
  if (c && last >= 2) {
    const vals = sh.getRange(2, c, last - 1, 1).getValues();
    for (let i = 0; i < vals.length; i++) { if (String(vals[i][0] || '').trim() !== '') return c; }
  }
  const altIdx = headers.findIndex(h => String(h || '').trim().toUpperCase() === 'ACTION');
  return altIdx >= 0 ? (altIdx + 1) : (c || 0);
}

function getHotSnapshot(opt) {
  const mode = _resolveMode_(opt);
  _reapStaleLocks_(mode);
  const list = listCapturedOrInReview({ mode });
  return { version: Date.now(), captured: list, dupRef: {}, dupTrk: {} };
}

function buildHotSnapshot_(opt) {
  const mode = _resolveMode_(opt);
  const ss = openDb_(mode);
  const sh = ss.getSheetByName(OUTPUT_TAB);
  if (!sh) return { version: _getSnapshotVersion_(), ts: new Date().toISOString(), lastRow: 0, captured: [], dupRef: {}, dupTrk: {} };
  const headers = _headers_(sh);
  const last = sh.getLastRow();
  if (last < 2) return { version: _getSnapshotVersion_(), ts: new Date().toISOString(), lastRow: last, captured: [], dupRef: {}, dupTrk: {} };

  const cStatus = _statusCol_(headers, sh, last);
  const cLabel = _colEx_(headers, H.labelUrl);
  const cNotes = _colEx_(headers, H.notes);
  const cTs = _colEx_(headers, H.timestamp);
  const cPkg1 = _colEx_(headers, H.pkg1);
  const cPkg5 = _colEx_(headers, H.pkg5);
  const cOcrJ = _colEx_(headers, H.ocrJson);
  const cOcrS = _colEx_(headers, H.ocrStatus);
  const cOcrT = _colEx_(headers, H.ocrTs);
  const cRef = _colEx_(headers, H.ref);
  const cTrk = _colEx_(headers, H.tracking);

  const vals = sh.getRange(2, 1, last - 1, headers.length).getValues();
  const locks = getActiveLocksMap_(mode);
  const captured = [];
  const dupRef = Object.create(null);
  const dupTrk = Object.create(null);

  for (let i = 0; i < vals.length; i++) {
    const rowNo = i + 2;
    const status = cStatus ? String(vals[i][cStatus - 1] || '').trim().toUpperCase() : '';
    if (status === STATUS.CAPTURED) {
      const tsCell = cTs ? vals[i][cTs - 1] : '';
      const tsIso = (tsCell && tsCell.toISOString) ? tsCell.toISOString() : (tsCell || '');
      const pkgs = [];
      if (cPkg1 && cPkg5 && cPkg5 >= cPkg1) {
        for (let c = cPkg1 - 1; c <= cPkg5 - 1; c++) pkgs.push(String(vals[i][c] || ''));
      }
      captured.push({
        row: rowNo,
        labelUrl: cLabel ? String(vals[i][cLabel - 1] || '') : '',
        notes: cNotes ? String(vals[i][cNotes - 1] || '') : '',
        timestamp: tsIso,
        packageUrls: pkgs,
        ocrJson: cOcrJ ? String(vals[i][cOcrJ - 1] || '') : '',
        ocrStatus: cOcrS ? String(vals[i][cOcrS - 1] || '') : '',
        ocrTimestamp: cOcrT ? String(vals[i][cOcrT - 1] || '') : '',
        lockedBy: (locks[rowNo] && locks[rowNo].by) || '',
        lockedUntil: (locks[rowNo] && locks[rowNo].until) || ''
      });
    }
    if (status === STATUS.FINALIZED) {
      if (cRef) {
        const r = String(vals[i][cRef - 1] || '').trim().toUpperCase();
        if (r) dupRef[r] = rowNo;
      }
      if (cTrk) {
        const t = String(vals[i][cTrk - 1] || '').trim().toUpperCase();
        if (t) dupTrk[t] = rowNo;
      }
    }
  }
  return { version: _getSnapshotVersion_(), ts: new Date().toISOString(), lastRow: last, captured, dupRef, dupTrk };
}
function _reapStaleLocks_(mode) {
  const lsh = getLocksSheet_(mode);
  const last = lsh.getLastRow();
  if (last < 2) return 0;

  const now = Date.now();
  const vals = lsh.getRange(2, 1, last - 1, 5).getValues(); // [row, reviewerId, alias, lockedAtMs, lockedUntilMs]
  const keep = [];
  let changed = 0;

  const main = openDb_(mode).getSheetByName(OUTPUT_TAB);
  const headers = _ensureRequiredColumns_(main);
  const cStat = _colEx_(headers, H.status);

  for (let i = 0; i < vals.length; i++) {
    const [row, , , , until] = vals[i];
    const untilMs = typeof until === 'number' ? until : (until && until.getTime ? until.getTime() : 0);
    if (untilMs > now) { keep.push(vals[i]); continue; }

    // Lock expired → if the main row is IN_REVIEW, send it back to CAPTURED
    if (cStat) {
      const state = String(main.getRange(row, cStat).getDisplayValue() || '').toUpperCase();
      if (state === STATUS.IN_REVIEW) {
        _setStatusBoth_(main, headers, row, STATUS.CAPTURED);
        changed++;
      }
    }
  }

  // Rewrite Locks sheet
  lsh.getRange(2, 1, last - 1, 5).clearContent();
  if (keep.length) lsh.getRange(2, 1, keep.length, 5).setValues(keep);

  if (changed) try { _bumpSnapshotVersion_(); } catch (_) { }
  return changed;
}
function _rowLocksMap_(mode) {
  const m = new Map();
  const lsh = getLocksSheet_(mode);
  const last = lsh.getLastRow();
  if (last >= 2) {
    const vals = lsh.getRange(2, 1, last - 1, 5).getValues(); // [row, reviewerId, alias, lockedAtMs, lockedUntilMs]
    for (const [row, reviewerId, alias, , until] of vals) {
      m.set(Number(row || 0), { reviewerId, alias, lockedUntilMs: Number(until || 0) });
    }
  }
  return m;
}

function listCapturedOrInReview(opt) {
  const mode = _resolveMode_(opt);
  _reapStaleLocks_(mode);

  const main = openDb_(mode).getSheetByName(OUTPUT_TAB);
  const headers = _ensureRequiredColumns_(main);

  const cS = _colEx_(headers, H.status);
  const cUrl = _colEx_(headers, H.labelUrl) || _colEx_(headers, 'Label Photo URL');
  const cNotes = _colEx_(headers, H.notes) || _colEx_(headers, 'Additional Info');
  const cTs = _colEx_(headers, H.timestamp);
  const cOcr = _colEx_(headers, H.ocrJson);

  // Optional combined pkg column; if absent, we’ll fall back to pkg1..pkg5
  const cPkgs = _colEx_(headers, 'Package Photo URLs');

  const cPkg1 = _colEx_(headers, H.pkg1);
  const cPkg2 = _colEx_(headers, H.pkg2);
  const cPkg3 = _colEx_(headers, H.pkg3);
  const cPkg4 = _colEx_(headers, H.pkg4);
  const cPkg5 = _colEx_(headers, H.pkg5);

  const rng = main.getDataRange().getValues();
  const locks = _rowLocksMap_(mode); // returns Map with { reviewerId, alias, lockedUntilMs }
  const out = [];

  for (let r = 2; r <= rng.length; r++) {
    const rowVals = rng[r - 1];
    const state = cS ? String(rowVals[cS - 1] || '').toUpperCase() : '';
    if (state !== STATUS.CAPTURED && state !== STATUS.IN_REVIEW) continue;

    const lock = locks.get(r) || null;

    // Build package URLs
    let packageUrls = [];
    if (cPkgs) { // JSON/CSV bucket column
      const raw = String(rowVals[cPkgs - 1] || '').trim();
      if (raw) {
        try { const a = JSON.parse(raw); packageUrls = Array.isArray(a) ? a : []; }
        catch (e) { packageUrls = raw.split(',').map(s => s.trim()).filter(Boolean); }
      }
    } else {
      // Fall back to the five separate columns
      const take = (c) => c ? String(rowVals[c - 1] || '') : '';
      packageUrls = [take(cPkg1), take(cPkg2), take(cPkg3), take(cPkg4), take(cPkg5)].filter(Boolean);
    }

    const tsCell = cTs ? rowVals[cTs - 1] : '';
    const timestamp = (tsCell && tsCell.toISOString) ? tsCell.toISOString() : (tsCell || '');

    out.push({
      row: r,
      labelUrl: cUrl ? String(rowVals[cUrl - 1] || '') : '',
      notes: cNotes ? String(rowVals[cNotes - 1] || '') : '',
      timestamp,
      ocrJson: cOcr ? String(rowVals[cOcr - 1] || '') : '',
      packageUrls,
      lockedBy: lock ? (lock.alias || lock.reviewerId || 'someone') : '',
      lockedUntil: lock ? lock.lockedUntilMs : 0,
      status: state
    });
  }
  return out;
}
/** ===== Review queue APIs (mode-aware) ===== **/
// Keep this thin alias
function listCapturedQuick(opt) {
  const mode = _resolveMode_(opt);
  _reapStaleLocks_(mode);
  return listCapturedOrInReview({ mode }); // returns CAPTURED + IN_REVIEW
}

// Keep this snapshot getter
function getHotSnapshot(opt) {
  const snap = buildHotSnapshot_(opt); // already in your file
  return {
    version: snap.version,
    ts: snap.ts,
    lastRow: snap.lastRow,
    captured: snap.captured, // CAPTURED only + lock decorations
    dupRef: snap.dupRef,
    dupTrk: snap.dupTrk
  };
}
function listCaptured(opt) {
  const limit = Number(opt && opt.limit) || 200;
  const mode = _resolveMode_(opt);
  _reapStaleLocks_(mode);

  const ss = openDb_(mode);
  const sh = ss.getSheetByName(OUTPUT_TAB);
  if (!sh) return [];
  const headers = _ensureRequiredColumns_(sh);
  const last = sh.getLastRow();
  if (last < 2) return [];

  const cStatus = _statusCol_(headers, sh, last);
  const cLabel = _colEx_(headers, H.labelUrl) || _colEx_(headers, 'Label Photo URL');
  const cTemp = _colEx_(headers, H.tempId);
  const cNotes = _colEx_(headers, H.notes) || _colEx_(headers, 'Additional Info');
  const cTs = _colEx_(headers, H.timestamp);
  const cOcrJ = _colEx_(headers, H.ocrJson);
  const cOcrS = _colEx_(headers, H.ocrStatus);
  const cOcrT = _colEx_(headers, H.ocrTs);

  // package columns (both styles supported)
  const cPkgs = _colEx_(headers, 'Package Photo URLs'); // optional combined JSON/CSV col
  const cPkg1 = _colEx_(headers, H.pkg1);
  const cPkg2 = _colEx_(headers, H.pkg2);
  const cPkg3 = _colEx_(headers, H.pkg3);
  const cPkg4 = _colEx_(headers, H.pkg4);
  const cPkg5 = _colEx_(headers, H.pkg5);

  const vals = sh.getRange(2, 1, last - 1, headers.length).getValues();
  const lockMap = getActiveLocksMap_(mode);

  const includeInReview = !!(opt && opt.includeInReview);
  const out = [];

  for (let i = 0; i < vals.length && out.length < limit; i++) {
    const rowNo = i + 2;
    const state = cStatus ? String(vals[i][cStatus - 1] || '').trim().toUpperCase() : '';
    if (state !== STATUS.CAPTURED && !(includeInReview && state === STATUS.IN_REVIEW)) continue;

    const tsCell = cTs ? vals[i][cTs - 1] : '';
    const tsIso = (tsCell && tsCell.toISOString) ? tsCell.toISOString() : (tsCell || '');

    // build package urls
    let packageUrls = [];
    if (cPkgs) {
      const raw = String(vals[i][cPkgs - 1] || '').trim();
      if (raw) {
        try { const a = JSON.parse(raw); packageUrls = Array.isArray(a) ? a : []; }
        catch (e) { packageUrls = raw.split(',').map(s => s.trim()).filter(Boolean); }
      }
    } else {
      const take = (c) => c ? String(vals[i][c - 1] || '') : '';
      packageUrls = [take(cPkg1), take(cPkg2), take(cPkg3), take(cPkg4), take(cPkg5)].filter(Boolean);
    }

    out.push({
      row: rowNo,
      tempId: cTemp ? String(vals[i][cTemp - 1] || '') : '',
      labelUrl: cLabel ? String(vals[i][cLabel - 1] || '') : '',
      notes: cNotes ? String(vals[i][cNotes - 1] || '') : '',
      timestamp: tsIso,
      ocrJson: cOcrJ ? String(vals[i][cOcrJ - 1] || '') : '',
      ocrStatus: cOcrS ? String(vals[i][cOcrS - 1] || '') : '',
      ocrTimestamp: cOcrT ? String(vals[i][cOcrT - 1] || '') : '',
      packageUrls,
      lockedBy: (lockMap[rowNo] && lockMap[rowNo].by) || '',
      lockedUntil: (lockMap[rowNo] && lockMap[rowNo].until) || '',
      status: state
    });
  }
  return out;
}
function getCapturedRow(row, opt) {
  const mode = _resolveMode_(opt);
  const ss = openDb_(mode);
  const sh = ss.getSheetByName(OUTPUT_TAB);
  if (!sh) return { ok: false, code: 'NO_SHEET', message: 'Output sheet missing' };
  const last = sh.getLastRow();
  const r = Number(row);
  if (!isFinite(r) || r < 2 || r > last) return { ok: false, code: 'OUT_OF_RANGE', message: 'Row out of range', requested: r, lastRow: last };
  const headers = _ensureRequiredColumns_(sh);
  const cLabel = _colEx_(headers, H.labelUrl);
  const cNotes = _colEx_(headers, H.notes);
  const cTs = _colEx_(headers, H.timestamp);
  const cPkg1 = _colEx_(headers, H.pkg1);
  const cPkg5 = _colEx_(headers, H.pkg5);
  const cOcrJ = _colEx_(headers, H.ocrJson);
  const cOcrS = _colEx_(headers, H.ocrStatus);
  const cOcrT = _colEx_(headers, H.ocrTs);

  const vals = sh.getRange(r, 1, 1, headers.length).getValues()[0];
  const labelUrl = cLabel ? String(vals[cLabel - 1] || '') : '';
  const notes = cNotes ? String(vals[cNotes - 1] || '') : '';
  const tsCell = cTs ? vals[cTs - 1] : '';
  const timestamp = (tsCell && tsCell.toISOString) ? tsCell.toISOString() : (tsCell || '');
  const packageUrls = [];
  if (cPkg1 && cPkg5 && cPkg5 >= cPkg1) {
    for (let i = cPkg1 - 1; i <= cPkg5 - 1; i++) packageUrls.push(String(vals[i] || ''));
  }
  const ocrJsonRaw = cOcrJ ? String(vals[cOcrJ - 1] || '') : '';
  const ocrStatus = cOcrS ? String(vals[cOcrS - 1] || '') : '';
  const ocrTimestamp = cOcrT ? String(vals[cOcrT - 1] || '') : '';
  return { ok: true, row: r, labelUrl, notes, timestamp, packageUrls, ocrJsonRaw, ocrStatus, ocrTimestamp };
}
function cacheOcrJson(row, json, opt) {
  const mode = _resolveMode_(opt);
  const ss = openDb_(mode);
  const sh = ss.getSheetByName(OUTPUT_TAB);
  if (!sh) return { ok: false, message: 'No sheet' };
  const headers = _ensureRequiredColumns_(sh);
  const cJ = _colEx_(headers, H.ocrJson);
  const cS = _colEx_(headers, H.ocrStatus);
  const cT = _colEx_(headers, H.ocrTs);
  if (cJ) sh.getRange(row, cJ).setValue(JSON.stringify(json || {}));
  if (cS) sh.getRange(row, cS).setValue('CACHED');
  if (cT) sh.getRange(row, cT).setValue(new Date());
  try { _bumpSnapshotVersion_(); } catch (_) { }
  return { ok: true };
}
function analyzeCapturedRow(row, opt) {
  const rec = getCapturedRow(row, opt);
  if (!rec.ok) throw new Error(rec.message || 'load failed');
  if (!rec.labelUrl) throw new Error('No label URL on this row');
  const o = ocrLabelFromUrl_(rec.labelUrl);
  const analysis = analyzeScan({ lines: o.lines, forceEngine: '' });
  return Object.assign({ ok: true, labelUrl: rec.labelUrl, text: o.text, lines: o.lines || [] }, analysis);
}
function ocrFromLabelUrl(url) {
  if (!url) throw new Error('Missing label URL');
  const o = ocrLabelFromUrl_(url);
  return { ok: true, lines: o.lines || [], text: o.text || '' };
}

/** ===== Duplicate check (FINALIZED only) ===== **/
function checkDuplicate(ref, tracking, opt) {
  const mode = _resolveMode_(opt);
  const ss = openDb_(mode);
  const sh = ss.getSheetByName(OUTPUT_TAB) || ss.insertSheet(OUTPUT_TAB);
  const headers = _ensureRequiredColumns_(sh);
  const last = sh.getLastRow();
  if (last < 2) return { found: false };

  const refCol = _colEx_(headers, H.ref);
  const trkCol = _colEx_(headers, H.tracking);
  const statusCol = _colEx_(headers, H.status);

  const isFinal = (r) => statusCol && String(sh.getRange(r, statusCol).getValue() || '').toUpperCase() === STATUS.FINALIZED;

  ref = String(ref || '').trim();
  tracking = String(tracking || '').trim();

  if (ref && !/^TMP-/i.test(ref) && refCol) {
    const rng = sh.getRange(2, refCol, last - 1, 1);
    const hit = rng.createTextFinder(ref).matchEntireCell(true).findNext();
    if (hit && isFinal(hit.getRow())) return { found: true, by: 'REF', row: hit.getRow() };
  }
  if (tracking && trkCol) {
    const rng = sh.getRange(2, trkCol, last - 1, 1);
    const hit = rng.createTextFinder(tracking).matchEntireCell(true).findNext();
    if (hit && isFinal(hit.getRow())) return { found: true, by: 'TRACKING', row: hit.getRow() };
  }
  return { found: false };
}

/** ===== Save / Finalize ===== **/
function generateTempRef_() {
  const d = new Date(); const pad = n => String(n).padStart(2, '0');
  return `TMP-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${Utilities.getUuid().slice(0, 4).toUpperCase()}`;
}

function saveScan(payload, opt) {
  const mode = _resolveMode_(opt);
  const ss = openDb_(mode);
  const sh = ss.getSheetByName(OUTPUT_TAB) || ss.insertSheet(OUTPUT_TAB);
  const headers = _ensureRequiredColumns_(sh);
  const now = new Date();
  const overwriteRow = Number(payload && payload.overwriteRow || 0) || 0;

  // Normalize inputs
  const carrier = String(payload.carrier || '').trim();
  const tracking = String(payload.tracking || '').trim();
  const ref = String(payload.ref || '').trim();
  const consignee = String(payload.consignee || '').trim();
  const consigneePhone = String(payload.consigneePhone || '').trim();
  const customerEmail = String(payload.customerEmail || '').trim();
  const customerPhone = String(payload.customerPhone1 || '').trim();
  const forwarder = String(payload.forwarder || '').trim();
  const shipperName = String(payload.shipperName || '').trim();
  const shipperPhone = String(payload.shipperPhone || '').trim();
  const shipperAddress = String(payload.shipperAddress || '').trim();
  const weight = String(payload.weight || '').trim();
  const lengthIn = String(payload.lengthIn || '').trim();
  const widthIn = String(payload.widthIn || '').trim();
  const heightIn = String(payload.heightIn || '').trim();
  const dateStr = String(payload.date || '').trim();
  const parcel = String(payload.parcelCount || '').trim();
  const notes = String(payload.additionalInfo || '').trim();
  const labelType = String(payload.labelType || '').trim().toUpperCase();

  // Only FINALIZED rows are dup-indexed (in this mode)
  const dup = checkDuplicate(ref, tracking, { mode });
  if (dup.found && (!overwriteRow || overwriteRow !== dup.row)) {
    return { ok: false, needsConfirm: true, by: dup.by, row: dup.row, message: 'Duplicate by ' + dup.by + ' at row ' + dup.row };
  }

  // Preserve existing URLs on overwrite
  let existing = { label: '', pkgs: ['', '', '', '', ''] };
  if (overwriteRow >= 2) {
    const cLabel = _colEx_(headers, H.labelUrl);
    const cS = _colEx_(headers, H.pkg1);
    if (cLabel && cS) {
      const rowVals = sh.getRange(overwriteRow, 1, 1, headers.length).getValues()[0] || [];
      existing.label = String(rowVals[cLabel - 1] || '');
      existing.pkgs = [
        String(rowVals[cS - 1] || ''), String(rowVals[cS] || ''), String(rowVals[cS + 1] || ''),
        String(rowVals[cS + 2] || ''), String(rowVals[cS + 3] || '')
      ];
    }
  }

  // Uploads (only for data: URLs)
  const labelDataUrl = payload.labelDataUrl || '';
  const packageDataArr = Array.isArray(payload.packageDataArr) ? payload.packageDataArr.slice(0, 5) : [];
  const uploadKey = (ref && !/^TMP-/i.test(ref)) ? ref : (tracking || generateTempRef_());
  const labelUrl = labelDataUrl ? cloudinaryUpload_(labelDataUrl, 'labels', uploadKey + '_label') : existing.label;
  const pkgUrls = existing.pkgs.slice();
  for (let i = 0; i < 5; i++) {
    const d = packageDataArr[i];
    if (d) pkgUrls[i] = cloudinaryUpload_(d, 'packages', uploadKey + '_pkg' + (i + 1));
  }

  const rowVals = new Array(headers.length).fill('');
  const set = (name, val) => { const c = _colEx_(headers, name); if (c) rowVals[c - 1] = val; };

  set(H.timestamp, now);
  set(H.labelType, labelType);
  set(H.carrier, carrier);
  set(H.tracking, tracking);
  set(H.ref, ref);
  set(H.consignee, consignee);
  set(H.consigneePhone, consigneePhone);
  set(H.customerEmail, customerEmail);
  set(H.customerPhone, customerPhone);
  set(H.forwarder, forwarder);
  set(H.shipperName, shipperName);
  set(H.shipperPhone, shipperPhone);
  set(H.shipperAddress, shipperAddress);
  set(H.weight, weight);
  set(H.len, lengthIn);
  set(H.wid, widthIn);
  set(H.hgt, heightIn);
  set(H.date, dateStr);
  set(H.parcel, parcel);
  set(H.labelUrl, labelUrl);
  set(H.pkg1, pkgUrls[0]); set(H.pkg2, pkgUrls[1]); set(H.pkg3, pkgUrls[2]); set(H.pkg4, pkgUrls[3]); set(H.pkg5, pkgUrls[4]);
  set(H.notes, notes);

  // Status to FINALIZED (and Action sync)
  const targetRow = overwriteRow && overwriteRow >= 2 ? overwriteRow : (sh.getLastRow() + 1);
  sh.getRange(targetRow, 1, 1, headers.length).setValues([rowVals]);
  _setStatusBoth_(sh, headers, targetRow, STATUS.FINALIZED);

  // Keep index-compat columns populated too
  if (headers.length >= COL_REF) sh.getRange(targetRow, COL_REF).setValue(ref);
  if (headers.length >= COL_TRACKING) sh.getRange(targetRow, COL_TRACKING).setValue(tracking);

  // Label type catalog
  try { if (labelType) ensureLabelType_(labelType, (overwriteRow ? 'finalize' : 'create')); } catch (_) { }

  // Customer DB upsert
  try { if (consignee) upsertCustomer_(consignee, customerEmail, customerPhone, forwarder, overwriteRow ? 'finalize' : 'create'); } catch (_) { }

  // Refinement log (non-critical)
  if (ENABLE_REFINEMENT_LOGGING) {
  try {
    logTrainingExample_({
      fromQueue: overwriteRow >= 2,
      rowSaved: targetRow,
      labelUrl,
      rawLines: payload.rawLines || [],
      alg: normalizeAlg_(payload.algSnapshot || {}),
      user: Object.assign(toUserObj_(payload), { labelType }),
      saved: Object.assign(toUserObj_(payload), { labelType }),
      notes
    });
  } catch (_) {}
}

  try { _bumpSnapshotVersion_(); } catch (_) { }
  return { 
    ok: true, 
    row: targetRow,
    status: STATUS.FINALIZED,
    missingPackagePhoto: !pkgUrls.filter(Boolean).length, 
    labelUrl, pkgUrls, 
    message: 'Saved.' 
    };
}

function finalizeCapturedRow(row, payload, opt) {
  const mode = _resolveMode_(opt);
  const ss = openDb_(mode);
  const sh = ss.getSheetByName(OUTPUT_TAB);
  if (!sh) return { ok: false, code: 'NO_SHEET', message: 'Output sheet missing' };

  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    row = Number(row || 0);
    const headers = _ensureRequiredColumns_(sh);
    const cReviewer = _colEx_(headers, H.reviewer);
    const cTs = _colEx_(headers, H.reviewTs);

    const claim = claimCapturedRow(row, payload && payload.reviewerId || '', payload && payload.reviewerAlias || '', { mode });
    if (!claim.ok && claim.code === 'LOCKED') return { ok: false, code: 'LOCKED', message: 'Locked by ' + (claim.by || 'someone') };

    const res = saveScan(Object.assign({}, payload, { overwriteRow: row }), { mode });
    if (!res || !res.ok) return res;

    // Clear lock+reviewer
    if (cReviewer) sh.getRange(row, cReviewer).clearContent();
    if (cTs) sh.getRange(row, cTs).clearContent();

    try { _bumpSnapshotVersion_(); } catch (_) { }
    return res;
  } finally { lock.releaseLock(); }
}

/** ===== Delete captured (no image deletion) ===== **/
function deleteCapturedRow(row, opt) {
  const mode = _resolveMode_(opt);
  row = Number(row || 0);
  if (!row || row < 2) return { ok: false, message: 'Bad row' };

  const sh = openDb_(mode).getSheetByName(OUTPUT_TAB);
  const headers = _ensureRequiredColumns_(sh);
  const cS = _colEx_(headers, H.status);
  if (!cS) return { ok: false, message: 'No status col' };

  const status = String(sh.getRange(row, cS).getValue() || '').toUpperCase();
  if (status === STATUS.FINALIZED) {
    // Safety: never turn a FINALIZED record into DELETED
    return { ok: true, skipped: 'already_finalized' };
  }
  if (status !== STATUS.CAPTURED && status !== STATUS.IN_REVIEW) {
    return { ok: false, message: `Not deletable in state ${status}` };
  }

  _setStatusBoth_(sh, headers, row, STATUS.DELETED);
  try { _bumpSnapshotVersion_(); } catch (_) { }
  return { ok: true };
}

/** ===== Locks ===== **/
function getLocksSheet_(mode) {
  const ss = openDb_(mode);
  const sh = ss.getSheetByName(LOCKS_TAB) || ss.insertSheet(LOCKS_TAB);
  // We store: [Row, By, Alias, LockedAt, Until]
  if (sh.getLastRow() === 0) sh.appendRow(['Row', 'By', 'Alias', 'LockedAt', 'Until']);
  return sh;
}

function getActiveLocksMap_(mode) {
  const sh = getLocksSheet_(mode);
  const last = sh.getLastRow();
  const out = {};
  if (last < 2) return out;

  const vals = sh.getRange(2, 1, last - 1, 5).getValues(); // [row, by, alias, lockedAt, until]
  const now = Date.now();
  for (let i = 0; i < vals.length; i++) {
    const r = Number(vals[i][0] || 0);
    const by = String(vals[i][1] || '');
    const alias = String(vals[i][2] || '');
    // 'until' is column 5
    const untilV = vals[i][4];
    const untilMs = (untilV instanceof Date) ? untilV.getTime() : Number(untilV || 0);
    if (r > 0 && untilMs > now) out[r] = { by: (alias || by || ''), until: new Date(untilMs).toISOString() };
  }
  return out;
}
function claimCapturedRow(row, reviewerId, reviewerAlias, opt) {
  const mode = _resolveMode_(opt);
  row = Number(row || 0);

  _reapStaleLocks_(mode);

  const main = openDb_(mode).getSheetByName(OUTPUT_TAB);
  const headers = _ensureRequiredColumns_(main);
  const cS = _colEx_(headers, H.status);

  const state = String(main.getRange(row, cS).getDisplayValue() || '').toUpperCase();
  if (state === STATUS.FINALIZED || state === STATUS.DELETED) {
    return { ok: false, code: 'TAKEN' };
  }

  // lookup existing lock
  const lsh = getLocksSheet_(mode);
  const last = lsh.getLastRow();
  let cur = null;
  if (last >= 2) {
    const vals = lsh.getRange(2, 1, last - 1, 5).getValues();
    for (const v of vals) {
      if (Number(v[0]) === row) { cur = { reviewerId: v[1], alias: v[2], until: Number(v[4] || 0) }; break; }
    }
  }

  const now = Date.now();
  const canTake =
    !cur || cur.reviewerId === reviewerId || (cur.until && cur.until <= now);

  if (!canTake) {
    return { ok: false, code: 'LOCKED', by: cur.alias || cur.reviewerId, until: cur.until };
  }

  // take/extend lock + ensure IN_REVIEW
  _setStatusBoth_(main, headers, row, STATUS.IN_REVIEW);

  // upsert lock row
  let wrote = false;
  if (last >= 2) {
    const vals = lsh.getRange(2, 1, last - 1, 5).getValues();
    for (let i = 0; i < vals.length; i++) {
      if (Number(vals[i][0]) === row) {
        vals[i] = [row, reviewerId, reviewerAlias || '', now, now + LOCK_TTL_MS];
        lsh.getRange(2, 1, last - 1, 5).setValues(vals);
        wrote = true;
        break;
      }
    }
  }
  if (!wrote) {
    lsh.appendRow([row, reviewerId, reviewerAlias || '', now, now + LOCK_TTL_MS]);
  }

  try { _bumpSnapshotVersion_(); } catch (_) { }
  return { ok: true, id: reviewerId, alias: reviewerAlias || '' };
}
function releaseCapturedRow(row, reviewerId, opt) {
  const mode = _resolveMode_(opt);
  row = Number(row || 0);

  // --- Main sheet: revert status if needed (always run this, even if no locks row exists)
  const main = openDb_(mode).getSheetByName(OUTPUT_TAB);
  const headers = _ensureRequiredColumns_(main);

  const cStatus = _colEx_(headers, H.status);
  const cLockedBy = _colEx_(headers, (H.lockedBy || 'Locked By'));
  const cLockedUntil = _colEx_(headers, (H.lockedUntil || 'Locked Until'));

  let state = cStatus ? String(main.getRange(row, cStatus).getDisplayValue() || '').toUpperCase() : '';

  // Only revert IN_REVIEW → CAPTURED. Leave FINALIZED / DELETED as-is.
  if (state === STATUS.IN_REVIEW) {
    _setStatusBoth_(main, headers, row, STATUS.CAPTURED);
    state = STATUS.CAPTURED;
  }

  // If you keep lock columns on the main sheet, clear them.
  if (cLockedBy > 0) main.getRange(row, cLockedBy).setValue('');
  if (cLockedUntil > 0) main.getRange(row, cLockedUntil).setValue('');

  // --- Locks sheet: remove this row's lock (but do NOT early-return if empty)
  const lsh = getLocksSheet_(mode);
  const last = lsh.getLastRow();
  if (last >= 2) {
    const vals = lsh.getRange(2, 1, last - 1, 5).getValues();
    const keep = [];
    for (let i = 0; i < vals.length; i++) {
      const r = Number(vals[i][0] || 0);
      if (r !== row) keep.push(vals[i]);
    }
    lsh.getRange(2, 1, last - 1, 5).clearContent();
    if (keep.length) lsh.getRange(2, 1, keep.length, 5).setValues(keep);
  }

  try { _bumpSnapshotVersion_(); } catch (_) { }

  return { ok: true, status: state };
}

/** ===== Label types & small utils ===== **/
function getLabelTypesSheet_() {
  const ss = SpreadsheetApp.openById(OUTPUT_SHEET_ID);
  const sh = ss.getSheetByName(LABEL_TYPES_TAB) || ss.insertSheet(LABEL_TYPES_TAB);
  if (sh.getLastRow() === 0) sh.appendRow(['Label Type', 'Created At', 'Created By', 'Source']);
  return sh;
}
function normType_(s) { return String(s || '').trim(); }
function keyType_(s) { return normType_(s).toUpperCase(); }
function listLabelTypes() {
  const sh = getLabelTypesSheet_();
  const vals = sh.getDataRange().getValues();
  const seen = {}, out = [];
  for (let i = 1; i < vals.length; i++) {
    const raw = normType_(vals[i][0]);
    if (!raw) continue;
    const K = keyType_(raw);
    if (!seen[K]) { seen[K] = 1; out.push(K); }
  }
  return out.sort();
}
function ensureLabelType_(type, source) {
  type = normType_(type);
  if (!type) return { ok: false, message: 'Empty type' };
  const sh = getLabelTypesSheet_();
  const vals = sh.getDataRange().getValues();
  const K = keyType_(type);
  let exists = false;
  for (let i = 1; i < vals.length; i++) { if (keyType_(vals[i][0]) === K) { exists = true; break; } }
  if (!exists) {
    sh.appendRow([K, new Date(), (Session.getActiveUser().getEmail() || ''), String(source || 'manual')]);
  }
  return { ok: true, created: !exists, type: K };
}
function upsertLabelType(type, source) { return ensureLabelType_(type, source || 'ui'); }

/** ===== Refinement log (unchanged shape) ===== **/
function normalizeAlg_(r) {
  r = r || {};
  return {
    engine: r.forceEngine || '',
    carrierGuess: r.carrierGuess || '',
    tracking: r.tracking || '',
    trackingCandidates: Array.isArray(r.trackingCandidates) ? r.trackingCandidates : [],
    matchName: r.matchName || '',
    consigneePhone: r.consigneePhone || '',
    lengthIn: r.lengthIn || '',
    widthIn: r.widthIn || '',
    heightIn: r.heightIn || '',
    weight: r.weight || '',
    cleanedLines: Array.isArray(r.cleanedLines) ? r.cleanedLines : []
  };
}
function toUserObj_(p) {
  p = p || {};
  return {
    carrier: p.carrier || '',
    tracking: p.tracking || '',
    name: p.consignee || '',
    phone: p.consigneePhone || p.customerPhone1 || '',
    len: p.lengthIn || '',
    wid: p.widthIn || '',
    hgt: p.heightIn || '',
    weight: p.weight || '',
    ref: p.ref || '',
    pkg: p.parcelCount || '',
    date: p.date || '',
    shipperName: p.shipperName || '',
    shipperPhone: p.shipperPhone || '',
    shipperAddress: p.shipperAddress || ''
  };
}
function getRefineSheet_() {
  const ss = SpreadsheetApp.openById(OUTPUT_SHEET_ID);
  const sh = ss.getSheetByName(REFINE_TAB) || ss.insertSheet(REFINE_TAB);
  if (sh.getLastRow() === 0) {
    sh.appendRow([
      'timestamp', 'rowSaved', 'fromQueue', 'labelUrl',
      'rawLinesJSON', 'algo_cleanedLinesJSON',
      'algo_engine', 'algo_carrierGuess', 'algo_tracking', 'algo_candidatesJSON',
      'algo_matchName', 'algo_consigneePhone', 'algo_len', 'algo_wid', 'algo_hgt', 'algo_weight',
      'user_carrier', 'user_tracking', 'user_name', 'user_phone', 'user_len', 'user_wid', 'user_hgt', 'user_weight', 'user_ref', 'user_pkg', 'user_date', 'user_labelType',
      'saved_carrier', 'saved_tracking', 'saved_name', 'saved_phone', 'saved_len', 'saved_wid', 'saved_hgt', 'saved_weight', 'saved_ref', 'saved_pkg', 'saved_date', 'saved_shipperName', 'saved_shipperPhone', 'saved_shipperAddress', 'saved_labelType',
      'changed_tracking', 'changed_name', 'changed_dims', 'notes'
    ]);
  }
  return sh;
}
function logTrainingExample_(c) {
   
  try {
    const sh = getRefineSheet_();
    const alg = c.alg || {};
    const user = c.user || {};
    const saved = c.saved || user;
    const changed_tracking = String(alg.tracking || '') !== String(saved.tracking || '');
    const changed_name = String(alg.matchName || '') !== String(saved.name || '');
    const changed_dims = (String(alg.lengthIn || '') !== String(saved.len || '')) ||
      (String(alg.widthIn || '') !== String(saved.wid || '')) ||
      (String(alg.heightIn || '') !== String(saved.hgt || ''));
    const row = [
      new Date(), c.rowSaved || '', c.fromQueue ? 1 : 0, c.labelUrl || '',
      JSON.stringify(c.rawLines || []), JSON.stringify(alg.cleanedLines || []),
      alg.engine || '', alg.carrierGuess || '', alg.tracking || '', JSON.stringify(alg.trackingCandidates || []),
      alg.matchName || '', alg.consigneePhone || '', alg.lengthIn || '', alg.widthIn || '', alg.heightIn || '', alg.weight || '',
      user.carrier || '', user.tracking || '', user.name || '', user.phone || '', user.len || '', user.wid || '', user.hgt || '', user.weight || '', user.ref || '', user.pkg || '', user.date || '', user.labelType || '',
      saved.carrier || '', saved.tracking || '', saved.name || '', saved.phone || '', saved.len || '', saved.wid || '', saved.hgt || '', saved.weight || '', saved.ref || '', saved.pkg || '', saved.date || '', saved.shipperName || '', saved.shipperPhone || '', saved.shipperAddress || '', saved.labelType || '',
      changed_tracking ? 1 : 0, changed_name ? 1 : 0, changed_dims ? 1 : 0,
      c.notes || ''
    ];
    const headers = _headers_(sh);
    while (row.length < headers.length) row.push('');
    if (row.length > headers.length) row.length = headers.length;
    sh.appendRow(row);
    return { ok: true };
  } catch (e) {
    return { ok: false, message: String(e && e.message || e) };
  }
}

/** ===== Customer DB ===== **/
const CUSTOMER_SHEET_ID = '1tyF3TzuFdr_qaJCKQ78LhTzSAVZm8GiPAhLzX6N5ywE';
const CUSTOMER_TAB_NAME = 'customerDB';

function getCustomerSheet_() {
  const ss = SpreadsheetApp.openById(CUSTOMER_SHEET_ID);
  const sh = ss.getSheetByName(CUSTOMER_TAB_NAME) || ss.insertSheet(CUSTOMER_TAB_NAME);
  if (sh.getLastRow() === 0) sh.appendRow(['Name', 'Email', 'Phone', 'Forwarder', 'Created At', 'Updated At', 'Source']);
  return sh;
}
function loadCustomers_() {
  try {
    const sh = getCustomerSheet_();
    const vals = sh.getDataRange().getValues();
    const out = [];
    for (let i = 1; i < vals.length; i++) { const name = String(vals[i][0] || '').trim(); if (name) out.push(name); }
    return out;
  } catch (_) { return []; }
}
function Util_norm_(s) { return String(s || '').trim().toUpperCase().replace(/\s+/g, ' '); }
function matchCustomer_(parsedLines, predictions, customers) {
  const names = new Set([].concat(predictions || []));
  (parsedLines || []).forEach(s => {
    const t = String(s || '').trim();
    if (/\d/.test(t)) return;
    if (t.length >= 3 && /[AEIOU]/i.test(t)) names.add(t);
  });
  const cand = Array.from(names);
  const custSet = new Set((customers || []).map(Util_norm_));
  for (let i = 0; i < cand.length; i++) { if (custSet.has(Util_norm_(cand[i]))) return { matchName: cand[i] }; }
  return { matchName: '' };
}
function lookupCustomerByName_(name) {
  const t = String(name || '').trim();
  if (!t) return { found: false, email: '', phone: '', forwarder: '' };
  try {
    const sh = getCustomerSheet_();
    const vals = sh.getDataRange().getValues();
    const hdr = vals[0].map(String);
    const idx = (h) => hdr.map(s => s.trim().toUpperCase()).indexOf(String(h).trim().toUpperCase()) + 1;
    const cName = idx('Name') || 1;
    const cEmail = idx('Email') || 2;
    const cPhone = idx('Phone') || 3;
    const cFwd = idx('Forwarder') || 4;
    for (let i = 1; i < vals.length; i++) {
      if (Util_norm_(vals[i][cName - 1]) === Util_norm_(t)) {
        return {
          found: true,
          email: String(vals[i][cEmail - 1] || ''),
          phone: String(vals[i][cPhone - 1] || ''),
          forwarder: String(vals[i][cFwd - 1] || '')
        };
      }
    }
  } catch (_) { }
  return { found: false, email: '', phone: '', forwarder: '' };
}
function fetchCustomerInfo(name) { return lookupCustomerByName_(name); }
function upsertCustomer_(name, email, phone, forwarder, source) {
  const sh = getCustomerSheet_();
  const vals = sh.getDataRange().getValues();
  const hdr = vals[0].map(String);
  const idx = (h) => hdr.map(s => s.trim().toUpperCase()).indexOf(String(h).trim().toUpperCase()) + 1;
  const cName = idx('Name') || 1, cEmail = idx('Email') || 2, cPhone = idx('Phone') || 3, cFwd = idx('Forwarder') || 4, cCAt = idx('Created At') || 5, cUAt = idx('Updated At') || 6, cSrc = idx('Source') || 7;

  const N = String(name || '').trim().toUpperCase();
  const E = String(email || '').trim();
  const P = String(phone || '').trim();
  const F = String(forwarder || '').trim().toUpperCase();
  let rowFound = 0;

  for (let i = 1; i < vals.length; i++) {
    if (String(vals[i][cName - 1] || '').trim().toUpperCase() === N) { rowFound = i + 1; break; }
  }
  if (!rowFound) {
    sh.appendRow([N, E, P, F, new Date(), new Date(), String(source || 'ui')]);
  } else {
    if (E) sh.getRange(rowFound, cEmail).setValue(E);
    if (P) sh.getRange(rowFound, cPhone).setValue(P);
    if (F) sh.getRange(rowFound, cFwd).setValue(F);
    sh.getRange(rowFound, cUAt).setValue(new Date());
    if (cSrc) sh.getRange(rowFound, cSrc).setValue(String(source || 'ui'));
  }
  return { ok: true };
}
function upsertCustomerUppercase(obj) {
  obj = obj || {};
  return upsertCustomer_(String(obj.name || '').toUpperCase(), obj.email || '', obj.phone || '', String(obj.forwarder || '').toUpperCase(), 'ui');
}

/** ===== Small public helpers ===== **/
function whoAmI() {
  try {
    const em = Session.getActiveUser().getEmail();
    return { id: em || ('R-' + Utilities.getUuid().slice(0, 6).toUpperCase()) };
  } catch (_) {
    return { id: 'R-' + Utilities.getUuid().slice(0, 6).toUpperCase() };
  }
}
/********************  Notify helpers  ********************/
function _digitsOnly_(s){ return String(s||'').replace(/\D+/g,''); }
function toE164US_(s) {
  const raw = String(s||'').trim();
  if (/^\+1\d{10}$/.test(raw)) return raw;
  const d = _digitsOnly_(raw);
  if (d.length === 11 && d.startsWith('1')) return '+1' + d.slice(1);
  if (d.length === 10) return '+1' + d;
  return '';
}

function trackingLink_(carrier, tracking) {
  const t = String(tracking || '').trim();
  const c = String(carrier || '').toUpperCase();
  if (!t) return '';
  if (c.includes('UPS'))   return 'https://www.ups.com/track?loc=en_US&tracknum=' + encodeURIComponent(t);
  if (c.includes('FEDEX')) return 'https://www.fedex.com/fedextrack/?trknbr=' + encodeURIComponent(t);
  if (c.includes('USPS'))  return 'https://tools.usps.com/go/TrackConfirmAction?tLabels=' + encodeURIComponent(t);
  if (c.includes('AMAZON') || /^TBA/i.test(t)) return 'https://www.amazon.com/progress-tracker/package/ref=ppx_yo_dt_b_track_package?_encoding=UTF8&itemId=&orderId=&shipmentId=&vt=YOUR_TBA';
  return '';
}

function formatDims_(p) {
  const L = String(p.lengthIn||'').trim(), W = String(p.widthIn||'').trim(), H = String(p.heightIn||'').trim();
  if (L && W && H) return L + ' × ' + W + ' × ' + H + ' in';
  const parts = [];
  if (L) parts.push('L ' + L + ' in');
  if (W) parts.push('W ' + W + ' in');
  if (H) parts.push('H ' + H + ' in');
  return parts.join(' · ');
}

/********  Messaging Center (WhatsApp)  ********/
function msgCenterSend_(payload) {
  const props = PropertiesService.getScriptProperties();
  const url = props.getProperty('MSG_CENTER_SEND_URL');
  if (!url) throw new Error('MSG_CENTER_SEND_URL not set in Script Properties.');
  const headers = {};
  const apiKey = props.getProperty('MSG_CENTER_API_KEY');
  if (apiKey) headers['X-API-Key'] = apiKey;

  const res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers,
    payload: JSON.stringify(payload),
    followRedirects: true,
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  if (code < 200 || code >= 300) {
    throw new Error('Messaging Center HTTP ' + code + ': ' + res.getContentText());
  }
  try { return JSON.parse(res.getContentText() || '{}'); } catch (_) { return { ok: true }; }
}
/***************  Zoho Mail (OAuth)  ***************/
function zohoFetchJson_(url, options) {
  const res  = UrlFetchApp.fetch(url, Object.assign({ muteHttpExceptions: true, followRedirects: false }, options || {}));
  const txt  = res.getContentText() || '';
  const code = res.getResponseCode();
  if (/^\s*</.test(txt)) throw new Error('Zoho returned HTML (code ' + code + '): ' + txt.slice(0,200));
  let json; try { json = JSON.parse(txt); } catch (e) { throw new Error('Invalid JSON (code ' + code + '): ' + txt.slice(0,200)); }
  if (code >= 300) throw new Error('Zoho error ' + code + ': ' + txt);
  return json;
}
function zohoProps_() {
  const p = PropertiesService.getScriptProperties();
  return {
    region: p.getProperty('ZOHO_REGION') || 'com',
    clientId: p.getProperty('ZOHO_CLIENT_ID'),
    clientSecret: p.getProperty('ZOHO_CLIENT_SECRET'),
    refresh: p.getProperty('ZOHO_REFRESH_TOKEN'),
    accountId: p.getProperty('ZOHO_ACCOUNT_ID')
  };
}
function zohoAccessToken_() {
  const { region, clientId, clientSecret, refresh } = zohoProps_();
  if (!clientId || !clientSecret || !refresh) throw new Error('Zoho OAuth not configured in Script Properties.');
  const url = 'https://accounts.zoho.' + region + '/oauth/v2/token';
  const payload = { grant_type:'refresh_token', client_id:clientId, client_secret:clientSecret, refresh_token:refresh };
  const out = zohoFetchJson_(url, { method:'post', payload });
  if (!out.access_token) throw new Error('No access_token in token response.');
  return out.access_token;
}
function zohoAccountId_() {
  const props = PropertiesService.getScriptProperties();
  let acc = props.getProperty('ZOHO_ACCOUNT_ID');
  if (acc && /^\d+$/.test(acc)) return acc;
  const { region } = zohoProps_();
  const token = zohoAccessToken_();
  const data = zohoFetchJson_('https://mail.zoho.' + region + '/api/accounts', { headers: { Authorization: 'Zoho-oauthtoken ' + token } });
  if (!data.data || !data.data.length) throw new Error('No Zoho accounts found.');
  acc = String(data.data[0].accountId);
  props.setProperty('ZOHO_ACCOUNT_ID', acc);
  return acc;
}
function zohoSend_(opt) {
  const { region } = zohoProps_();
  const token = zohoAccessToken_();
  const accountId = zohoAccountId_();
  const url = 'https://mail.zoho.' + region + '/api/accounts/' + accountId + '/messages';
  const body = {
    fromAddress: opt.from || 'tracking@shipwithcaricom.com',
    toAddress: opt.to,
    subject: opt.subject || '',
    content: opt.html || '',
    mailFormat: 'html'
  };
  return zohoFetchJson_(url, {
    method:'post',
    contentType:'application/json',
    payload: JSON.stringify(body),
    headers: { Authorization: 'Zoho-oauthtoken ' + token }
  });
}
function notifyEmailAfterSave(f) {
  f = f || {};
  const to = String(f.email || f.customerEmail || '').trim();
  if (!to) return '❗ Missing recipient email.';

  const carrier  = f.carrier || '';
  const tracking = f.tracking || '';
  const tUrl     = trackingLink_(carrier, tracking);
  const subject  = '📦 Package Notification — ' + (tracking || '');

  const urls = [];
  const add = u => { if (u && /^https?:\/\//i.test(String(u))) urls.push(String(u)); };
  add(f.labelUrl || f.publicImageUrl);
  (Array.isArray(f.pkgUrls) ? f.pkgUrls : (Array.isArray(f.packageUrls) ? f.packageUrls : [])).forEach(add);

  const dims = formatDims_(f);
  const esc = s => String(s||'').replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  const row = (label, value, isHtml) => value ? `<tr><th>${label}</th><td>${isHtml ? value : esc(value)}</td></tr>` : '';

  const html =
    `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif;line-height:1.4;color:#222">
      <h2 style="margin:0 0 8px">Package Processed</h2>
      ${ (f.customer || f.consignee) ? `<p style="margin:0 0 12px">Hello ${esc(f.customer||f.consignee)},</p>` : '' }
      <p style="margin:0 0 16px">Here are the details we have on file:</p>

      <table style="border-collapse:collapse;width:100%;max-width:720px;border:1px solid #eee">
        <tbody>
          ${row('Tracking', tracking + (tUrl ? ` — <a href="${tUrl}" target="_blank" rel="noopener">Track</a>` : ''), true)}
          ${row('Carrier', carrier)}
          ${row('Label Type', f.labelType)}
          ${row('Date', f.date)}
          ${row('REF', f.ref)}
          ${row('Parcel', f.parcelCount)}
          ${row('Dimensions', dims)}
          ${row('Weight', f.weight)}
          ${row('Shipper', [f.shipperName, f.shipperPhone, f.shipperAddress].filter(Boolean).join(' · '))}
          ${row('Consignee', [f.customer||f.consignee, f.consigneePhone, (f.forwarder?('Fwd: '+f.forwarder):'')].filter(Boolean).join(' · '))}
          ${row('Email on file', f.email || f.customerEmail)}
          ${row('Phone on file', f.customerPhone1 || f.phone || f.consigneePhone)}
          ${row('Notes', f.additionalInfo)}
        </tbody>
      </table>

      ${urls.length ? '<h3 style="margin:18px 0 8px">Photos</h3>' : ''}
      ${urls.length ? (
        '<div style="display:flex;flex-wrap:wrap;gap:8px">' +
          urls.map((u,i)=>`<a href="${u}" target="_blank" rel="noopener" style="text-decoration:none;border:1px solid #eee;border-radius:8px;overflow:hidden;display:inline-block">
                               <img src="${u}" alt="Photo ${i+1}" style="display:block;max-width:220px;height:auto">
                             </a>`).join('') +
        '</div>'
      ) : ''}

      <p style="margin:16px 0 0">— Caricom Freight</p>
    </div>`;

  zohoSend({ to, subject, html });
  return '✅ Email sent to ' + to;
}

// tiny wrapper so older client calls `google.script.run.notifyEmailAfterSave(...)` still work
function zohoSend(opt){ return zohoSend_(opt); }
function notifyWhatsAppAfterSave(formOrSaveResult) {
  try {
    const f = formOrSaveResult || {};

    // Recipient
    const displayName = String(f.consignee || f.customer || f.name || '').trim();
    const phoneRaw    = f.customerPhone1 || f.consigneePhone || f.phone || '';
    const phone       = toE164US_(phoneRaw) || phoneRaw;

    // Core fields
    const tracking = f.tracking || '';
    const carrier  = f.carrier || '';
    const shipper  = f.shipperName || '';
    const label    = f.labelType || '';
    const date     = f.date || '';
    const ref      = f.ref || f.REF || '';
    const parcel   = f.parcelCount || f.pkg || '';
    const fwd      = f.forwarder || '';
    const dims     = formatDims_(f);

    // Images: label first, then packages
    const urls = [];
    const add = u => { if (u && /^https?:\/\//i.test(String(u))) urls.push(String(u)); };
    add(f.labelUrl || f.publicImageUrl);
    (Array.isArray(f.pkgUrls) ? f.pkgUrls : (Array.isArray(f.packageUrls) ? f.packageUrls : [])).forEach(add);

    // Body
    const lines = [];
    lines.push('FROM: CARICOM FREIGHT' + (displayName ? ('\n\n' + displayName + ',') : ''));
    lines.push('📦 Package Update');
    if (tracking) lines.push('Tracking: ' + tracking);
    if (carrier)  lines.push('Carrier: '  + carrier);
    if (shipper)  lines.push('Shipper: '  + shipper);
    if (label)    lines.push('Label: '    + label);
    if (ref)      lines.push('REF: '      + ref);
    if (dims)     lines.push('Dimensions: ' + dims);
    if (parcel)   lines.push('Parcel Count: ' + parcel);
    if (fwd)      lines.push('Forwarder: ' + fwd);
    if (date)     lines.push('Date: ' + date);
    if (urls.length) {
      lines.push('', 'Photos:');
      urls.forEach(u => lines.push('• ' + u));
    }

    const subject = 'Package — ' + tracking;
    const message = lines.join('\n');

    return msgCenterSend_({
      channel: 'whatsapp',
      name: displayName || '',
      phone: phone,
      subject: subject,
      message: message,
      preUploadedUrls: urls
    });
  } catch (e) {
    return { ok:false, message:String(e) };
  }
}
function diagQueue() {
  const snap = getHotSnapshot({ mode: 'REVIEW' }); // or PRACTICE
  Logger.log('Captured count: %s', snap.captured.length);
  if (snap.captured.length) Logger.log(JSON.stringify(snap.captured[0], null, 2));
  return snap;
}