/** 14_Engine_UniUni.gs */

var Engines = Engines || {};

Engines.UNIUNI = (function () {
  // ---------- Detect ----------
  function detect(raw) {
    var joined  = (raw || []).join(' ');
    var compact = joined.replace(/[\s-]/g, '').toUpperCase();

    // Strong word cue (OCR variants)
    if (/\bUNI\s*UNI\b/i.test(joined)) return true;       // "uniuni" or "uni uni"
    if (/JUNIUNI/i.test(compact)) return true;            // occasional leading J

    // Tracking forms (very characteristic)
    //  - UUS58U1780747466878, UUS58M1260706821392, UUS25A0740027544449 …
    if (/UUS[A-Z0-9]{12,22}/.test(compact)) return true;

    //  - ONE00024858125US style
    if (/ONE\d{6,}US/i.test(compact)) return true;

    return false;
  }

  // ---------- Tracking picker ----------
  function pickTracking(raw) {
    var L = (raw || []).map(function (s) { return String(s || ''); });
    var seen = new Map(); // code -> {prio, idx}

    function norm(x){ return String(x||'').replace(/[\s-]/g,'').toUpperCase(); }
    function isUUS(t){ return /^UUS[A-Z0-9]{12,22}$/.test(t); }
    function isONE(t){ return /^ONE\d{6,}US$/.test(t); }
    function looks(t){ return isUUS(t) || isONE(t); }

    function add(code, prio, idx){
      var c = norm(code);
      if (!looks(c)) return;
      var cur = seen.get(c);
      if (!cur || prio < cur.prio) seen.set(c, { prio: prio, idx: idx });
    }

    for (var i=0;i<L.length;i++){
      var s = L[i];

      // A) "Tracking Number:" context
      var m = s.match(/TRACK(?:ING)?\s*NUMBER[:\s#-]*([A-Z0-9 -]{8,})/i);
      if (m) add(m[1], 1, i);

      // B) naked UUS… or ONE…US on the line
      (s.match(/\bUUS[A-Z0-9 -]{10,}\b/gi) || []).forEach(function(h){ add(h, 2, i); });
      (s.match(/\bONE[0-9 -]{6,}US\b/gi)   || []).forEach(function(h){ add(h, 3, i); });
    }

    // Rank: prio asc → length desc → first seen
    var candidates = Array.from(seen.keys());
    candidates.sort(function (a,b){
      var A = seen.get(a), B = seen.get(b);
      if (A.prio !== B.prio) return A.prio - B.prio;
      if (a.length !== b.length) return b.length - a.length;
      return A.idx - B.idx;
    });

    return { tracking: candidates[0] || '', candidates: candidates };
  }

  // ---------- Consignee helpers ----------
  function bestConsignee(raw) {
    var L = (raw || []).map(function (s) { return String(s || '').trim(); });
    // Prefer after "Deliver to:" / "Deliver To"
    for (var i=0;i<L.length;i++){
      var m = L[i].match(/^\s*DELIVER\s+TO[:\s]+(.+?)\s*$/i);
      if (m && m[1] && !/\d/.test(m[1])) return m[1].replace(/[,:;]+$/,'').trim();
      if (/^\s*DELIVER\s+TO\s*:?$/i.test(L[i]) && L[i+1] && !/\d/.test(L[i+1])) {
        return L[i+1].replace(/[,:;]+$/,'').trim();
      }
    }
    // Fallback: near address
    var picks = nameCandidatesNearAddress_(raw);
    return (picks && picks.length) ? picks[0] : '';
  }

  function nameSuggestions(raw){
    var set = new Set();
    var best = bestConsignee(raw); if (best) set.add(best);
    (raw||[]).forEach(function(s){
      var m = String(s||'').match(/^\s*DELIVER\s+TO[:\s]+(.+?)\s*$/i);
      if (m && m[1] && !/\d/.test(m[1])) set.add(m[1].trim());
    });
    nameCandidatesNearAddress_(raw).forEach(function(x){ if (x) set.add(x); });
    return Array.from(set).slice(0,6);
  }

  // ---------- UNIUNI-specific CARICOM ref picker ----------
  function pickCaricomRef_UniUni(raw){
    var L = (raw || []).map(function (s) { return String(s || ''); });

    var RX = /\b([A-Z]{1,3}\d{3,8})\b/g; // K2318, K2334, EW311114, etc.

    // Tokens to ignore on UNIUNI
    var BAD_PREFIX = /^(?:UUS|ONE|RSL|MFFL|CAD|PO|WO|GF|1Z|LSC|SPX|SPXMIA)$/i;
    var BAD_TOKEN  = /^(?:MIAM|MIA|MIA-?\d|FL|US|RD|GRND|UNIUNI)$/i;

    var idxRef = L.findIndex(function(s){ return /^\s*REF\b/i.test(s); });
    var idxCar = L.findIndex(function(s){ return /CARICOM\s+FREIGHT\s+SERVICES/i.test(s) || /\b\d+\s+OF\s+\d+\b/i.test(s); });

    function score(i, tok){
      var sc = 0;
      if (idxRef >= 0 && i >= idxRef && i <= idxRef + 4) sc += 300; // right after REF
      if (idxCar >= 0 && Math.abs(i - idxCar) <= 3)      sc += 180; // near "CARICOM…" / parcel count
      if (/^[A-Z]\d{3,8}$/.test(tok)) sc += 60;          // single-letter prefix favored
      if (/^[A-Z]{3}\d{3,8}$/.test(tok)) sc -= 80;       // looks like slot/shelf codes
      // Avoid address/zip lines
      if (/(14735|OPA[\-\s]?LOCKA|NW|CT|FL|33054)/i.test(L[i]||'')) sc -= 80;
      return sc;
    }

    var best='', bestScore=-1;

    for (var i=0;i<L.length;i++){
      RX.lastIndex = 0;
      var m;
      while ((m = RX.exec(L[i]))){
        var tok = (m[1] || '').toUpperCase();
        if (!/^[A-Z]{1,3}\d{3,8}$/.test(tok)) continue;
        if (BAD_PREFIX.test(tok) || BAD_TOKEN.test(tok)) continue;
        if (/^(?:\d{9,}|[A-Z]{2}\d{9,}|[A-Z]{1,3}\d{9,})$/.test(tok)) continue;
        var sc = score(i, tok);
        if (sc > bestScore){ best = tok; bestScore = sc; }
      }
    }
    return best;
  }

  // ---------- Optional tidy ----------
  function postFilter(linesClean, chosen) {
    var out = [];
    (linesClean || []).forEach(function(s0){
      var s = String(s0||'').trim();
      if (!s) return;

      if (/\bUNI\s*UNI\b/i.test(s)) { out.push('UNIUNI'); return; }
      if (/^DELIVER\s+TO\b/i.test(s)) { out.push(s); return; }
      if (/^(?:CUST\s*)?REF\b/i.test(s)) { out.push('REF'); return; }

      if (chosen && s.replace(/\s+/g,'').toUpperCase().indexOf(chosen) >= 0) {
        out.push(chosen); return;
      }
      out.push(s);
    });
    return mergeParcelTriplets_(out).filter(Boolean);
  }

  // ---------- Process ----------
  function process(rawLines){
    var tinfo  = pickTracking(rawLines);
    var parsed = normalizeTrackingInLines_(cleanRawLines_(rawLines));
    parsed     = postFilter(parsed, tinfo.tracking);

    var caricom = pickCaricomRef_UniUni(rawLines);

    return {
      cleanedLines: parsed,
      tracking: tinfo.tracking,
      carrierGuess: 'UNIUNI',
      trackingCandidates: tinfo.candidates || [],
      nameSuggestions: nameSuggestions(rawLines),
      bestConsignee: bestConsignee(rawLines),
      caricomRef: caricom || ''
    };
  }

  return { detect: detect, process: process };
})();