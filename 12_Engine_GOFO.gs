/** 12_Engine_GOFO.gs  */

var Engines = Engines || {};

Engines.GOFO = (function () {
  // ---------------- Detect ----------------
  function detect(raw) {
    var joined  = (raw || []).join(' ');
    var compact = joined.replace(/[\s-]/g, '').toUpperCase();

    // Brand cues
    if (/\bGOFO\b/i.test(joined)) return true;
    if (/GOFO\s*EXPRESS/i.test(joined)) return true;
    if (/https?:\/\/\s*gofo/i.test(joined)) return true;

    // Tight tracking shapes
    if (/GFUS\d{12,20}/.test(compact)) return true;
    if (/GF[A-Z]{1,4}\d{12,20}/.test(compact)) return true;
    if (/GF\d{12,20}/.test(compact)) return true;

    return false;
  }

  // ---------------- Tracking picker ----------------
  function pickTracking(raw) {
    var L = (raw || []).map(String);
    var seen = new Map(); // code -> { prio, idx }

    function canon(x){ return String(x||'').replace(/[\s-]/g,'').toUpperCase(); }
    function isGofo(t){
      if (/^1Z[0-9A-Z]{16}$/.test(t)) return false;                   // UPS
      if (/^(?:92|93|94|95)\d{20,22}$/.test(t)) return false;         // USPS eVS
      if (/^T[8B]A[0-9A-Z]+$/.test(t)) return false;                  // Amazon
      return (/^GFUS\d{12,20}$/.test(t) ||
              /^GF[A-Z]{1,4}\d{12,20}$/.test(t) ||
              /^GF\d{12,20}$/.test(t));
    }
    function add(code, prio, idx){
      var t = canon(code);
      if (!isGofo(t)) return;
      var cur = seen.get(t);
      if (!cur || prio < cur.prio) seen.set(t, {prio:prio, idx:idx});
    }

    var hasBrand = /\bGOFO\b/i.test(L.join(' ')) || /GOFO\s*EXPRESS/i.test(L.join(' '));

    for (var i=0;i<L.length;i++){
      var s = L[i];

      // A) explicit "Tracking … GF…"
      var m = s.match(/\bTRACK(?:ING)?(?:\s*(?:ID|#|NO\.?))?\s*[:#-]?\s*([Gg][Ff][Uu]?[Ss]?[A-Z]{0,3}[\s-]*\d[\d\s-]{11,})/);
      if (m) add(m[1], 1, i);

      // B) GFUS + digits
      (s.match(/\bGF\s*US[\s-]*\d[\d\s-]{11,}\b/gi)||[]).forEach(function(h){ add(h, 2, i); });

      // C) GF + region + digits
      (s.match(/\bGF[A-Z]{1,4}[\s-]*\d[\d\s-]{11,}\b/gi)||[]).forEach(function(h){ add(h, 3, i); });

      // D) plain GF + digits
      (s.match(/\bGF[\s-]*\d[\d\s-]{11,}\b/gi)||[]).forEach(function(h){ add(h, hasBrand?3:4, i); });
    }

    var cands = Array.from(seen.keys());
    cands.sort(function(a,b){
      var A=seen.get(a), B=seen.get(b);
      if (A.prio!==B.prio) return A.prio-B.prio;
      if (a.length!==b.length) return b.length-a.length;
      return A.idx-B.idx;
    });
    return { tracking: cands[0]||'', candidates: cands };
  }

  // --- Weight (accepts "WEIGH 195", "Weight: 6.949 oz", etc.)
function pickWeight(raw){
  var L = (raw||[]).map(String);
  for (var i=0;i<L.length;i++){
    var s=L[i];
    var m = s.match(/\bWEI?G?H(?:T)?\b[^0-9]*([0-9]+(?:\.[0-9]+)?)\s*(LBS?|LB|OZ|KG)?/i);
    if (m){
      var v = m[1], u = (m[2]||'').toUpperCase();
      if (!u){
        var look = (L[i+1]||'') + ' ' + (L[i].split(m[1])[1]||'');
        var um = look.match(/\b(LBS?|LB|OZ|KG)\b/i);
        if (um) u = um[1].toUpperCase();
      }
      return u ? (v+' '+u) : v;
    }
  }
  return '';
}

// --- Shipper (fallback to first line after SHIP FROM as "name"; include WEIGH line in address)
function pickShipper(raw){
  var L = (raw||[]).map(String);
  var iStart = -1;
  for (var i=0;i<L.length;i++){
    if (/^\s*SHIP\s*FROM[:]?/i.test(L[i])) { iStart = i; break; }
  }
  if (iStart < 0) return { name:'', address:'', phone:'' };

  var stopRx = /^\s*(SHIP\s*TO|TRACK|REF|NOTE|WEI?G?H(?:T)?|CUST\s*REF|CARICOM|1\s+OF)\b/i;
  var win = [];
  for (var j=iStart+1; j<Math.min(L.length, iStart+8); j++){
    var line = (L[j]||'').trim();
    if (!line) continue;
    if (stopRx.test(line)) break;
    win.push(line);
  }

  var phone = '', phoneRx = /(?:\+?1?[\s\-\.]?)?(?:\(?\d{3}\)?[\s\-\.]?\d{3}[\s\-\.]?\d{4}|\d{10,11})/;
  for (var k=0;k<win.length;k++){ var m=win[k].match(phoneRx); if (m){ phone=m[0]; break; } }

  var name = '';
  for (var k2=0;k2<win.length;k2++){
    var ln = win[k2];
    if (/[A-Za-z]/.test(ln) && !/^\d/.test(ln)) { name = ln.replace(/[,:;]+$/,''); break; }
  }
  if (!name) name = win[0] || ''; // fallback to first line after header (even if it’s an address)

  var addr = [];
  for (var k3=0;k3<win.length;k3++){
    var ln2 = win[k3];
    if (/\d/.test(ln2) || /,/.test(ln2) ||
        /[A-Z]{2}\s*\d{5}(?:-\d{4})?/i.test(ln2) ||
        /\bWEI?G?H(?:T)?\b/i.test(ln2)) {
      addr.push(ln2);
    }
  }
  return { name:name, address:addr.slice(0,4).join(', '), phone:phone };
}

// --- Consignee (choose first real name AFTER "SHIP TO", never the header itself)
function bestConsignee(raw){
  var L = (raw||[]).map(function(s){ return String(s||'').trim(); });

  function isNameLine(s){
    if (!s) return false;
    if (/^\s*(?:S|5)?HIP\s*(?:T|7|1O|10)\s*:?\s*$/i.test(s)) return false; // "SHIP TO" header
    if (/^(?:GF|GFUS|1LS|UUS|YWMIA|1Z|T[8B]A)\b/i.test(s)) return false;   // tracking-ish
    if (/\b(MIA01|FL|USA|UNITED\s+STATES|CARICOM|GROUND|EXPRESS|GOFO)\b/i.test(s)) return false;
    if (/^\d{5}(?:-\d{4})?$/.test(s)) return false;
    if (/\d/.test(s) && !/[A-Za-z]/.test(s)) return false;
    return /[A-Za-z]/.test(s);
  }

  for (var i=0;i<L.length;i++){
    if (/^\s*(?:S|5)?HIP\s*(?:T|7|1O|10)\s*:?\s*$/i.test(L[i])) {
      for (var j=i+1; j<=i+3 && j<L.length; j++){
        var cand = (L[j]||'').trim();
        if (isNameLine(cand)) return cand.replace(/[,:;]+$/,'');
      }
    }
  }

  var picks = nameCandidatesNearAddress_(raw) || [];
  picks = picks.filter(function(x){ return !/^\s*SHIP\s*TO\b/i.test(x); });
  return picks[0] || '';
}

// --- Name suggestions (don’t surface the "SHIP TO" header)
function nameSuggestions(raw){
  var s = new Set();
  var best = bestConsignee(raw); if (best) s.add(best);

  (raw||[]).forEach(function(line){
    var m = String(line||'').match(/^\s*(?:S|5)?HIP\s*(?:T|7|1O|10)\s*:\s*(.+?)\s*$/i);
    if (m && m[1]) s.add(m[1].trim());
  });

  nameCandidatesNearAddress_(raw).forEach(function(x){
    if (x && !/^\s*SHIP\s*TO\b/i.test(x)) s.add(x);
  });

  return Array.from(s).filter(function(x){ return !/^\s*SHIP\s*TO\b/i.test(x); }).slice(0,6);
}

  // ---------------- CARICOM ref (engine-specific pass) ----------------
  function pickCaricomRef(raw){
    var L = (raw||[]).map(String);
    var RX = /\b([A-Z]{1,3}\d{3,8})\b/g;

    function addFromText(text){ // returns first acceptable token found
      var m; RX.lastIndex = 0;
      while ((m = RX.exec(text))){
        var tok = (m[1]||'').toUpperCase();
        // Skip obvious non-refs
        if (/^(?:GF|GFUS|1Z|92|93|94|95|T[8B]A)$/i.test(tok)) continue;
        if (/^(?:MIAM|MIA01|FL|GRND|RD|ECO|EXP|HOME|GROUND|USPS|FEDEX|UPS|LASERSHIP|GOFO|BOFO)$/i.test(tok)) continue;
        if (/^(?:\d{9,}|[A-Z]{2}\d{9,}|[A-Z]{1,3}\d{9,})$/.test(tok)) continue;
        return tok;
      }
      return '';
    }

    // A) Same-line: “REF NO EL311106”, “REF: EW311117”
    for (var i=0;i<L.length;i++){
      if (/^\s*(?:CUST\s*)?REF\b/i.test(L[i])) {
        var cand = addFromText(L[i]);
        if (cand) return cand;
        // B) Nearby lines (next few)
        var win = L.slice(i+1, i+6).join(' ');
        cand = addFromText(win);
        if (cand) return cand;
      }
    }

    // C) Near “CARICOM…” or “1 OF …”
    for (var j=0;j<L.length;j++){
      if (/CARICOM/i.test(L[j]) || /\b\d+\s+OF\s+\d+\b/i.test(L[j])) {
        var c2 = addFromText(L[j]);
        if (c2) return c2;
      }
    }

    // D) Fallback: first acceptable anywhere (helps when code is at very top)
    for (var k=0;k<L.length;k++){
      var c3 = addFromText(L[k]);
      if (c3) return c3;
    }
    return '';
  }

  // ---------------- Tidy ----------------
  function postFilter(linesClean, chosen) {
    var out = [];
    var chosenCanon = String(chosen||'');

    (linesClean||[]).forEach(function(t0){
      var t = String(t0||'').trim(); if (!t) return;

      if (/\bGOFO\b/i.test(t) || /GOFO\s*EXPRESS/i.test(t)) { out.push('GOFO'); return; }
      if (/^(?:CUST\s*)?REF\b/i.test(t)) { out.push(t); return; } // keep entire REF line (don’t collapse)
      if (chosenCanon && t.replace(/\s+/g,'').toUpperCase().indexOf(chosenCanon)>=0) { out.push(chosenCanon); return; }

      out.push(t);
    });

    return mergeParcelTriplets_(out).filter(Boolean);
  }

  // ---------------- Process ----------------
  function process(rawLines) {
    var tinfo   = pickTracking(rawLines);
    var parsed  = normalizeTrackingInLines_(cleanRawLines_(rawLines));
    parsed      = postFilter(parsed, tinfo.tracking);

    var shipper = pickShipper(rawLines);
    var weight  = pickWeight(rawLines);

    // Prefer engine-specific CARICOM; if missing, let global helper try too
    var caricom = pickCaricomRef(rawLines);
    if (!caricom && CommonDetect && CommonDetect.detectCaricomRef_) {
      caricom = CommonDetect.detectCaricomRef_(rawLines) || '';
    }

    return {
      cleanedLines: parsed,
      tracking: tinfo.tracking,
      carrierGuess: 'GOFO',
      trackingCandidates: tinfo.candidates || [],
      nameSuggestions: nameSuggestions(rawLines),
      bestConsignee: bestConsignee(rawLines),
      shipperName: shipper.name || '',
      shipperAddress: shipper.address || '',
      shipperPhone: shipper.phone || '',
      weight: weight || '',
      caricomRef: caricom || ''
    };
  }

  return { detect: detect, process: process };
})();