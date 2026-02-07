/** 10_Engine_USPS.gs */

 /**  ======================================================================== *
 *                           USPS ENGINE (focused)
 * ======================================================================== */

var Engines = Engines || {};

Engines.USPS = (function () {
  // ===== USPS ENGINE: detect (REPLACE THIS FUNCTION ONLY) =====
function detect(raw) {
  const j = (raw || []).join(' ');
  if (/\b1[Z2][0-9A-Z\-\s]{12,}\b/i.test(j) || /\bUPS\b/i.test(j)) return false; // UPS
  if (/\bFEDE?X\b/i.test(j)) return false;
  if (/\bTBA[0-9A-Z-]*\b/i.test(j)) return false;

  const hasUSPS =
    /\bUSPS\b/i.test(j) ||
    /\bU\.?S\.?\s*POSTAGE\b/i.test(j) ||
    /\bUNITED\s+STATES\s+POSTAL\s+SERVICE\b/i.test(j) ||
    /\bUSPS\s+TRACK(?:ING)?\b/i.test(j) ||
    /\bPRIORITY\s+MAIL\b/i.test(j) ||
    /\bFIRST[-\s]?CLASS\b/i.test(j) ||
    /\bPARCEL\s+SELECT\b/i.test(j);

  const hasEVS = /\b(92|93|94|95)\d{18,20}\b/.test(j.replace(/[\s-]/g, ''));
  return hasEVS || hasUSPS;
}

  function pickTracking(raw) {
    const lines = (raw || []).map(s => String(s || ''));
    const seen = new Map(); // code -> { prio, idx }
    const compact = s => String(s || '').replace(/[\s-]/g, '');
    const pullUSPS = s => compact(s).match(/(?:92|93|94|95)\d{18,20}/);

    function add(str, prio, idx) {
      const m = pullUSPS(str);
      if (!m) return;
      const code = m[0];
      const cur = seen.get(code);
      if (!cur || prio < cur.prio) seen.set(code, { prio, idx });
    }

    for (let i = 0; i < lines.length; i++) {
      const s = lines[i];

      // A) Explicit "USPS Tracking"
      let m = s.match(/\bUSPS\s+TRACK(?:ING)?(?:\s*(?:NO\.?|#|NUMBER))?\s*[:#]?\s*([0-9\-\s]{8,})/i);
      if (m) add(m[1], 1, i);

      // B) With USPS/service context
      if (/\bUSPS\b|U\.?S\.?\s*POSTAGE|UNITED\s+STATES\s+POSTAL\s+SERVICE|PRIORITY\s+MAIL|FIRST[-\s]?CLASS|PARCEL\s+SELECT/i.test(s)) {
        add(s, 2, i);
      }

      // C) Any long digit run (fallback)
      const all = s.match(/\b[0-9][0-9\-\s]{18,30}[0-9]\b/g) || [];
      all.forEach(hit => add(hit, 3, i));
    }

    if (!seen.size) {
      for (let j = 0; j < lines.length; j++) add(lines[j], 4, j);
    }

    const candidates = Array.from(seen.keys());
    candidates.sort((a, b) => {
      const A = seen.get(a), B = seen.get(b);
      if (A.prio !== B.prio) return A.prio - B.prio;
      return B.length - A.length || A.idx - B.idx; // prefer longer, earlier
    });

    return { tracking: candidates[0] || '', candidates };
  }

  function nameSuggestions(raw) {
    const set = new Set();
    const push = s => { const t = String(s || '').trim(); if (t) set.add(t); };

    (raw || []).forEach(s => {
      let m = String(s || '').match(/^\s*(?:TO|ATTN|C\/O)\s*[:\-]?\s*(.+)$/i);
      if (m && m[1] && !/\d/.test(m[1])) {
        push(m[1].replace(/[,\s]+$/,'').trim());
      }
    });

    nameCandidatesNearAddress_(raw).forEach(push);

    const BAD = [
      /^USPS\b/i, /^UNITED\s+STATES\s+POSTAL/i, /^U\.?S\.?\s*POSTAGE/i,
      /^PRIORITY\b/i, /^FIRST[-\s]?CLASS\b/i, /^PARCEL\s+SELECT\b/i,
      /^TRACK/i, /^ZIP\b/i, /^CARICOM\b/i
    ];
    return Array.from(set).filter(x => !BAD.some(rx => rx.test(x))).slice(0, 6);
  }

  function postFilter(linesClean, selectedTracking, rawLines) {
    const chosen = String(selectedTracking || '');
    const out = [];
    const refVal = refValueFromRaw_(rawLines || []);

    for (let s of (linesClean || [])) {
      s = String(s || '').trim(); if (!s) continue;

      if (/^USPS\b/i.test(s) ||
          /\bPRIORITY\s+MAIL\b/i.test(s) ||
          /\bFIRST[-\s]?CLASS\b/i.test(s) ||
          /\bPARCEL\s+SELECT\b/i.test(s)) { out.push(s); continue; }

      if (/^USPS\s+TRACK/i.test(s) || /^TRACK(?:ING)?/i.test(s)) { out.push(s); continue; }

      if (chosen && s.replace(/\s+/g, '').includes(chosen)) { out.push(chosen); continue; }

      if (/^REF$/i.test(s)) { out.push('REF'); if (refVal) out.push(refVal); continue; }

      if (/(LB|LBS|KG)\b/i.test(s)) { out.push(s); continue; }
      if (/\b\d{2}\/\d{2}(?:\/\d{2,4})?\b/.test(s) ||
          /\b\d{1,2}(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\d{2}\b/i.test(s)) { out.push(s); continue; }
      if (/^\d+\s+OF\s+\d+$/i.test(s)) { out.push(s.toUpperCase()); continue; }

      // Drop boilerplate
      if (/U\.?S\.?\s*POSTAGE\s+PAID/i.test(s)) continue;

      out.push(s);
    }
    return mergeParcelTriplets_(out).filter(Boolean);
  }

  function process(rawLines) {
    const tinfo  = pickTracking(rawLines);
    let parsed   = normalizeTrackingInLines_(cleanRawLines_(rawLines));
    parsed       = postFilter(parsed, tinfo.tracking, rawLines);
    return {
      cleanedLines: parsed,
      tracking: tinfo.tracking,
      carrierGuess: tinfo.tracking ? 'USPS' : 'Unknown',
      trackingCandidates: tinfo.candidates || [],
      nameSuggestions: nameSuggestions(rawLines),
      bestConsignee: ''
    };
  }

  return { detect, process };
})();
/**  ======================================================================== *
 *                           END USPS ENGINE (focused)
 * ======================================================================== */

