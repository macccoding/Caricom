/**  04_Scan_Helpers.gs */

// Shared helpers used by all engines (UPS, FedEx, USPS, Amazon, Walmart)

/** Normalize for set membership (trim, uppercase, condense spaces) */
function _norm(s){ return String(s||'').trim().toUpperCase().replace(/\s+/g,' '); }

/** Remove the known destination address tokens from a line to reduce noise */
function stripAddressTokensFromLine_(line){
  var s = String(line||'');

  // ZIP or ZIP+4 (allow partial, e.g., 33054-31)
  s = s.replace(/\b\d{5}(?:-\d{1,4})?\b/g, ' ');

  // house number + artifacts
  s = s.replace(/\b14735\b/gi, ' ');
  s = s.replace(/\b25(?:TH)?\b/gi, ' ');
  s = s.replace(/\bN\.?W\.?\b/gi, ' ');
  s = s.replace(/\bCT\b/gi, ' ').replace(/\bCOURT\b/gi, ' ');

  // city/state/country variants
  s = s.replace(/\bOPA[\-\s]?LOCKA\b/gi, ' ').replace(/\bOPALOCKA\b/gi, ' ');
  s = s.replace(/\bFLORIDA\b/gi, ' ').replace(/\bFL\b/g, ' ');
  s = s.replace(/\bUNITED\s+STATES\b/gi, ' ').replace(/\bUNITED\b/gi, ' ').replace(/\bSTATES\b/gi, ' ');
  s = s.replace(/\bUSA\b/gi, ' ');

  return s.replace(/[,\s]+/g,' ').trim();
}

/** Strip a glued "TO" prefix from the start of a name-like string */
function stripToPrefix_(s){
  var t = String(s||'');
  var m = t.match(/^\s*TO[\s:;,\-./\\]+(.+)$/);
  if (m) return m[1].trim();
  m = t.match(/^TO([A-Z].*)$/);
  if (m) return m[1].trim();
  return '';
}

/** Build the initial "Parsed" from RAW by stripping the known address */
function cleanRawLines_(lines){
  var arr = (lines || []).map(function(x){ return stripAddressTokensFromLine_(x); })
                          .map(function(x){ return String(x||'').trim(); });
  return arr.filter(function(x){ return !!x; });
}

/** Merge triplets like ["1","OF","3"] → ["1 OF 3"] */
function mergeParcelTriplets_(arr){
  var out = [];
  for (var i=0;i<arr.length;i++){
    var a = String(arr[i]||'').trim();
    var b = String(arr[i+1]||'').trim();
    var c = String(arr[i+2]||'').trim();
    if (/^\d+$/.test(a) && /^OF$/i.test(b) && /^\d+$/.test(c)){
      out.push((a + ' OF ' + c).toUpperCase()); i+=2;
    } else out.push(arr[i]);
  }
  return out;
}

