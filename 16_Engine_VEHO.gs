/** 16_Engine_VEHO.gs */

var Engines = Engines || {};

Engines.VEHO = (function () {
  // ---------- utils (scoped) ----------
  function fold(s){
    // remove diacritics so "vehò/vehỏ" ⇒ "veho"
    try { return String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,''); }
    catch(_){ return String(s||''); }
  }
  function norm(s){ return String(s||'').replace(/\s+/g,'').toUpperCase(); }
  function isLikelyName_(t){
    t = String(t||'').trim();
    if (!t) return false;
    if (/^CLIENT\s*NAME$/i.test(t)) return false;
    if (/^REF(?:\b|:)/i.test(t)) return false;
    if (/^CARICOM\b/i.test(t)) return false;
    // obvious non-name meta lines often seen on these labels
    if (/^(INDITEX|LAUNCH|SOUTH\s+FLORIDA|FG:?|USA3?\b)/i.test(t)) return false;
    // avoid address-like lines
    if (/\b(AVE|AVENUE|ST|STREET|RD|ROAD|BLVD|DR|DRIVE|STE|SUITE|UNIT|USA|PENNSYLVANIA|EASTON|OPA|LOCKA|FLORIDA|FL|PA|ZIP)\b/i.test(t)) return false;
    // allow all-caps names (labels are often caps), but require letters and at least one space or ≥4 chars
    if (!/[A-Za-z]/.test(t)) return false;
    return t.length >= 4;
  }

  // ---------- Detect ----------
  function detect(raw) {
    var joined  = (raw || []).map(String).join(' ');
    var folded  = fold(joined);
    var compact = norm(joined);

    // 1) Brand cue (covers veho / vehò / vehỏ)
    if (/\bVEHO\b/i.test(folded)) return true;

    // 2) Known tracking shapes on VEHO labels
    if (/\bVE\s*\d{10,18}\b/i.test(joined)) return true;   // VE00000009700069
    if (/\bTBCH\s*\d{8,18}\b/i.test(joined)) return true;  // TBCH000001308381

    // 3) Hex-ish id plus brand cue somewhere
    if (/\b[A-F0-9]{15,22}\b/i.test(joined) && /\bVEHO\b/i.test(folded)) return true;

    return false;
  }

  // ---------- Tracking picker ----------
  function pickTracking(raw) {
    var L = (raw || []).map(s => String(s||''));
    var hasVehoWord = /\bVEHO\b/i.test(fold(L.join(' ')));
    var seen = new Map(); // code -> { prio, idx }

    function add(code, prio, idx){
      var c = norm(code);
      var ok = /^VE\d{10,18}$/.test(c) ||
               /^TBCH\d{8,18}$/.test(c) ||
               (hasVehoWord && /^[A-F0-9]{15,22}$/.test(c)); // hex-ish when VEHO present
      if (!ok) return;
      var cur = seen.get(c);
      if (!cur || prio < cur.prio) seen.set(c, { prio: prio, idx: idx });
    }

    for (var i=0;i<L.length;i++){
      var s = L[i];

      // A) VE + digits
      var m = s.match(/\bVE\s*([0-9]{10,18})\b/i);
      if (m) add('VE'+m[1], 1, i);

      // B) TBCH + digits
      m = s.match(/\bTBCH\s*([0-9]{8,18})\b/i);
      if (m) add('TBCH'+m[1], 2, i);

      // C) Hex-ish alnum (often for internal ID) when brand present
      var hexHits = s.match(/\b[a-f0-9]{15,22}\b/gi) || [];
      hexHits.forEach(h => add(h, 3, i));
    }

    var candidates = Array.from(seen.keys());
    candidates.sort(function(a,b){
      var A = seen.get(a), B = seen.get(b);
      if (A.prio !== B.prio) return A.prio - B.prio;
      if (a.length !== b.length) return b.length - a.length; // prefer longer
      return A.idx - B.idx;                                   // earlier wins
    });

    return { tracking: candidates[0] || '', candidates: candidates };
  }

  // ---------- Consignee (do NOT strip “ABS KEV”) ----------
  function bestConsignee(raw){
    var L = (raw || []).map(s => String(s||'').trim()).filter(Boolean);

    // 1) Explicit “Ship To / Deliver to”
    for (var i=0;i<L.length;i++){
      // inline form
      var m = L[i].match(/^(?:SHIP|DELIVER)\s*TO[:\s]+(.+?)\s*$/i);
      if (m && isLikelyName_(m[1])) return m[1].replace(/[,:;]+$/,'').trim();
      // next-line form
      if (/^(?:SHIP|DELIVER)\s*TO[:]?$/i.test(L[i]) && L[i+1] && isLikelyName_(L[i+1])){
        return L[i+1].replace(/[,:;]+$/,'').trim();
      }
    }

    // 2) Window immediately above destination block (14735 / OPA LOCKA / 33054)
    var destIdx = -1;
    for (var j=0;j<L.length;j++){
      if (/\b14735\b/.test(L[j]) || /\bOPA[\-\s]?LOCKA\b/i.test(L[j]) || /\b33054\b/.test(L[j])){
        destIdx = j; break;
      }
    }
    if (destIdx > 0){
      var start = Math.max(0, destIdx - 7), end = destIdx - 1;
      var best = '';
      for (var k=start; k<=end; k++){
        var t = L[k].replace(/[,:;]+$/,'').trim();
        if (!isLikelyName_(t)) continue;
        // prefer the one closest to the address, and multi-word when possible
        if (!best || (k > start && (/\s/.test(t) || best.split(/\s+/).length < 2))) best = t;
      }
      if (best) return best;
    }

    // 3) Generic fallbacks
    for (var z=0; z<L.length; z++){
      var t2 = L[z].replace(/[,:;]+$/,'').trim();
      if (isLikelyName_(t2)) return t2;
    }
    return '';
  }

  function nameSuggestions(raw){
    var set = new Set();
    var best = bestConsignee(raw); if (best) set.add(best);
    (raw||[]).forEach(function(line){
      var m = String(line||'').match(/^(?:SHIP|DELIVER)\s*TO[:\s]+(.+?)\s*$/i);
      if (m && isLikelyName_(m[1])) set.add(m[1].replace(/[,:;]+$/,'').trim());
    });
    nameCandidatesNearAddress_(raw).forEach(function(x){
      if (isLikelyName_(x)) set.add(x);
    });
    return Array.from(set).slice(0,6);
  }

  // ---------- Engine-specific CARICOM ref (short alnum like K2286 / DW311085 / JW039 …) ----------
  function pickCaricomRefVEHO(raw){
    var L = (raw || []).map(s => String(s||''));
    var RX = /\b([A-Z]{1,3}\d{3,8})\b/g;
    var BAD_PREFIX = /^(?:VE|TBCH|1Z|92|93|94|95|T[8B]A|YWMIA|SPX|UUS|ONE)$/i;
    var BAD_TOKEN  = /^(?:MIAM|MIA01|FL|GRND|RD|ECO|EXP|HOME|GROUND|USPS|FEDEX|UPS|LASERSHIP|GOFO|BOFO|VEHO)$/i;

    function scoreIdx(i){
      var s = 0;
      if (/^\s*(?:CUST\s*)?REF\b/i.test(L[i]||'')) s += 100;        // near REF
      if (/CARICOM/i.test(L[i]||''))               s += 80;         // same line as CARICOM block
      if (/\b\d+\s+OF\s+\d+\b/i.test(L[i]||''))    s += 60;         // parcel count line
      return s;
    }

    var best = '', bestScore = -1;
    for (var i=0;i<L.length;i++){
      RX.lastIndex = 0;
      var m;
      while ((m = RX.exec(L[i]))){
        var tok = (m[1]||'').toUpperCase();
        if (!/^[A-Z]{1,3}\d{3,8}$/.test(tok)) continue;
        if (BAD_PREFIX.test(tok) || BAD_TOKEN.test(tok)) continue;
        // ignore obvious long-order/tracking-ish
        if (/^(?:\d{9,}|[A-Z]{2}\d{9,}|[A-Z]{1,3}\d{9,})$/.test(tok)) continue;
        var sc = scoreIdx(i);
        if (sc > bestScore){ best = tok; bestScore = sc; }
      }
    }
    return best;
  }

  // ---------- Tidy visible lines ----------
  function postFilter(linesClean, chosen, rawLines) {
    var out = [];
    var hasVeho = /\bVEHO\b/i.test(fold((rawLines||[]).join(' ')));

    (linesClean || []).forEach(function (t0) {
      var t = String(t0||'').trim();
      if (!t) return;

      if (hasVeho && /\bVEH/i.test(fold(t)))         { out.push('VEHO'); return; }
      if (/^(?:CUST\s*)?REF\b/i.test(t))             { out.push('REF');  return; }
      if (/^\d+\s+OF\s+\d+$/i.test(t))               { out.push(t.toUpperCase()); return; }
      if (/^(?:SHIP|DELIVER)\s*TO\b/i.test(t))       { out.push(t); return; }

      // if chosen tracking appears inline (maybe spaced), emit canonical one
      if (chosen && t.replace(/\s+/g,'').toUpperCase().indexOf(chosen) >= 0) { out.push(chosen); return; }

      out.push(t);
    });

    return mergeParcelTriplets_(out).filter(Boolean);
  }

  // ---------- Process ----------
  function process(rawLines) {
    var tinfo  = pickTracking(rawLines);
    var parsed = normalizeTrackingInLines_(cleanRawLines_(rawLines));
    parsed     = postFilter(parsed, tinfo.tracking, rawLines);

    // engine-first ref, fallback to CommonDetect if available
    var caricom = pickCaricomRefVEHO(rawLines) ||
                  (CommonDetect && CommonDetect.detectCaricomRef_ ? CommonDetect.detectCaricomRef_(rawLines) : '');

    return {
      cleanedLines: parsed,
      tracking: tinfo.tracking,
      carrierGuess: 'VEHO',
      trackingCandidates: tinfo.candidates || [],
      nameSuggestions: nameSuggestions(rawLines),
      bestConsignee: bestConsignee(rawLines),
      caricomRef: caricom
    };
  }

  return { detect: detect, process: process };
})();