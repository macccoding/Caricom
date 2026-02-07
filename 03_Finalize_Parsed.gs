/** 03_Finalize_Parsed.gs
 *  One place to attach cross-engine fields after the engine runs
 *  - Sets out.ref using refValueFromRaw_
 *  - Optionally injects "CREF/REF" + value into cleanedLines for UI
 */

/** 03_Finalize_Parsed.gs
 * Ensures `out.ref` is set; adds a single visible CREF/REF pair to cleanedLines once.
 */
function finalizeParsed_(out, rawLines) {
  out = out || {};
  rawLines = rawLines || [];

  // 1) Normalize and set ref
  var ref = (out.ref || refValueFromRaw_(rawLines) || '').toString().trim().toUpperCase();
  if (ref) {
    out.ref = ref;
    // Back-compat for clients that still read caricomRef
    if (!out.caricomRef) out.caricomRef = ref;
  }

  // 2) (Optional) Surface CREF/REF in cleanedLines exactly once for UI
  try {
    var lines = Array.isArray(out.cleanedLines) ? out.cleanedLines.slice() : [];

    // Do we already show a ref value somewhere?
    var hasRefValue = ref && lines.some(function (s) {
      return String(s || '').trim().toUpperCase() === ref;
    });

    // Do we already have a header line like CREF / REF / REF NO / REF# ?
    var hasRefHeader = lines.some(function (s) {
      return /^(?:C\s*REF|CREF|CARICOM\s*REF|REF(?:\s*(?:NO|#))?)$/i.test(String(s || ''));
    });

    if (ref && (!hasRefHeader || !hasRefValue)) {
      var rawHasCREF = rawLines.some(function (s) { return /\bCREF\b/i.test(String(s || '')); });
      var label = rawHasCREF ? 'CREF' : 'REF';
      // Insert as a pair at the top (what your client extractor expects)
      lines.unshift(ref);
      lines.unshift(label);
      out.cleanedLines = lines;
    }
  } catch (e) {
    // non-fatal
  }

  return out;
}