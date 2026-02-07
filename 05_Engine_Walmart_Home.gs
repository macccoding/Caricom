  /** 05_Engine_Walmart_Home.gs */

  var Engines = Engines || {};
    /**  ======================================================================== *
   *                           WALMART HOME ENGINE (fixed)
   *  Cues:
   *   - 15-digit tracking starting with 20 (strict): 20xxxxxxxxxxxxxxx
   *   - “IN HOME” or any “Trip:xxxx” line (e.g., GMD Trip:4615)
   *   - “PEEL HERE” sticker text (noise to drop)
   *   - Initial-dot name (e.g., "P. STEVE TRIP", "V. BOLTON/ZEX")
   *   - Optional: "W+" / "Walmart" strings if present (not required)
   * ======================================================================== */
  Engines.WALMART_HOME = (function () {

    // --- robust 15-digit 20… finder (no \b dependance) ---
    function find2000x15(compact) {
      // compact is text with spaces/dashes removed
      const re = /20\d{13}/g;
      let m;
      while ((m = re.exec(compact))) {
        const start = m.index;
        const end = start + m[0].length;
        const prev = start > 0 ? compact[start - 1] : '';
        const next = end < compact.length ? compact[end] : '';
        const prevIsDigit = prev >= '0' && prev <= '9';
        const nextIsDigit = next >= '0' && next <= '9';
        if (!prevIsDigit && !nextIsDigit) return m[0]; // truly bounded 15-digit token
      }
      return '';
    }

    // ===== WALMART HOME: detect (REPLACE THIS FUNCTION ONLY) =====
  function detect(raw){
    const joined  = (raw || []).join(' ');
    const upper   = joined.toUpperCase();
    const compact = joined.replace(/[\s-]/g, '');

    // early outs for other carriers
    if (/\bUPS\b/i.test(joined) || /[I1][Z2][0-9A-Z]/i.test(joined)) return false; // include 12…
    if (/\bFEDE?X\b/i.test(joined)) return false;
    if (/USPS|U\.?S\.?\s*POSTAGE|UNITED\s+STATES\s+POSTAL/i.test(joined)) return false;

    const token15   = find2000x15(compact);
    const hasTrip   = /\bIN\s*HOME\b/i.test(joined) || /\bTRIP\s*:\s*\w+/i.test(joined);
    const hasPeel   = /\bPEEL\s+HERE\b/i.test(joined) || /\bL\s+HERE\b/i.test(joined);
    const hasWPlus  = /\bW\+\b/.test(upper) || /WALMART\s*PLUS/i.test(upper) || /PLUS\.COM/i.test(upper);
    const hasInitNm = /(?:^|\s)[A-Z]\.\s*[A-Z][A-Z'\-]{2,}(?:\s+[A-Z][A-Z'\-]{2,})?/i.test(upper);

    if (token15 && (hasTrip || hasPeel || hasWPlus || hasInitNm)) return true;
    if (hasInitNm && hasTrip && /\d{15}/.test(compact)) return true;
    return false;
  }

    function pickTracking(raw){
      const compact = (raw || []).join(' ').replace(/[\s-]/g, '');
      const main = find2000x15(compact);
      if (main) return { tracking: main, candidates: [main] };

      // fallback: any 15-digit (but still prefer those starting 20…)
      const all15 = Array.from(compact.matchAll(/\d{15}/g)).map(m => m[0]);
      const cands = Array.from(new Set(all15));
      cands.sort((a,b) => {
        const pa = a.startsWith('20') ? 1 : 0;
        const pb = b.startsWith('20') ? 1 : 0;
        return pb - pa; // prefer 20…
      });
      return { tracking: cands[0] || '', candidates: cands };
    }

    // extract initial-dot names; clean “- Consignee”, and “/ZEX(P)”
    function nameSuggestions(raw){
      const set = new Set();
      (raw || []).forEach(line => {
        let s = String(line || '')
          .replace(/\s*-\s*Consignee\b/i, '')
          .replace(/\/ZEX(?:P)?\b/i, '')
          .trim();

        const rx = /(^|\s)([A-Z])\.\s*([A-Z][A-Za-z'\-]{2,})(?:\s+([A-Z][A-Za-z'\-]{2,}))?/g;
        let m;
        while ((m = rx.exec(s))) {
          const full = [m[2].toUpperCase() + '.', m[3], m[4] || ''].join(' ').trim();
          set.add(full);
          if (m[4]) set.add(`${m[3]} ${m[4]}`); // also “First Last”
        }
      });
      return Array.from(set).slice(0, 6);
    }

    function postFilter(linesClean, chosen, raw){
      const out = [];
      const refVal = refValueFromRaw_(raw || []);

      for (let s of (linesClean || [])) {
        s = String(s || '').trim();
        if (!s) continue;

        // drop sticker noise
        if (/PEEL\s+HERE/i.test(s) || /^L\s+HERE\b/i.test(s)) continue;
        if (/^[\u2610\u2611\u2705☑✅]$/.test(s)) continue;

        // keep cues
        if (/\bW\+\b/.test(s)) { out.push('W+'); continue; }
        if (/\bIN\s*HOME\b/i.test(s) || /\bTRIP\s*:\s*\w+/i.test(s)) { out.push(s); continue; }

        // normalize name line
        if (/^[A-Z]\.\s*[A-Z]/.test(s)) {
          s = s.replace(/\s*-\s*Consignee\b/i,'').replace(/\/ZEX(?:P)?\b/i,'').trim();
          out.push(s);
          continue;
        }

        // collapse tracking to chosen
        if (chosen && s.replace(/\s+/g, '').includes(chosen)) { out.push(chosen); continue; }

        // typical keepers
        if (/^\d+\s+OF\s+\d+$/i.test(s)) { out.push(s.toUpperCase()); continue; } // parcel count
        if (/(LB|LBS|KG)\b/i.test(s)) { out.push(s); continue; }                   // weight
        if (/\b\d{1,2}[-/](JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)(?:[-/]\d{2,4})?\b/i.test(s)) { out.push(s); continue; } // 24-Jul, etc.

        if (/^REF$/i.test(s)) { out.push('REF'); if (refVal) out.push(refVal); continue; }

        // harmless leftovers (e.g., “AMBIENT”, times) pass through
        out.push(s);
      }
      return mergeParcelTriplets_(out).filter(Boolean);
    }

    function process(rawLines){
      const t = pickTracking(rawLines);
    
      let parsed = normalizeTrackingInLines_(cleanRawLines_(rawLines));
      parsed = postFilter(parsed, t.tracking, rawLines);


      const names = nameSuggestions(rawLines);
      return {
        cleanedLines: parsed,
        tracking: t.tracking,
        carrierGuess: 'WALMART HOME',
        trackingCandidates: t.candidates || [],
        nameSuggestions: names,
        bestConsignee: names[0] || ''
      };
    }

    return { detect, process };
  })();
  /**  ======================================================================== *
   *                           END WALMART HOME ENGINE (focused)
   * ======================================================================== */

