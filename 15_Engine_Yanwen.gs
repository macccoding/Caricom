/** 15_Engine_Yanwen.gs */

var Engines = Engines || {};

Engines.YANWEN = (function () {
  // -------- Detect --------
  // YANWEN labels carry tokens like YWMIA010037925536 (YW + 3 letters + 8–20 A–Z/0–9)
  function detect(raw) {
    var joined  = (raw || []).join(' ');
    var compact = joined.replace(/[\s-]/g, '').toUpperCase();

    // Strong textual cue
    if (/\bYANWEN\b/i.test(joined)) return true;

    // Strong pattern cue: YW + 3 letters (airport/hub) + 8–20 more
    if (/YW[A-Z]{3}[0-9A-Z]{8,20}/.test(compact)) return true;

    // Soft cue: lines often show "Return:" block and "Ship To:" with a YW* code elsewhere
    var hasReturn = /\bReturn\s*:/i.test(joined);
    var hasYWCode = /YW[A-Z]{3}[0-9A-Z]{8,20}/.test(compact);
    if (hasReturn && hasYWCode) return true;

    return false;
  }

  // -------- Tracking picker --------
  function pickTracking(raw) {
    var L = (raw || []).map(function (s) { return String(s || ''); });
    var seen = new Map(); // code -> {prio, idx}

    function norm(code) {
      return String(code || '').replace(/[\s-]/g, '').toUpperCase();
    }
    function looksYW(t) {
      // YW + 3 letters (MIA/LAX/JFK/ORD/etc) + 8–20 A–Z/0–9
      return /^YW[A-Z]{3}[0-9A-Z]{8,20}$/.test(t);
    }
    function add(code, prio, idx) {
      var c = norm(code);
      if (!looksYW(c)) return;
      var cur = seen.get(c);
      if (!cur || prio < cur.prio) seen.set(c, { prio: prio, idx: idx });
    }

    for (var i = 0; i < L.length; i++) {
      var s = L[i];

      // A) explicit “Tracking … YWxxxx”
      var m = s.match(/\bTRACK(?:ING)?\b.*?(YW[ A-Z0-9-]{10,})/i);
      if (m) add(m[1], 1, i);

      // B) naked YW… tokens on line
      var hits = s.match(/\bYW[ A-Z]{3}[0-9A-Z-]{8,}\b/gi) || [];
      hits.forEach(function(h){ add(h, 2, i); });

      // C) context near “Ref1/Ref/Return/Ship To”
      if (/\b(?:REF|REF1|RETURN|SHIP\s+TO)\b/i.test(s)) {
        var ctx = s.match(/\bYW[ A-Z]{3}[0-9A-Z-]{8,}\b/gi) || [];
        ctx.forEach(function(h){ add(h, 3, i); });
      }
    }

    // Rank: prio asc → longer first → earlier first
    var candidates = Array.from(seen.keys());
    candidates.sort(function (a, b) {
      var A = seen.get(a), B = seen.get(b);
      if (A.prio !== B.prio) return A.prio - B.prio;
      if (a.length !== b.length) return b.length - a.length;
      return A.idx - B.idx;
    });

    return { tracking: candidates[0] || '', candidates: candidates };
  }

  // -------- Consignee helpers --------
  function bestConsignee(raw) {
    var L = (raw || []).map(function (s) { return String(s || '').trim(); });
    for (var i = 0; i < L.length; i++) {
      if (/^\s*SHIP\s+TO[:]?$/i.test(L[i]) && L[i+1]) {
        var v = L[i+1].replace(/\s{2,}/g, ' ').replace(/[,:;]+$/,'').trim();
        if (v && !/\d/.test(v)) return v;
      }
    }
    var picks = nameCandidatesNearAddress_(raw);
    return (picks && picks[0]) || '';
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
    var BAD = [/^CARICOM\b/i, /^YANWEN\b/i, /^YW\b/i];
    return Array.from(set).filter(function (x) { return !BAD.some(function(rx){return rx.test(x);}); }).slice(0, 6);
  }

  // -------- Caricom Ref (engine-specific) --------
  function pickCaricomRef(raw) {
    var L = (raw || []).map(function (s) { return String(s || ''); });

    var RX = /\b([A-Z]{1,3}\d{3,8})\b/g;
    var BAD_PREFIX = /^(?:YW|YWMIA|1Z|92|93|94|95|T[8B]A|WO|PO|CAD|TRX)$/i;
    var BAD_TOKEN  = /^(?:MIAM|MIA01|FL|GRND|RD|ECO|EXP|USPS|FEDEX|UPS|LASERSHIP|GOFO|BOFO)$/i;

    function score(i) {
      var line = L[i] || '';
      var s = 0;
      if (/^\s*(?:CUST\s*)?REF\b/i.test(line)) s += 100;
      if (/CARICOM/i.test(line))               s += 90;
      if (/\b\d+\s+OF\s+\d+\b/i.test(line))    s += 70;
      return s;
    }

    var best = '', bestScore = -1;
    for (var i = 0; i < L.length; i++) {
      var line = L[i];
      var m; RX.lastIndex = 0;
      while ((m = RX.exec(line))) {
        var tok = (m[1] || '').toUpperCase();
        if (!/^[A-Z]{1,3}\d{3,8}$/.test(tok)) continue;
        if (BAD_PREFIX.test(tok) || BAD_TOKEN.test(tok)) continue;
        if (/^(?:\d{9,}|[A-Z]{2}\d{9,}|[A-Z]{1,3}\d{9,})$/.test(tok)) continue;
        var sc = score(i);
        if (sc > bestScore) { best = tok; bestScore = sc; }
      }
    }
    return best;
  }

  // -------- Post-filter lines (normalize / keep useful cues) --------
  function postFilter(linesClean, selected, rawLines) {
    var chosen = String(selected || '');
    var out = [];

    (linesClean || []).forEach(function (s0) {
      var s = String(s0 || '').trim();
      if (!s) return;

      if (/\bYANWEN\b/i.test(s))         { out.push('YANWEN'); return; }
      if (/^SHIP\s+TO\b/i.test(s))       { out.push(s); return; }
      if (/^(?:CUST\s*)?REF\b/i.test(s)) { out.push('REF'); return; }
      if (chosen && s.replace(/\s+/g,'').indexOf(chosen) >= 0) { out.push(chosen); return; }

      out.push(s);
    });

    return mergeParcelTriplets_(out).filter(Boolean);
  }

  // -------- Process --------
  function process(rawLines) {
    var tinfo  = pickTracking(rawLines);
    var parsed = normalizeTrackingInLines_(cleanRawLines_(rawLines));
    parsed     = postFilter(parsed, tinfo.tracking, rawLines);

    // engine-scoped caricom ref (lets UI prefer this)
    var cref = pickCaricomRef(rawLines);

    return {
      cleanedLines: parsed,
      tracking: tinfo.tracking,
      carrierGuess: 'YANWEN',
      trackingCandidates: tinfo.candidates || [],
      nameSuggestions: nameSuggestions(rawLines),
      bestConsignee: bestConsignee(rawLines),
      caricomRef: cref || ''
    };
  }

  return { detect, process };
})();