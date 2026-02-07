/** 10_Engine_LaserShip.gs */

var Engines = Engines || {};

Engines.LASERSHIP = (function () {
  // ---------- Detect ----------
  // Strong signal: LaserShip tracking starts with "1LS…" (OCR often turns 1→I → "ILS…")
  function detect(raw) {
    var joined  = (raw || []).join(' ');
    var compact = joined.replace(/[\s-]/g, '').toUpperCase();

    // If the word "LASERSHIP" appears, accept immediately.
    if (/\bLASER\s*SHIP\b/i.test(joined)) return true;

    // Look for 1LS******** (8–20 more A–Z/0–9). Also accept OCR "ILS…" and normalize.
    if (/1LS[A-Z0-9]{8,20}/.test(compact)) return true;
    if (/ILS[A-Z0-9]{8,20}/.test(compact)) return true; // OCR ‘I’ for ‘1’

    // Mild cues: "Ready By:" + "Delivery By:" AND a lone "RD"/"GRND" token somewhere
    var mild = (/\bReady\s+By:/i.test(joined) && /\bDelivery\s+By:/i.test(joined) &&
               /\b(?:RD|GRND)\b/i.test(joined));
    if (mild) return true;

    return false;
  }
  // ---- CARICOM ref (LaserShip-specific) ----
  function pickCaricomRefLS(raw) {
    var L = (raw || []).map(function (s) { return String(s || ''); });
    var REF_RX     = /\b([A-Z]{1,3}\d{3,8})\b/g;
    var BAD_PREFIX = /^(?:1LS|ILS|GF|1Z|92|93|94|95|WO|PO|CAD|TRX)$/i;
    var BAD_TOKEN  = /^(?:MIAM|MIA01|FL|GRND|RD|LASERSHIP|GOFO|BOFO)$/i;

    function scoreAt(i) {
      var s = 0;
      if (/^\s*REF\b/i.test(L[i] || '')) s += 100;
      if (/\bCARICOM\b/i.test(L[i] || '')) s += 80;
      if (/\b\d+\s+OF\s+\d+\b/i.test(L[i] || '')) s += 60;
      if (/\b(?:GRND|RD)\b/i.test(L[i] || '')) s += 20;
      if (i > 0 && /^\s*REF\b/i.test(L[i - 1] || '')) s += 30; // directly after REF
      return s;
    }

    var best = '', bestScore = -1;
    for (var i = 0; i < L.length; i++) {
      REF_RX.lastIndex = 0;
      var m;
      while ((m = REF_RX.exec(L[i]))) {
        var tok = (m[1] || '').toUpperCase();
        if (BAD_PREFIX.test(tok) || BAD_TOKEN.test(tok)) continue;
        // avoid long/order/trackingish shapes
        if (/^(?:\d{9,}|[A-Z]{2}\d{9,}|[A-Z]{1,3}\d{9,})$/.test(tok)) continue;
        var sc = scoreAt(i);
        if (sc > bestScore) { best = tok; bestScore = sc; }
      }
    }
    return best;
  }
  // ---------- Tracking picker ----------
  function pickTracking(raw) {
    var lines = (raw || []).map(function (s) { return String(s || ''); });
    var seen = new Map(); // code -> {prio, idx}

    function normILS(code) {
      var t = String(code || '').replace(/[\s-]/g, '').toUpperCase();
      // If it starts with ILS…, fix OCR to 1LS…
      if (/^ILS/.test(t)) t = '1' + t.slice(1);
      return t;
    }
    function looksLS(t) {
      // “1LS” + 8–20 more A–Z/0–9 (covers alphanumeric + pure digits cases)
      return /^1LS[A-Z0-9]{8,20}$/.test(t);
    }
    function add(code, prio, idx) {
      var c = normILS(code);
      if (!looksLS(c)) return;
      var cur = seen.get(c);
      if (!cur || prio < cur.prio) seen.set(c, { prio: prio, idx: idx });
    }

    for (var i = 0; i < lines.length; i++) {
      var s = lines[i];

      // A) explicit: “Tracking … 1LSxxxx”
      var m = s.match(/\bTRACK(?:ING)?\b.*?([I1]LS[ A-Z0-9-]{8,})/i);
      if (m) add(m[1], 1, i);

      // B) naked 1LS… or ILS… on the line
      var hits = s.match(/[I1]LS[ A-Z0-9-]{8,}/gi) || [];
      hits.forEach(function(h){ add(h, 2, i); });

      // C) LaserShip-ish context: lines containing RD/GRND/Ready By/Delivery By → accept any 1LS-ish token
      if (/\b(RD|GRND|Ready\s+By:|Delivery\s+By:)\b/i.test(s)) {
        var ctx = s.match(/[I1]LS[ A-Z0-9-]{8,}/gi) || [];
        ctx.forEach(function(h){ add(h, 3, i); });
      }
    }

    // Rank: prio asc → longer code first → earlier line
    var candidates = Array.from(seen.keys());
    candidates.sort(function (a, b) {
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
    // Prefer the line right after "Ship To"/"SHIP TO"
    for (var i = 0; i < L.length; i++) {
      if (/^\s*SHIP\s+TO[:]?$/i.test(L[i]) && L[i+1]) {
        var v = L[i+1].replace(/\s{2,}/g, ' ').replace(/[,:;]+$/,'').trim();
        if (v && !/\d/.test(v)) return v;
      }
    }
    // Fall back to generic near-address heuristics
    var picks = nameCandidatesNearAddress_(raw);
    if (picks && picks.length) return picks[0];
    return '';
  }

  function nameSuggestions(raw) {
    var set = new Set();
    var best = bestConsignee(raw);
    if (best) set.add(best);
    (raw || []).forEach(function (s) {
      var m = String(s || '').match(/^\s*SHIP\s+TO[:\s]+(.+?)\s*$/i);
      if (m && m[1] && !/\d/.test(m[1])) set.add(m[1].trim());
    });
    nameCandidatesNearAddress_(raw).forEach(function (x) { if (x) set.add(x); });
    // Filter common noise words
    var BAD = [/^CARICOM\b/i, /^LASER\s*SHIP\b/i, /^GRND\b/i, /^RD\b/i];
    return Array.from(set).filter(function (x) { return !BAD.some(function(rx){return rx.test(x);}); }).slice(0, 6);
  }

  // ---------- Optional line tidy (keep useful LS cues, normalize 1LS) ----------
  function postFilter(linesClean, selected, rawLines) {
    var chosen = String(selected || '');
    var out = [];

    function fixLine(s) {
      // normalize inline “ILS…” → “1LS…”
      return s.replace(/\bILS([A-Z0-9]{8,})\b/g, '1LS$1');
    }

    (linesClean || []).forEach(function (s0) {
      var s = fixLine(String(s0 || '').trim());
      if (!s) return;

      if (/\bLASER\s*SHIP\b/i.test(s)) { out.push('LASERSHIP'); return; }
      if (/\b(?:RD|GRND)\b/.test(s))    { out.push(s); return; }
      if (/^SHIP\s+TO\b/i.test(s))      { out.push(s); return; }

      // keep REF headers so your generic ref extraction can find the value
      if (/^(?:CUST\s*)?REF\b/i.test(s)) { out.push('REF'); return; }

      // If the selected tracking appears inline (maybe spaced), emit canonical one
      if (chosen && s.replace(/\s+/g,'').indexOf(chosen) >= 0) { out.push(chosen); return; }

      out.push(s);
    });

    return mergeParcelTriplets_(out).filter(Boolean);
  }

  // ---------- Process ----------
  function process(rawLines) {
    var tinfo  = pickTracking(rawLines);
    var parsed = normalizeTrackingInLines_(cleanRawLines_(rawLines));
    parsed     = postFilter(parsed, tinfo.tracking, rawLines);
    var caricom = pickCaricomRefLS(rawLines);
    return {
      cleanedLines: parsed,
      tracking: tinfo.tracking,
      carrierGuess: 'LASERSHIP',
      trackingCandidates: tinfo.candidates || [],
      nameSuggestions: nameSuggestions(rawLines),
      bestConsignee: bestConsignee(rawLines),
      caricomRef: caricom 
    }
  }

  return { detect, process };
})();