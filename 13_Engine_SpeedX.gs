/** 13_Engine_SpeedX.gs */

var Engines = Engines || {};

Engines.SPEEDX = (function () {
  // ===== Detect =====
  function detect(raw) {
    var joined  = (raw || []).join(' ');
    var compact = joined.replace(/[\s-]/g, '').toUpperCase();

    // Strong cues
    if (/\bSPEED\s*X\b/i.test(joined) || /\bSPEEDX\b/i.test(joined)) return true;

    // SPXMIA + 10–14 digits (seen 12 most commonly); accept OCR spacing "SPX MIA"
    if (/\bSPX\s*MIA[\s-]*\d{10,14}\b/i.test(joined)) return true;
    if (/SPXMIA\d{10,14}/i.test(compact)) return true;

    // Mild pattern that shows up a lot on these labels, but only if SPX code exists
    var hasSpx = /SPXMIA\d{8,}/i.test(compact) || /\bSPX\s*MIA[\s-]*\d{8,}\b/i.test(joined);
    if (hasSpx && /\bJUN\s+MIA-\d{2,3}\b/i.test(joined)) return true;

    return false;
  }
  // --- SpeedX-specific CARICOM ref picker ---
function pickCaricomRef_SpeedX(raw){
  var L = (raw || []).map(function (s) { return String(s || ''); });

  // K2286, K2167, EW311114, H9311240, F1311178, KC077, etc.
  var RX = /\b([A-Z]{1,3}\d{3,8})\b/g;

  // Things we *don’t* want to treat as CARICOM refs on SpeedX
  var BAD_PREFIX = /^(?:RSL|MFFL|SPX|SPXMIA|LSC|GF|WO|PO|CAD|TRX|FX|FDX|USPS|UPS)$/i;
  var BAD_TOKEN  = /^(?:MIAM|MIA|RD|GRND|ECO|EXP|HOME|GROUND|LASERSHIP|GOFO|BOFO)$/i;

  // Find anchor lines we like
  var idxRef = L.findIndex(function(s){ return /^\s*REF\b/i.test(s); });
  var idxCar = L.findIndex(function(s){ return /CARICOM\s+FREIGHT\s+SERVICES/i.test(s) || /\b\d+\s+OF\s+\d+\b/i.test(s); });

  function scoreFor(i, tok){
    var s = 0;

    // Strong positive: just after "REF"
    if (idxRef >= 0 && i >= idxRef && i <= idxRef + 4) s += 300;

    // Also common: near "CARICOM FREIGHT SERVICES" / "1 OF 1"
    if (idxCar >= 0 && Math.abs(i - idxCar) <= 3) s += 180;

    // Prefer shorter, 1–2 letter prefixes (K2286 / EW311114) over 3-letter shelf codes (RSL10013)
    if (/^[A-Z]\d{3,8}$/.test(tok)) s += 80;
    else if (/^[A-Z]{2}\d{3,8}$/.test(tok)) s += 40;
    else if (/^[A-Z]{3}\d{3,8}$/.test(tok)) s -= 120; // 3-letter “slot” codes down-ranked

    // Down-rank if the line clearly looks like the destination address line
    if (/(14735|OPA[\-\s]?LOCKA|NW|CT|FL|33054)/i.test(L[i] || '')) s -= 100;

    // Down-rank if on/adjacent to "Ship To" header
    if (/^\s*SHIP\s+TO\b/i.test(L[i] || '')) s -= 150;

    return s;
  }

  var best = '', bestScore = -1;

  for (var i = 0; i < L.length; i++){
    RX.lastIndex = 0;
    var m;
    while ((m = RX.exec(L[i]))) {
      var tok = (m[1] || '').toUpperCase();

      // Basic shape check again
      if (!/^[A-Z]{1,3}\d{3,8}$/.test(tok)) continue;

      // Filter obvious non-refs
      if (BAD_PREFIX.test(tok) || BAD_TOKEN.test(tok)) continue;

      // Ditch very long alpha+digit runs that read like tracking/order numbers
      if (/^(?:\d{9,}|[A-Z]{2}\d{9,}|[A-Z]{1,3}\d{9,})$/.test(tok)) continue;

      var sc = scoreFor(i, tok);
      if (sc > bestScore) { best = tok; bestScore = sc; }
    }
  }

  return best;
}
  // ===== Tracking picker =====
  function pickTracking(raw) {
    var lines = (raw || []).map(function (s) { return String(s || ''); });
    var seen = new Map(); // code -> { prio, idx }

    function canon(code) {
      // Collapse spaces/dashes and uppercase; keep SPXMIA + digits only
      var t = String(code || '').toUpperCase();
      t = t.replace(/\s+/g, ' ').replace(/-/g,'');
      // extract the SPXMIA + digits core
      var m = t.replace(/\s+/g,'').match(/SPXMIA(\d{10,14})/i);
      if (!m) return '';
      return 'SPXMIA' + m[1];
    }
    function looks(t) { return /^SPXMIA\d{10,14}$/.test(t); }
    function add(code, prio, idx) {
      var c = canon(code);
      if (!looks(c)) return;
      var cur = seen.get(c);
      if (!cur || prio < cur.prio) seen.set(c, { prio: prio, idx: idx });
    }

    for (var i = 0; i < lines.length; i++) {
      var s = lines[i];

      // A) explicit "SPX MIA ####..."
      var m = s.match(/\bSPX\s*MIA[ \-]*([0-9 \-]{8,})\b/i);
      if (m) add('SPXMIA' + String(m[1] || ''), 1, i);

      // B) compact inline SPXMIA##########
      var hits = s.match(/\bSPXMIA[0-9 \-]{8,}\b/gi) || [];
      hits.forEach(function (h) { add(h, 2, i); });
    }

    // Rank: prio asc → longer first → earlier
    var candidates = Array.from(seen.keys());
    candidates.sort(function (a, b) {
      var A = seen.get(a), B = seen.get(b);
      if (A.prio !== B.prio) return A.prio - B.prio;
      if (a.length !== b.length) return b.length - a.length;
      return A.idx - B.idx;
    });

    return { tracking: candidates[0] || '', candidates: candidates };
  }

  // ===== CARICOM ref (engine-specific) =====
  function pickCaricomRef(raw) {
    var L = (raw || []).map(function (s) { return String(s || ''); });

    // General form seen on your samples: K2286, K2281, K2283, K2288
    var RX = /\b([A-Z]{1,3}\d{3,8})\b/g;

    // Things to ignore (carrier words, facility/location tokens, tracking/orderish)
    var BAD_PREFIX = /^(?:SPXMIA|SPX|1Z|92|93|94|95|T[8B]A|WO|PO|CAD|TRX|MFFL|RSL)$/i;
    var BAD_TOKEN  = /^(?:MIAM|MIA01|MIA|GRND|RD|ECO|EXP|HOME|GROUND|USPS|FEDEX|UPS|LASERSHIP|GOFO|BOFO|SPEEDX)$/i;

    function scoreAt(i) {
      var s = 0;
      if (/^\s*REF\b/i.test(L[i]||'')) s += 100;             // near explicit REF
      if (/CARICOM/i.test(L[i]||''))   s += 80;              // near "CARICOM FREIGHT SERVICES"
      if (/\b\d+\s+OF\s+\d+\b/i.test(L[i]||'')) s += 60;     // near "1 OF 1"
      return s;
    }

    var best = '', bestScore = -1;
    for (var i = 0; i < L.length; i++) {
      var s = L[i], m;
      RX.lastIndex = 0;
      while ((m = RX.exec(s))) {
        var tok = (m[1] || '').toUpperCase();
        if (!/^[A-Z]{1,3}\d{3,8}$/.test(tok)) continue;
        if (BAD_PREFIX.test(tok) || BAD_TOKEN.test(tok)) continue;
        // avoid long order/trackingish shapes
        if (/^(?:\d{9,}|[A-Z]{2}\d{9,}|[A-Z]{1,3}\d{9,})$/.test(tok)) continue;

        var sc = scoreAt(i);
        if (sc > bestScore) { best = tok; bestScore = sc; }
      }
    }
    return best;
  }

  // ===== Consignee helpers =====
  function bestConsignee(raw) {
    var L = (raw || []).map(function (s) { return String(s || '').trim(); });
    for (var i = 0; i < L.length; i++) {
      if (/^\s*SHIP\s*TO[:]?$/i.test(L[i]) && L[i+1]) {
        var v = L[i+1].replace(/\s{2,}/g, ' ').replace(/[,:;]+$/,'').trim();
        if (v && !/\d/.test(v)) return v;
      }
    }
    var picks = nameCandidatesNearAddress_(raw);
    if (picks && picks.length) return picks[0];
    return '';
  }
  function nameSuggestions(raw) {
    var set = new Set();
    var best = bestConsignee(raw);
    if (best) set.add(best);
    (raw || []).forEach(function (s) {
      var m = String(s || '').match(/^\s*SHIP\s*TO[:\s]+(.+?)\s*$/i);
      if (m && m[1] && !/\d/.test(m[1])) set.add(m[1].trim());
    });
    nameCandidatesNearAddress_(raw).forEach(function (x) { if (x) set.add(x); });
    var BAD = [/^CARICOM\b/i, /^SPEED\s*X\b/i, /^SPEEDX\b/i, /^GRND\b/i, /^RD\b/i];
    return Array.from(set).filter(function (x) { return !BAD.some(function(rx){return rx.test(x);}); }).slice(0, 6);
  }

  // ===== Optional line tidy =====
  function postFilter(linesClean, selected) {
    var chosen = String(selected || '');
    var out = [];

    (linesClean || []).forEach(function (s0) {
      var s = String(s0 || '').trim();
      if (!s) return;

      if (/^\s*SPEED\s*X\b/i.test(s) || /^\s*SPEEDX\b/i.test(s)) { out.push('SPEEDX'); return; }
      if (/^SHIP\s*TO\b/i.test(s)) { out.push(s); return; }
      if (/^(?:CUST\s*)?REF\b/i.test(s)) { out.push('REF'); return; }

      // keep the canonical tracking if it appears inline (spaced)
      if (chosen && s.replace(/\s+/g,'').indexOf(chosen) >= 0) { out.push(chosen); return; }

      out.push(s);
    });

    return mergeParcelTriplets_(out).filter(Boolean);
  }

  // ===== Process =====
  function process(rawLines) {
    var tinfo   = pickTracking(rawLines);
    var parsed  = normalizeTrackingInLines_(cleanRawLines_(rawLines));
    parsed      = postFilter(parsed, tinfo.tracking);
    var refCode = pickCaricomRef(rawLines);
    var caricom = pickCaricomRef_SpeedX(rawLines);
    return {
      cleanedLines: parsed,
      tracking: tinfo.tracking,
      carrierGuess: 'SPEEDX',
      trackingCandidates: tinfo.candidates || [],
      nameSuggestions: nameSuggestions(rawLines),
      bestConsignee: bestConsignee(rawLines),
      caricomRef: refCode || '',
      caricomRef: caricom || '' 
    };
  }

  return { detect, process };
})();