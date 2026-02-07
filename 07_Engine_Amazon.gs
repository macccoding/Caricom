/** 07_Engine_Amazon.gs */

/**  ======================================================================== *
 *                           AMAZON ENGINE (isolated)
 * ======================================================================== */
var Engines = Engines || {};

Engines.AMAZON = (function () {
  // ---- local safe normalizer (uses global _norm if present) ----
  const NORM = (typeof _norm === 'function')
    ? _norm
    : function (s) { return String(s || '').trim().toUpperCase().replace(/\s+/g, ' '); };

  // --- Config specific to Amazon labels ---
  const AMAZON_NOISE   = new Set(['DVB7', '&VB7', 'TPA1', 'MIA1', 'MIA2'].map(NORM));
  const WAREHOUSE_BITS = new Set(['CARICOM FREIGHT', 'CONSOLIDATORS INC'].map(NORM));
  const BRAND_LINE     = 'CARICOM FREIGHT SERVICES';

  // ===== public: detect(raw) =====
  function detect(raw) {
    const joined = (raw || []).join(' ');
    const upper  = joined.toUpperCase();

    const hasTBAish   = /\bT[8B]A[0-9A-Z-]*\b/.test(upper);          // accept T8A or TBA
    const saysAmazon  = /\bAMAZON\b/.test(upper) || /\bPRIME\b/.test(upper);
    const hasHubCodes = /\b(?:DVB7|AZA\d|MIA\d|SAN\d)\b/.test(upper); // common AMZ nodes

    const fedexCues = /\bFEDE?X+\.?\b|\bFEDEX\s+GROUND\b|\bHOME\s+DELIVERY\b|\bTRACK(?:ING)?(?:\s*(?:[I1]D|#|NO\.?))?\b|\bTR[ KXA-Z]#?\b|\b(?:MPS|MSTR|METR)\b/i
      .test(joined);
    const upsCues   = /\bUPS\b|\b[I1]Z[0-9A-Z\-\s]{12,}/i.test(joined);
    const uspsCues  = /\bUSPS\b|U\.?S\.?\s*POSTAGE|UNITED\s+STATES\s+POSTAL/i.test(joined);

    if (hasTBAish) return true;
    if ((saysAmazon || hasHubCodes) && !fedexCues && !upsCues && !uspsCues) return true;
    return false;
  }

  // ===== public: process(raw) =====
  function process(rawLines) {
    const trackingInfo = detectTrackingAmazon_(rawLines);
    const chosen = trackingInfo.tracking;

    let parsed = cleanRawLines_(rawLines);
    parsed = normalizeTrackingInLines_(parsed);
    parsed = postFilterAmazon_(parsed, chosen, rawLines);
    const nameSuggestions = nameCandidatesNearAddress_(rawLines);

    return {
      cleanedLines: parsed,
      tracking: chosen,
      carrierGuess: chosen ? 'AMAZON' : 'Unknown',
      trackingCandidates: trackingInfo.candidates || [],
      nameSuggestions
    };
  }

  // ===== helpers (scoped to Amazon engine) =====
  function detectTrackingAmazon_(raw) {
    const tba = stitchTBAFromRaw_(raw);
    const set = new Set();
    if (tba) set.add(tba);

    const rxUPS  = /\b1Z[0-9A-Z]{16}\b/i;
    const rxUSPS = /\b(94|92|93|95)\d{20,22}\b/;
    const rxAMZ  = /\bT[8B]A[0-9A-Z]+\b/i; // accept T8A inline too
    const rxLong = /(?:\b\d[ -]?){12,24}\d\b/;

    for (const line of (raw || [])) {
      [rxUPS, rxUSPS, rxAMZ, rxLong].forEach(rx => {
        const hits = String(line).match(rx);
        if (!hits) return;
        hits.forEach(h => {
          let val = h.replace(/[ -]/g, '');
          if (/^T8A/i.test(val)) val = 'TBA' + val.slice(3); // normalize T8A→TBA
          set.add(val);
        });
      });
    }

    const arr = Array.from(set);
    arr.sort((a, b) => {
      const sa = a.startsWith('TBA') ? (a === tba ? 2 : 1) : 0;
      const sb = b.startsWith('TBA') ? (b === tba ? 2 : 1) : 0;
      return sb - sa || b.length - a.length;
    });

    return { tracking: arr[0] || '', candidates: arr };
  }

  function stitchTBAFromRaw_(raw) {
    const toks = (raw || []).join(' ').split(/\s+/).filter(Boolean);
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i];

      if (/^T[8B]A$/i.test(t) && i + 1 < toks.length && /^[0-9]/.test(toks[i + 1])) {
        let digits = '', j = i + 1;
        while (j < toks.length && /^[0-9-]+$/.test(toks[j])) { digits += toks[j].replace(/-/g, ''); j++; }
        if (digits.length >= 8) return 'TBA' + digits;
      }

      const m = t.match(/^T[8B]A([0-9][0-9-]*)$/i);
      if (m) {
        let digits = m[1].replace(/-/g, ''), j = i + 1;
        while (j < toks.length && /^[0-9-]+$/.test(toks[j])) { digits += toks[j].replace(/-/g, ''); j++; }
        if (digits.length >= 8) return 'TBA' + digits;
      }
    }
    return '';
  }

  function postFilterAmazon_(linesClean, selectedTracking, rawLines) {
    const chosen = String(selectedTracking || '');
    const out = [];
    const refVal = refValueFromRaw_(rawLines || []);

    for (let i = 0; i < linesClean.length; i++) {
      let s = String(linesClean[i] || '').trim();
      if (!s) continue;
      const n = NORM(s);   // <-- use local normalizer

      if (AMAZON_NOISE.has(n)) continue;
      if (WAREHOUSE_BITS.has(n)) continue;

      const mt = s.match(/\bTBA([0-9A-Z]+)\b/i);
      if (mt && chosen && ('TBA' + mt[1]) !== chosen && chosen.startsWith('TBA' + mt[1])) continue;

      if (/^REF$/i.test(s)) { out.push('REF'); if (refVal) out.push(refVal); continue; }
      if (/^\d+\s+OF\s+\d+$/i.test(s)) { out.push(s.toUpperCase()); continue; }
      if (s.toUpperCase() === BRAND_LINE) { out.push(BRAND_LINE); continue; }
      if (/^TBA[0-9A-Z]+$/i.test(s)) { out.push(s); continue; }
      if (/(\d+(?:\.\d+)?)\s*(LB|LBS|KG)\b/i.test(s)) { out.push(s); continue; }
      if (/\b\d{2}\/\d{2}(?:\/\d{2,4})?\b/.test(s)) { out.push(s); continue; }
      if (/\bCYCLE\b/i.test(s)) { out.push(s); continue; }

      const letters = s.replace(/[^A-Za-z]/g, '');
      if (letters && !/[AEIOU]/i.test(letters)) continue;

      out.push(s);
    }

    return mergeParcelTriplets_(out).filter(Boolean);
  }

  return { detect, process };
})();