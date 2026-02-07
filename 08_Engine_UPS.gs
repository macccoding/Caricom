/** 08_Engine_UPS.gs */

 /**  ======================================================================== *
 *                           UPS ENGINE 
 * ======================================================================== */

var Engines = Engines || {};


Engines.UPS = (function () {
  // ===== UPS ENGINE: detect + pickTracking (REPLACE THESE TWO) =====
function detect(raw) {
  const joined = (raw || []).join(' ');
  if (/\bUPS\b/i.test(joined)) return true;                             // UPS text
  if (/\b1[Z2][0-9A-Z\-\s]{12,}\b/i.test(joined)) return true;          // 1Z… or 12… (OCR Z→2)
  if (/\bSUREPOST\b/i.test(joined)) return true;
  if (/\bMAIL\s+INNOVATIONS\b/i.test(joined)) return true;
  if (/\bTRACK(?:ING)?\b/i.test(joined) && /\b1[Z2]\b/i.test(joined)) return true;
  return false;
}

function pickTracking(raw) {
  const lines = (raw || []).map(s => String(s || ''));

  const compact    = s => String(s || '').replace(/[\s-]/g, '').toUpperCase();
  const norm1ZHead = s => s.replace(/^[I1][Z2]/, '1Z');           // IZ/I2/1Z/12 → 1Z
  const isUPS1Z    = s => /^1Z[0-9A-Z]{16}$/.test(s);
  const isUSPS_eVS = s => /^(?:92|93|94|95)\d{20}$/.test(s);

  const seen = new Map(); // code -> { prio, idx }
  function addCandidate(str, prio, idx) {
    if (!str) return;
    const c = compact(str);
    let m, re = /([I1][Z2][0-9A-Z]{16})/g;                         // pull every head variant
    while ((m = re.exec(c))) {
      let code = norm1ZHead(m[1]);
      if (!isUPS1Z(code)) continue;
      if (isUSPS_eVS(code)) continue;
      const cur = seen.get(code);
      if (!cur || prio < cur.prio) seen.set(code, { prio, idx });
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const s = lines[i];

    // A) “UPS … Tracking …” / “Tracking ID …”
    let m = s.match(/(?:\bUPS\b.*?|\b)TRACK(?:ING)?\s*(?:NUMBER|NO\.?|[I1]D|#)?\s*[:#]?\s*([I1][Z2][0-9A-Z\-\s]{12,})/i);
    if (m) addCandidate(m[1], 1, i);

    // B) Any “Tracking …” line that also contains IZ/I2/1Z/12
    if (/\bTRACK(?:ING)?\b/i.test(s) && /[I1][Z2]/i.test(s)) addCandidate(s, 2, i);

    // C) Lines mentioning UPS (any head variant on same line)
    if (/\bUPS\b/i.test(s)) addCandidate(s, 3, i);

    // D) Any line containing a head variant (fallback within context)
    if (/[I1][Z2]/i.test(s)) addCandidate(s, 4, i);
  }

  // E) Global fallback
  if (!seen.size) for (let j = 0; j < lines.length; j++) addCandidate(lines[j], 5, j);

  const candidates = Array.from(seen.keys());
  candidates.sort((a, b) => {
    const A = seen.get(a), B = seen.get(b);
    if (A.prio !== B.prio) return A.prio - B.prio;
    return A.idx - B.idx;
  });

  return { tracking: candidates[0] || '', candidates };
}

  function postFilter(linesClean, selectedTracking, rawLines) {
  const chosen = String(selectedTracking || '');
  const out = [];
  const parcelSeen = [];
  const refVal = refValueFromRaw_(rawLines || []);

  for (let s of (linesClean || [])) {
    s = String(s || '').trim();
    if (!s) continue;

    // Normalize "TO…" glued
    const toName = stripToPrefix_(s);
    if (toName) { out.push(toName); continue; }

    // Preserve a clean "SHIP TO:" header
    if (/^\s*SHIP\s*TO\s*:?\s*$/i.test(s) || /^\s*SHIP\s*TO\s*:\s*\S+/i.test(s)) { out.push('SHIP TO:'); continue; }

    // UPS service bits
    if (/^UPS\b/i.test(s)) { out.push(s); continue; }
    if (/\bGROUND\b/i.test(s) || /\bSUREPOST\b/i.test(s) || /\bMAIL\s+INNOVATIONS\b/i.test(s)) { out.push(s); continue; }

    // Tracking lines/collapse
    if (/^TRACK(?:ING)?/i.test(s)) { out.push(s); continue; }
    if (chosen && s.replace(/\s+/g,'').toUpperCase().includes(chosen)) { out.push(chosen); continue; }

    // REF header → inject value
    if (/^REF$/i.test(s)) { out.push('REF'); if (refVal) out.push(refVal); continue; }
    if (/^CUST\s*REF[:#]?\b/i.test(s)) { out.push(s); continue; }

    // Weight / Date
    if (/(LB|LBS|KG)\b/i.test(s)) { out.push(s); continue; }
    if (/\b\d{2}\/\d{2}(?:\/\d{2,4})?\b/.test(s) ||
        /\b\d{1,2}(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{2}\b/i.test(s)) { out.push(s); continue; }

    // Parcel count (defer choosing)
    if (/^\d+\s+OF\s+\d+$/i.test(s)) { parcelSeen.push(s.toUpperCase()); continue; }

    out.push(s);
  }

  // Choose best parcel count
  if (parcelSeen.length) {
    // prefer a non "1 OF 1"; else last seen
    const non101 = parcelSeen.filter(p => !/^1\s+OF\s+1$/i.test(p));
    out.push(non101[non101.length - 1] || parcelSeen[parcelSeen.length - 1]);
  }

  return mergeParcelTriplets_(out).filter(Boolean);
}

  function bestConsignee(raw) {
  const L = (raw || []).map(s => String(s || '').trim());
  const looksHuman = (s) => {
    const t = s.replace(/\s*-\s*Consignee\b/i,'').trim();
    if (!t) return false;
    if (/\d/.test(t)) return false;
    if (/^(UPS|FEDEX|USPS)\b/i.test(t)) return false;
    if (/^(GROUND|SUREPOST|MAIL\s+INNOVATIONS)\b/i.test(t)) return false;
    return t.split(/\s+/).length >= 2 && /[AEIOU]/i.test(t);
  };

  // A) Same-line: "SHIP TO: Name …"
  for (let i = 0; i < L.length; i++){
    const m = L[i].match(/^\s*SHIP\s*TO\s*:\s*(.+?)\s*$/i);
    if (m && looksHuman(m[1])) return m[1].replace(/\s*-\s*Consignee\b/i,'').trim();
  }

  // B) Next lines after "SHIP TO:"
  for (let i = 0; i < L.length; i++){
    if (/^\s*SHIP\s*TO\s*:?\s*$/i.test(L[i])) {
      for (let k = i+1; k <= i+3 && k < L.length; k++){
        if (looksHuman(L[k])) return L[k];
      }
    }
  }

  // C) Lines just ABOVE the address block (common on these labels)
  for (let i = 0; i < L.length; i++){
    if (/^\s*SHIP\s*TO\b/i.test(L[i]) || /\b14735\b/.test(L[i]) || /\bOPA[\-\s]?LOCKA\b/i.test(L[i])) {
      for (let k = i-1; k >= Math.max(0, i-3); k--){
        if (looksHuman(L[k])) return L[k];
      }
    }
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

  const BAD = [
    /\bUPS\b/i, /\bGROUND\b/i, /\bSUREPOST\b/i, /\bMAIL\s+INNOVATIONS\b/i,
    /^CARICOM\b/i, /^BILL\s+SENDER\b/i
  ];
  return Array.from(set).filter(x => !BAD.some(rx => rx.test(x))).slice(0, 6);
}

  // inside UpsEngine
function process(rawLines) {
  const tinfo  = pickTracking(rawLines);
  let parsed   = normalizeTrackingInLines_(cleanRawLines_(rawLines));
  parsed       = postFilter(parsed, tinfo.tracking, rawLines);
  const ship   = upsParseShipper_(rawLines);
  const con    = upsParseConsignee_(rawLines);     // <-- NEW

  return {
    cleanedLines: parsed,
    tracking: tinfo.tracking,
    carrierGuess: 'UPS',
    trackingCandidates: tinfo.candidates || [],
    nameSuggestions: nameSuggestions(rawLines),
    bestConsignee: con.name || bestConsignee(rawLines), // <-- prefer SHIP TO value
    shipperName: ship.name || '',
    shipperAddress: ship.address || '',
    shipperPhone: ship.phone || '',
    consigneePhone: con.phone || ''                    // <-- NEW
  };
}
function upsParseShipper_(raw){
  const L = (raw||[]).map(s=>String(s||'').trim());
  let toIdx = L.findIndex(s => /^\s*SHIP\s*TO\b/i.test(s));
  if (toIdx < 0) toIdx = L.findIndex(s => /^\s*TO\b/i.test(s));
  if (toIdx < 0) toIdx = L.length;

  // Inspect a window above “SHIP TO”
  const win = L.slice(Math.max(0, toIdx - 14), toIdx);

  // Company cues (expanded to catch “FULFILLMENT / SERVICES / LOGISTICS …”)
  const COMPANY_RX = /\b(CO(?:\.|MPANY)?|CO\.?\s+OF|INC\.?|LLC|L\.L\.C\.|LTD\.?|CORP\.?|CORPORATION|TRADING|SERVICE|SERVICES|FULFILLMENT|LOGISTICS|DISTRIBUTION|DEPT|DEPARTMENT)\b/i;
  const CITY_ST_ZIP_RX = /[A-Z][A-Z]+(?:\s+[A-Z][A-Z]+)*\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/;
  const STREET_RX = /\b(\d{3,5}\s+.*\b(?:ST|STREET|AVE|AVENUE|RD|ROAD|DR|DRIVE|LN|LANE|CT|COURT|HWY|HIGHWAY|BLVD|PKWY|PARKWAY))\b/i;

  const looksPerson = s => /^[A-Z][A-Za-z'\-]+(?:\s+[A-Z][A-Za-z'\-]+){1,2}$/.test(s) && !COMPANY_RX.test(s);
  const allCaps     = s => /^[A-Z0-9 .,&'/-]+$/.test(s) && /[A-Z]/.test(s);

  // Score name candidates
  let bestName = '', bestScore = -1;
  for (const line of win){
    if (!line) continue;
    let score = 0;
    if (COMPANY_RX.test(line)) score += 6;            // strong company token
    if (/AMAZON/i.test(line))  score += 3;            // brand
    if (allCaps(line) && line.length >= 8) score += 2;
    if (/[,&/]/.test(line))    score += 1;
    if (looksPerson(line))     score -= 4;            // avoid people
    if (CITY_ST_ZIP_RX.test(line)) score -= 4;        // city/state/zip ≠ name
    if (/^\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}\b/.test(line)) score -= 6; // phone ≠ name
    if (/^\d/.test(line)) score -= 3;                 // addressy
    if (score > bestScore) { bestScore = score; bestName = line; }
  }

  // Build address from street + city/state/zip (ignore noise)
  const addrParts = [];
  for (const line of win){
    if (!line) continue;
    if (/^REF\b/i.test(line)) continue;
    if (/^CARICOM\b/i.test(line)) continue;
    if (/^UPS\b/i.test(line) || /\bGROUND\b/i.test(line)) continue;
    if (/^TRACK/i.test(line)) continue;
    if (/(\d+(?:\.\d+)?)\s*(LB|LBS|KG)\b/i.test(line)) continue; // weight
    if (/^\d+\s+OF\s+\d+$/i.test(line)) continue;                // parcel count
    if (/^\w{3,10}\d{1,6}$/i.test(line) && !/\s/.test(line)) continue; // short code junk
    if (STREET_RX.test(line) || CITY_ST_ZIP_RX.test(line)) addrParts.push(line);
  }

  // Phone (optional)
  let phone = '';
  for (const line of win){
    const m = line.match(/\(?\d{3}\)?[ .-]?\d{3}[ .-]?\d{4}\b/);
    if (m) { phone = m[0]; break; }
  }

  return {
    name: bestName || '',
    address: addrParts.slice(0, 3).join(', '),
    phone
  };
}
function upsParseConsignee_(raw){
  const L = (raw || []).map(s => String(s || '').trim());
  let idx = L.findIndex(s => /^\s*SHIP\s*TO\s*:?\s*/i.test(s));
  if (idx < 0) idx = L.findIndex(s => /^\s*TO\b/i.test(s));
  if (idx < 0) return { name:'', phone:'', address:'' };

  const looksName = (s) => s && !/\d/.test(s) && s.split(/\s+/).length >= 2;

  // Name: same-line after colon, else next few lines
  let name = '';
  let m = L[idx].match(/^\s*SHIP\s*TO\s*:\s*(.+?)\s*$/i);
  if (m && looksName(m[1])) name = m[1].trim();
  if (!name) {
    for (let k = idx+1; k <= idx+3 && k < L.length; k++){
      const t = L[k].trim(); if (looksName(t)) { name = t; break; }
    }
  }

  // Address & phone window
  const win = L.slice(idx, idx + 12);
  const stopRx  = /\b(?:UPS|FEDE?X|USPS|GROUND|TRACK|BILLING|REF)\b/i;

  // Stricter phone: (+1)? (NXX) NXX-XXXX or with . / space / dash separators
  const phoneRx = /\b(?:\+1[\s.-]?)?(?:\(?[2-9]\d{2}\)?[\s.-]?\d{3}[\s.-]?\d{4})\b/;

  let phone = '';
  const addr = [];

  for (let i = 1; i < win.length; i++) {
    const s = win[i];
    if (stopRx.test(s)) break;

    if (!phone) {
      const pm = s.match(phoneRx);
      if (pm) phone = pm[0];
    }

    if (/\d/.test(s) || /[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/.test(s)) addr.push(s);
  }

  return { name, phone, address: addr.join(', ') };
}
  return { detect, process };
})();
 /** ======================================================================== *
 *                         END UPS ENGINE 
 * ======================================================================== */
