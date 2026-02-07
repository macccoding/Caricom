/** 09_Engine_FedEx.gs */

/**  ======================================================================== *
 *                           FEDEX ENGINE (scoped + robust)
 * ======================================================================== */

var Engines = Engines || {};

Engines.FEDEX = (function () {
  // ===== FEDEX ENGINE: detect (REPLACE THIS FUNCTION ONLY) =====
function detect(raw) {
  var joined  = (raw || []).join(' ');
  var compact = joined.replace(/[\s-]/g, '').toUpperCase();

  // 1) Positive FedEx signals → accept immediately
  var hasFedExWord = /\bFEDE?X+\.?\b/i.test(joined);
  var hasSvc       = /\b(?:GROUND|HOME\s+DELIVERY)\b/i.test(joined);
  var hasTrkCue    = /\b(?:TR[ KX]|TAK|MPS|MSTR)\b/i.test(joined) || /\bT\s*[0-9][0-9\s-]{8,}\b/i.test(joined);
  if (hasFedExWord || hasSvc || hasTrkCue) return true;

  // 2) Otherwise, if there's a *real* UPS 1Z present, don't claim FedEx
  var upsm = compact.match(/[I1][Z2][0-9A-Z]{16}/);
  var hasUPS = !!(upsm && /^1Z[0-9A-Z]{16}$/.test('1Z' + upsm[0].slice(2)));
  if (hasUPS) return false;

  // 3) Default: no strong FedEx cues
  return false;
}

  // --- tracking picker (closure, NOT global) ---
// --- tracking picker (drop-in) ---
function pickTracking(raw) {
  const lines = (raw || []).map(function (s) { return String(s || ''); });

  // Helpers
  function digitsOnly(s) { return String(s || '').replace(/[\s-]/g, ''); }
  function isFedExLen(s) { return /^(?:\d{12}|\d{15}|\d{20})$/.test(s); }
  function isUSPS_eVS(s) { return /^(?:92|93|94|95)\d{20}$/.test(s); } // 22-digit eVS

  // Keep best (lowest prio), then prefer longer, then earlier appearance
  var seen = new Map(); // d -> { prio, idx }
  function add(d, prio, idx) {
    d = digitsOnly(d);
    if (!isFedExLen(d)) return;
    if (isUSPS_eVS(d)) return;
    var cur = seen.get(d);
    if (!cur || prio < cur.prio) seen.set(d, { prio: prio, idx: idx });
  }

  // Regex blocks (A–F + context + fallback)
  for (var i = 0; i < lines.length; i++) {
    var s = lines[i];

    // A) "Tracking ID" (accept OCR I/1)
    var m = s.match(/(?:\bFEDE?X+\.?\b.*?|\b)TRACK(?:ING)?\s*[I1]D#?\s*([0-9\s-]{8,})/i);
    if (m) add(m[1], 1, i);

    // B) Generic TRACK / # / No
    m = s.match(/\bTRACK(?:ING)?(?:\s*(?:[I1]D|#|NO\.?))?\s*[:#]?\s*([0-9\s-]{8,})/i);
    if (m) add(m[1], 2, i);

    // C) TRK / TRKA / TRX / TAK  (accept optional ":" / "-" / "#")
    m = s.match(/\bTRK[A-Z]?#?\s*[:\-]?\s*([0-9\s-]{8,})/i);
    if (!m) m = s.match(/\bTRX#?\s*[:\-]?\s*([0-9\s-]{8,})/i);
    if (!m) m = s.match(/\bTAK#?\s*[:\-]?\s*([0-9\s-]{8,})/i);
    if (m) add(m[1], 3, i);

    // D) MPS / MSTR / METR (OCR for MSTR), optional "#", ":" or "-"
    m = s.match(/\b(?:MPS|MSTR|METR)\s*#?\s*[:\-]?\s*([0-9\s-]{8,})/i);
    if (m) add(m[1], 4, i);

    // F) Leading "T" followed by digits (e.g., "T8838 8338 5655")
    m = s.match(/\bT\s*([0-9][0-9\s-]{8,})\b/i);
    if (m) add(m[1], 5, i);

    // E) FedEx-ish context: accept any 12/15/20 length when line has FedEx cues
    if (/\bFEDE?X|\bTRACK|\bTRK|\bTRX|\bTAK|\bMPS|\bMSTR|\bMETR/i.test(s)) {
      var ctxHits = s.match(/\b[0-9][0-9\s-]{10,22}[0-9]\b/g) || [];
      for (var h = 0; h < ctxHits.length; h++) add(ctxHits[h], 6, i);
    }
  }

  // G) Fallback anywhere (still avoid USPS e-VS)
  if (!seen.size) {
    for (var j = 0; j < lines.length; j++) {
      var anyHits = lines[j].match(/\b[0-9][0-9\s-]{10,22}[0-9]\b/g) || [];
      for (var k = 0; k < anyHits.length; k++) add(anyHits[k], 7, j);
    }
  }

  // Rank: priority asc → length desc (20 > 15 > 12) → first seen asc
  var candidates = Array.from(seen.keys());
  candidates.sort(function (a, b) {
    var A = seen.get(a), B = seen.get(b);
    if (A.prio !== B.prio) return A.prio - B.prio;
    if (a.length !== b.length) return b.length - a.length;
    return A.idx - B.idx;
  });

  return { tracking: candidates[0] || '', candidates: candidates };
}

  function postFilter(linesClean, selectedTracking, rawLines) {
    const chosen = String(selectedTracking || '');
    const out = [];
    const refVal = refValueFromRaw_(rawLines || []);

    for (let s of (linesClean || [])) {
      s = String(s || '').trim();
      if (!s) continue;

      const toName = stripToPrefix_(s);
      if (toName) { out.push(toName); continue; }

      if (/^FEDE?X+/i.test(s)) { out.push(s.replace(/\.+$/,'')); continue; }
      if (/\bGROUND\b/i.test(s) || /\bHOME\s+DELIVERY\b/i.test(s)) { out.push(s); continue; }

      if (/^TR[ KX]#?/i.test(s)) { out.push(s); continue; }
      if (/^TRACK(?:ING)?/i.test(s)) { out.push(s); continue; }

      if (chosen && s.replace(/\s+/g,'').includes(chosen)) { out.push(chosen); continue; }

      if (/^USPS\b/i.test(s) || /e-VS/i.test(s) || /^PARCEL\s+SELECT\b/i.test(s)) continue;

      if (/^REF$/i.test(s)) { out.push('REF'); if (refVal) out.push(refVal); continue; }
      if (/^CUST\s*REF[:#]?\b/i.test(s)) { out.push(s); continue; }

      if (/(LB|LBS|KG)\b/i.test(s)) { out.push(s); continue; }
      if (/\b\d{2}\/\d{2}(?:\/\d{2,4})?\b/.test(s) ||
          /\b\d{1,2}(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{2}\b/i.test(s)) { out.push(s); continue; }
      if (/^\d+\s+OF\s+\d+$/i.test(s)) { out.push(s.toUpperCase()); continue; }

      out.push(s);
    }

    return mergeParcelTriplets_(out).filter(Boolean);
  }

  function bestConsignee(raw) {
    const L = (raw || []).map(s => String(s || '').trim());
    const picks = [];
    for (let i=0;i<L.length;i++){
      const t = L[i];
      const m = t.match(/^\s*TO\s+(.+?)\s*$/i);
      if (m && m[1]) {
        const val = m[1].replace(/\s+/g,' ').replace(/[,:;]+$/,'').trim();
        if (val && !/\d/.test(val)) picks.push(val);
      } else if (/^\s*TO\s*$/i.test(t) && L[i+1]) {
        const v = L[i+1].trim();
        if (v && !/\d/.test(v)) picks.push(v);
      }
    }
    if (picks.length) {
      picks.sort((a,b)=>b.length - a.length);
      return picks[0];
    }
    return '';
  }

  function nameSuggestions(raw) {
    const set = new Set();
    const push = s => { const t = String(s||'').trim(); if (t) set.add(t); };
    const best = bestConsignee(raw);
    if (best) push(best);
    (raw||[]).forEach(s => {
      const m = String(s||'').match(/^\s*TO\s+(.+?)\s*$/i);
      if (m && m[1] && !/\d/.test(m[1])) push(m[1].trim());
    });
    nameCandidatesNearAddress_(raw).forEach(push);
    const BAD = [/^USPS\b/i,/^PARCEL\s+SELECT\b/i,/^U\.?S\.?\s+POSTAGE/i,/^CARICOM\b/i,/^BILL\s+SENDER\b/i,/^FEDE?X/i,/^GROUND\b/i,/^HOME\s+DELIVERY\b/i,/^FXG\s+RELABEL\b/i];
    return Array.from(set).filter(x => !BAD.some(rx => rx.test(x))).slice(0, 6);
  }

/** Parse FedEx FROM: block (name/address/phone) */
function fedexParseShipper_(raw){
  var L = (raw||[]).map(function(s){ return String(s||'').trim(); });
  var idx = L.findIndex(function(s){ return /^FROM\b/i.test(s); });
  if (idx < 0) return { name:'', address:'', phone:'' };

  var window = L.slice(idx+1, idx+8);
  var name = '';
  var addressParts = [];
  var phone = '';

  var phoneRx = /(?:\+?1?[\s\-\.]?)?(?:\(?\d{3}\)?[\s\-\.]?\d{3}[\s\-\.]?\d{4}|\d{10,11})/;
  var csZrx   = /(^.*?)[,\s]+([A-Z]{2})\s*(\d{5}(?:-\d{4})?)\b/;

  for (var i=0;i<window.length;i++){
    var line = window[i];
    if (!name && line && !/\d/.test(line) && !/@/.test(line)) { name = line; continue; }
    if (!phone && phoneRx.test(line)) phone = (line.match(phoneRx)||[''])[0];
    if (csZrx.test(line)) { addressParts.push(line); continue; }
    if (/\d/.test(line) && !/@/.test(line)) addressParts.push(line);
  }

  var address = addressParts.slice(0,3).join(', ');
  return { name:name, address:address, phone:phone };
}
// Fedex Process
  function process(rawLines) {
    const tinfo = pickTracking(rawLines);
    let parsed  = normalizeTrackingInLines_(cleanRawLines_(rawLines));
    parsed      = postFilter(parsed, tinfo.tracking, rawLines);
    const ship  = fedexParseShipper_(rawLines);  // << add this
    return {
      cleanedLines: parsed,
      tracking: tinfo.tracking,
      carrierGuess: 'FEDEX',
      trackingCandidates: tinfo.candidates || [],
      nameSuggestions: nameSuggestions(rawLines),
      shipperName: ship.name || '',
      shipperAddress: ship.address || '',
      shipperPhone: ship.phone || '',
      bestConsignee: bestConsignee(rawLines)
    };
  }

  return { detect, process };
})();
/**  ======================================================================== *
 *                        END FEDEX ENGINE (scoped + robust)
 * ======================================================================== */
