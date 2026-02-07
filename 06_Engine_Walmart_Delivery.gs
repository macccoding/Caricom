/**  06_Engine_Walmart_Delivery.gs */

// Create/reuse a global namespace that's safe across files
var Engines = Engines || {};

/**  ======================================================================== *
 *                           WALMART DELIVERY ENGINE (v2)
 * ======================================================================== */
Engines.WALMART_DELIVERY = (function () {

  // ===== WALMART DELIVERY: detect (REPLACE THIS FUNCTION ONLY) =====
  function detect(raw) {
    const j = (raw || []).join(' ').toUpperCase();

    // Avoid obvious other carriers
    if (/\bUPS\b/.test(j) || /[I1][Z2][0-9A-Z]/.test(j)) return false; // treat 12… as UPS
    if (/\bFEDE?X\b/.test(j)) return false;
    if (/(?:^|[^0-9])(92|93|94|95)\d{18,20}(?!\d)/.test(j.replace(/[\s-]/g,''))) return false; // USPS eVS

    const hasWalmart = /\bWALMART(?:\.COM)?\b/.test(j);
    const hasReturn  = /\bRETURN\S*\s+TO\b|\bRETURNS\b/.test(j);
    const hasWaco    = /\bWACO\s*TX\b/.test(j);
    const hasRC      = /\bRC\s*\d{3,6}\b/.test(j);
    const hasCorp    = /\bCORPORATION\s+PKWY\b/.test(j);
    const hasShipTo  = /\bSHIP\s*TO\b/.test(j);
    const hasShipment= /\bSHIPMENT\s+\d+\s+OF\s+\d+\b/.test(j);

    const signals = [hasReturn, hasWaco, hasRC, hasCorp, hasShipTo, hasShipment]
      .reduce((a,b)=>a+(b?1:0),0);
    return hasWalmart && signals >= 2;
  }

  // Prefer long digits near SSS/SSCC/Barcode; avoid ORDER/PO numbers
  function pickTracking(raw){
    const lines = (raw || []).map(s => String(s||''));
    const hits = new Map(); // code -> {prio, idx, len}
    const compact = s => s.replace(/[\s-]/g,'');
    const isBadContext = s => /ORDER|PO\b/i.test(s);

    function add(code, prio, idx, context){
      if (!code) return;
      const c = compact(code);
      // Reject UPS/USPS forms
      if (/^1Z[0-9A-Z]{16}$/i.test(c)) return;
      if (/^(?:92|93|94|95)\d{18,20}$/.test(c)) return;
      // Long continuous digits (16–22 typical)
      const m = c.match(/\d{16,22}/);
      if (!m) return;
      // Avoid ORDER/PO lines unless also right under SSS
      if (context && isBadContext(context) && prio > 1) return;

      const val = m[0];
      const cur = hits.get(val);
      if (!cur || prio < cur.prio) hits.set(val, { prio, idx, len: val.length });
    }

    for (let i=0;i<lines.length;i++){
      const s = lines[i];
      // A) SSS / SSCC / Barcode zone → highest priority
      if (/\bSSS\b|\bSSCC\b|\bBARCODE\b/i.test(s)){
        for (let k=i; k<Math.min(i+4, lines.length); k++){
          (lines[k].match(/\b[0-9][0-9\-\s]{12,28}[0-9]\b/g)||[]).forEach(x=>add(x,1,k,lines[k]));
        }
      }
    }
    // B) Next: generic long digit runs
    for (let i=0;i<lines.length;i++){
      (lines[i].match(/\b[0-9][0-9\-\s]{12,28}[0-9]\b/g)||[]).forEach(x=>add(x,3,i,lines[i]));
    }

    const cands = Array.from(hits.keys());
    cands.sort((a,b)=>{
      const A = hits.get(a), B = hits.get(b);
      if (A.prio !== B.prio) return A.prio - B.prio;
      if (A.len !== B.len)   return B.len - A.len;   // prefer longer
      return A.idx - B.idx;                          // earlier
    });

    return { tracking: cands[0] || '', candidates: cands };
  }

  // “SHIP TO:” → value (same line after colon OR next line)
  function bestConsignee(raw){
    const L = (raw||[]).map(s=>String(s||'').trim());

    for (let i=0;i<L.length;i++){
      let s = L[i];

      // Case A: "SHIP TO: something"
      let m = s.match(/^\s*SHIP\s*TO\s*:\s*(.+)\s*$/i);
      if (m) {
        const cand = m[1].replace(/[,\s]+$/,'').trim();
        if (looksHuman_(cand)) return cand;
        // if it's "Walmart" or noise, look ahead a couple of lines for a name
        for (let k = i+1; k <= i+3 && k < L.length; k++) {
          const nxt = L[k].trim();
          if (looksHuman_(nxt)) return nxt;
        }
        continue;
      }

      // Case B: "SHIP TO:" on its own line → next few lines
      if (/^\s*SHIP\s*TO\s*:?\s*$/i.test(s)) {
        for (let k = i+1; k <= i+3 && k < L.length; k++) {
          const nxt = L[k].trim();
          if (looksHuman_(nxt)) return nxt;
        }
      }
    }
    return '';
  }

  function nameSuggestions(raw){
    const set = new Set();

    const best = bestConsignee(raw);
    if (best) set.add(best);

    (raw||[]).forEach(line=>{
      const s = String(line||'').trim();
      let m = s.match(/^\s*SHIP\s*TO\s*:\s*(.+)\s*$/i);
      if (m) {
        const val = m[1].replace(/[,\s]+$/,'').trim();
        if (looksHuman_(val)) set.add(val);
      }
    });

    // nearby-address names
    nameCandidatesNearAddress_(raw).forEach(n => { if (looksHuman_(n)) set.add(n); });

    return Array.from(set).slice(0,6);
  }

  // RETURNS/WALMART.COM + Waco, TX address
  function parseShipper_(raw){
    const L = (raw||[]).map(s=>String(s||'').trim());
    const idxRet = L.findIndex(s => /\bRETURN\S*\s*TO\b/i.test(s) || /^RETURNS$/i.test(s));
    const idxWmc = L.findIndex(s => /\bWALMART\.?COM\b/i.test(s));
    const idxStart = idxRet >= 0 ? idxRet : (idxWmc >= 0 ? Math.max(0, idxWmc-1) : -1);
    if (idxStart < 0) return { name:'', address:'' };

    // Window until “PACKAGE ATTRIBUTES” or “SHIP TO”
    let end = L.length;
    const stopIdx = L.findIndex((s,i) => i>idxStart && (/\bPACKAGE\s+ATTRIBUTES\b/i.test(s) || /^\s*SHIP\s*TO\b/i.test(s)));
    if (stopIdx > idxStart) end = stopIdx;

    const win = L.slice(idxStart, Math.min(end, idxStart+10));
    const nameBits = [];
    if (win.some(s => /^RETURNS$/i.test(s))) nameBits.push('RETURNS');
    if (win.some(s => /\bWALMART\.?COM\b/i.test(s))) nameBits.push('WALMART.COM');

    // Address lines we care about
    const addrParts = [];
    win.forEach(s=>{
      if (/RC\s*\d{3,6}/i.test(s)) addrParts.push(s);
      else if (/CORPORATION\s+PKWY/i.test(s)) addrParts.push(s);
      else if (/\bWACO\s*TX\b/i.test(s)) addrParts.push(s);
      else if (/\bUS\b/i.test(s) && !/RETURN/i.test(s)) addrParts.push(s);
    });

    const name = nameBits.length ? (nameBits.join(' ') + ' (WALMART)') : 'WALMART.COM RETURNS';
    const address = addrParts.join(', ');
    return { name, address };
  }

  // LENGTH/WIDTH/HEIGHT (inches)
  function parseDims_(raw){
    const L = (raw||[]).map(s=>String(s||'').toUpperCase());
    let len='', wid='', hgt='';
    for (const s of L){
      let m = s.match(/\bL(?:ENGTH)?\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*(?:IN|INCH|")?\b/i);
      if (m) len = m[1];
      m = s.match(/\bW(?:IDTH)?\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*(?:IN|INCH|")?\b/i);
      if (m) wid = m[1];
      m = s.match(/\bH(?:EIGHT)?\s*[:\-]?\s*(\d+(?:\.\d+)?)\s*(?:IN|INCH|")?\b/i);
      if (m) hgt = m[1];
    }
    return { lengthIn: len, widthIn: wid, heightIn: hgt };
  }

  // Normalize weight (first LB/LBS/KG line wins)
  function parseWeight_(raw){
    for (const s of (raw||[])){
      const m = String(s||'').match(/(\d+(?:\.\d+)?)\s*(LB|LBS|KG)\b/i);
      if (m) return (m[1] + ' ' + m[2].toUpperCase());
    }
    return '';
  }

  function looksHuman_(s) {
    const t = String(s || '').trim();
    if (!t) return false;
    if (/^\d/.test(t)) return false;
    if (/^WALMART(?:\.COM)?$/i.test(t)) return false;
    if (/^CARICOM\b/i.test(t)) return false;
    if (/^STORE\b/i.test(t)) return false;
    if (/^PACKAGE\s+ATTRIBUTES\b/i.test(t)) return false;
    if (/^RDC\b/i.test(t)) return false;
    if (/\bOPA[-\s]?LOCKA\b/i.test(t)) return false; // address-ish
    return /[A-Za-z]/.test(t);
  }

  function postFilter(linesClean, chosen, raw){
    const out = [];
    const refVal = refValueFromRaw_(raw||[]);

    for (let s of (linesClean||[])){
      s = String(s||'').trim(); if (!s) continue;

      // Keep "RETURN TO:" / "RETURNS" / "WALMART.COM"
      if (/^RETURN\S*\s+TO\b/i.test(s) || /^RETURNS$/i.test(s)) { out.push(s); continue; }
      if (/\bWALMART(?:\.COM)?\b/i.test(s)) { out.push(s); continue; }

      // Keep address hints
      if (/\bRC\s*\d{3,6}\b/i.test(s)) { out.push(s); continue; }
      if (/\bCORPORATION\s+PKWY\b/i.test(s) || /\bWACO\s*TX\b/i.test(s)) { out.push(s); continue; }

      // Keep section headers we like
      if (/\bPACKAGE\s+ATTRIBUTES\b/i.test(s)) { out.push(s); continue; }
      if (/\bSSS\b|\bSSCC\b|\bBARCODE\b/i.test(s)) { out.push(s); continue; }

      // Preserve SHIP TO:
      if (/^\s*SHIP\s*TO\s*:?\s*$/i.test(s) || /^\s*SHIP\s*TO\s*:\s*\S+/i.test(s)) { out.push('SHIP TO:'); continue; }

      // Shipment count
      if (/\bSHIPMENT\s+\d+\s+OF\s+\d+\b/i.test(s)) { out.push(s.toUpperCase()); continue; }
      if (/^\d+\s+OF\s+\d+$/i.test(s)) { out.push(s.toUpperCase()); continue; }

      // Track: collapse to chosen
      if (chosen && s.replace(/\s+/g,'').includes(chosen)) { out.push(chosen); continue; }

      // REF header → inject value
      if (/^REF$/i.test(s)) { out.push('REF'); if (refVal) out.push(refVal); continue; }

      // Weight / Date / DIMS lines keep verbatim
      if (/(LB|LBS|KG)\b/i.test(s)) { out.push(s); continue; }
      if (/\b\d{2}\/\d{2}(?:\/\d{2,4})?\b/.test(s) ||
          /\b\d{1,2}(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\b/i.test(s)) { out.push(s); continue; }
      if (/\b(L(?:ENGTH)?|W(?:IDTH)?|H(?:EIGHT)?)\s*[:\-]?\s*\d+(?:\.\d+)?\s*(?:IN|INCH|")?\b/i.test(s)) { out.push(s); continue; }

      // Branding is fine to keep
      if (/^CARICOM\b/i.test(s) || /^Walmart\b/i.test(s)) { out.push(s); continue; }

      out.push(s);
    }
    return mergeParcelTriplets_(out).filter(Boolean);
  }

  function process(rawLines){
    const t = pickTracking(rawLines);

    const ship   = parseShipper_(rawLines);
    const dims   = parseDims_(rawLines);
    const weight = parseWeight_(rawLines);

    let parsed = normalizeTrackingInLines_(cleanRawLines_(rawLines));
    parsed = postFilter(parsed, t.tracking, rawLines);

    return {
      cleanedLines: parsed,
      tracking: t.tracking,
      carrierGuess: 'WALMART DELIVERY',
      trackingCandidates: t.candidates || [],
      nameSuggestions: nameSuggestions(rawLines),
      bestConsignee: bestConsignee(rawLines),
      shipperName: ship.name,
      shipperAddress: ship.address,
      shipperPhone: '',
      lengthIn: dims.lengthIn,
      widthIn:  dims.widthIn,
      heightIn: dims.heightIn,
      weight:   weight
    };
  }

  return { detect, process };
})();

// (Optional legacy alias — only if old code still references WalmartDeliveryEngine)
// var WalmartDeliveryEngine = Engines.WALMART_DELIVERY;