/** Normalize tracking-like tokens within lines (TBA/UPS/long digits) */
function normalizeTrackingInLines_(arr){
  function fixUPS1Zish(s){
    // collapse spaces/dashes inside the candidate, then fix head (IZ/12 → 1Z)
    return s.replace(/([I1]Z|12)[0-9A-Z\-\s]{16,}/gi, function(m){
      var t = m.replace(/[\s-]/g,'').toUpperCase();
      if (t.indexOf('IZ') === 0) t = '1Z' + t.slice(2);
      if (t.indexOf('12') === 0) t = '1Z' + t.slice(2);
      var mm = t.match(/^1Z([0-9A-Z]{16,})/);
      if (mm) return '1Z' + mm[1].slice(0,16); // clamp to 18 total chars
      return m;
    });
  }

  return (arr || []).map(function(s){
    s = String(s||'');
    s = fixUPS1Zish(s);
    return s
      // normalize TBA/T8A forms and strip hyphens/spaces in the digits
      .replace(/\b(T[8B]A)[ -]?([0-9A-Z-]+)\b/gi, function(_m,_a,b){ return 'TBA' + b.replace(/-/g,''); })
      // collapse long digit runs (12–24 digits possibly spaced/dashed)
      .replace(/(?:\b\d[ -]?){12,24}\d\b/g, function(m){ return m.replace(/[ -]/g,''); })
      // UPS 1Z grouped as 4-4-4-4 → collapse
      .replace(/\b(1Z[0-9A-Z]{4})[ -]?([0-9A-Z]{4})[ -]?([0-9A-Z]{4})[ -]?([0-9A-Z]{4})\b/gi,
               function(_m,a,b,c,d){ return a + b + c + d; });
  });
}
/** Extract a Caricom REF when label uses "CREF" (same line or next lines). */
function extractCaricomRefFromRaw_(rawLines) {
  var L = (rawLines || []).map(function(s){ return String(s||'').trim(); }).filter(Boolean);

  // Case A: "CREF: LB121" / "CREF LB121" / "CARICOM CREF LB121"
  for (var i=0; i<L.length; i++) {
    var s = L[i];
    var m = s.match(/\bCREF\b[:#\s-]*([A-Z]{1,4}\d{2,10}|[A-Z]{1,3}\d{3,9}|[A-Z0-9-]{3,14})\b/i);
    if (m) return m[1].toUpperCase();
  }

  // Case B: line is just "CREF" → look ahead 1–2 lines for a token like LB121
  for (var j=0; j<L.length; j++) {
    if (!/^\s*CREF\s*[:#-]?\s*$/i.test(L[j])) continue;

    for (var k=j+1; k<Math.min(j+3, L.length); k++) {
      var t = L[k].toUpperCase().replace(/[^\w-]+/g, ' ').trim();
      // Prefer “letters+digits” shapes typical of your refs (LB121, EW311114, F1311178, etc.)
      var mm = t.match(/\b([A-Z]{1,4}\d{2,10}|[A-Z]{1,3}\d{3,9})\b/);
      if (mm) return mm[1].toUpperCase();
      // Very last resort: an all-caps token-ish 3–14 chars (avoids picking "1 OF 1")
      var mm2 = t.match(/\b([A-Z0-9-]{3,14})\b/);
      if (mm2 && !/^\d+(?:\s+OF\s+\d+)?$/.test(mm2[1])) return mm2[1].toUpperCase();
    }
  }

  return '';
}
/**
 * Extract a REF value from raw lines.
 * - Supports "REF" on its own line with value on following lines
 * - Supports "REF 20639271" on same line
 * - Avoids tracking-like prefixes and ZIPs
 */
/** Extract a Caricom-ish REF value from RAW lines (robust, context-aware) */
/** Extract a Caricom-ish REF value from RAW lines (with CREF priority) */
/** Extract a Caricom-ish REF value from RAW lines (now prioritizes CREF) */
function refValueFromRaw_(rawLines) {
  // 1) Hard-prioritize explicit CREF layouts
  var cref = extractCaricomRefFromRaw_(rawLines);
  if (cref) return cref;

  // 2) Otherwise fall back to the generic “REF / CARICOM” proximity scorer
  var L = (rawLines || []).map(function(s){ return String(s||'').trim(); }).filter(Boolean);
  var U = L.map(function(s){ return s.toUpperCase(); });

  // anchors (note we also include CREF here for proximity scoring)
  var refIdxs = [];
  for (var i=0;i<U.length;i++){
    if (/\b(?:CREF|CUST\s*REF|REF|REFERENCE)\b/.test(U[i])) refIdxs.push(i);
  }
  var caricomIdx = U.findIndex(function(s){ return /\bCARICOM\b/.test(s); });

  var rxToken = /\b([A-Z]{1,3}\d{3,9})\b/g;
  var bannedPrefix = /^(?:TBA|1Z|92|93|94|95|GF|WT|TRK|TRX|TAK|MPS|MSTR|METR|USPS|FEDEX|UPS|MIA|MIAMI|FL)$/;

  function nearScore(i, anchors, w0, w1, w2, w3){
    if (!anchors.length) return 0;
    var best = 9999;
    for (var k=0;k<anchors.length;k++){
      var d = Math.abs(i - anchors[k]); if (d < best) best = d;
    }
    if (best === 0) return w0;
    if (best <= 1)  return w1;
    if (best <= 3)  return w2;
    if (best <= 5)  return w3;
    return 0;
  }

  var cands = [];
  for (var li=0; li<U.length; li++){
    var s = U[li], m;
    while ((m = rxToken.exec(s))){
      var tok = m[1];
      if (bannedPrefix.test(tok)) continue;
      if (/^FL\d{5}$/.test(tok)) continue;
      if (/^MIA\d{2}$/.test(tok)) continue;

      if (/https?:\/\//i.test(s) || /\b[A-Z0-9.-]+\.(?:COM|NET|ORG)\b/.test(s)) continue;

      var score = 10;
      score += nearScore(li, refIdxs, 40, 30, 18, 8);
      score += (caricomIdx >= 0) ? nearScore(li, [caricomIdx], 25, 15, 8, 4) : 0;

      if (/^(?:EW|F|HN|H|KC|LB)/.test(tok)) score += 8; // include LB* as common prefix
      var tail = tok.replace(/^[A-Z]+/, '');
      if (tail.length >= 7) score += 6;
      if (tail.length >= 8) score += 4;
      score += Math.max(0, 3 - Math.min(li, 3));

      cands.push({ tok: tok, score: score, idx: li });
    }
  }

  if (!cands.length){
    // near REF/CARICOM line, allow 2–3 letters + 3–6 digits
    var rxTight = /\b([A-Z]{2,3}\d{3,6})\b/g;
    for (var li2=0; li2<U.length; li2++){
      if (!/\b(?:CREF|REF|REFERENCE|CARICOM)\b/.test(U[li2])) continue;
      var mm; while((mm = rxTight.exec(U[li2]))){
        var tk = mm[1]; if (bannedPrefix.test(tk)) continue;
        cands.push({ tok: tk, score: 25, idx: li2 });
      }
    }
  }

  if (!cands.length) {
    for (var i2=0;i2<U.length;i2++){
      if (!/\b(?:CREF|REF|REFERENCE)\b/.test(U[i2])) continue;
      var nums = U[i2].match(/\b\d{6,12}\b/g);
      if (nums && nums.length) return nums[nums.length - 1];
    }
    return '';
  }

  cands.sort(function(a,b){
    if (a.score !== b.score) return b.score - a.score;
    var ad = a.tok.replace(/^[A-Z]+/, '').length;
    var bd = b.tok.replace(/^[A-Z]+/, '').length;
    if (ad !== bd) return bd - ad;
    var ap = (a.tok.match(/^[A-Z]{2,3}/) ? 1 : 0);
    var bp = (b.tok.match(/^[A-Z]{2,3}/) ? 1 : 0);
    if (ap !== bp) return bp - ap;
    return a.idx - b.idx;
  });

  return cands[0].tok || '';
}

/** Name candidates found near the Opa-locka address block */
function nameCandidatesNearAddress_(lines){
  var cands = new Set();
  function looksName(t){
    t = String(t||'').trim();
    if (!t) return false;
    if (/\d/.test(t)) return false;
    var parts = t.split(/\s+/);
    if (parts.length < 2) return false;
    return /[AEIOUaeiou]/.test(t);
  }

  var addrTokens = [
    /\b14735\b/i, /\bN\.?W\.?\b/i, /\b25(?:TH)?\b/i, /\bCT\b/i, /\bCOURT\b/i,
    /\bOPA[\-\s]?LOCKA\b/i, /\bOPALOCKA\b/i, /\bFL\b/i, /\bFLORIDA\b/i,
    /\bUNITED\s+STATES\b/i, /\bUNITED\b/i, /\bSTATES\b/i, /\bUSA\b/i,
    /\b\d{5}(?:-\d{1,4})?\b/
  ];
  function trunc(line){
    var cut = line.length;
    for (var r=0;r<addrTokens.length;r++){
      var rx = addrTokens[r];
      var idx = line.search(rx);
      if (idx >= 0 && idx < cut) cut = idx;
    }
    return line.slice(0, cut).replace(/[,\s]+$/,'').trim();
  }

  for (var i=0;i<lines.length;i++){
    var raw = String(lines[i]||'');
    if (!/14735|OPA|LOCKA|33054/i.test(raw)) continue;
    [i-2, i-1, i].forEach(function(j){
      if (j < 0) return;
      var val = trunc(String(lines[j]||''));
      if (looksName(val)) cands.add(val);
    });
  }
  return Array.from(cands);
}

/** Quick classifier based on a candidate code */
function detectType(code){
  var s = String(code||'').trim();
  s = s.replace(/^[I1][Z2]/i, '1Z'); // normalize IZ/I2/12 → 1Z

  if (/^1Z[0-9A-Z]{16}$/i.test(s)) return 'UPS';
  if (/^[0-9]{12,14}$/.test(s))    return 'FEDEX';
  if (/^(94|92|93|95)\d{20,22}$/i.test(s)) return 'USPS';
  if (/^TBA[0-9A-Z]+$/i.test(s))   return 'AMAZON';
  try { JSON.parse(s); return '2D'; } catch(e){}
  return 'Unknown';
}
