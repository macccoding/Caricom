/** 11_Engine_Defaullt.gs */
 /* ======================================================================== *
 *                         DEFAULT / FALLBACK ENGINE
 * ======================================================================== */

var Engines = Engines || {};

Engines.DEFAULT = (function () {
  function detect(_raw) { return true; } // always matches last
  function process(rawLines) {
    const trackingInfo = CommonDetect.detectGenericTracking_(rawLines);
    const parsed = normalizeTrackingInLines_(cleanRawLines_(rawLines));
    const caricom = CommonDetect.detectCaricomRef_(rawLines);
    const nameSuggestions = nameCandidatesNearAddress_(rawLines);
    return {
      cleanedLines: parsed,
      tracking: trackingInfo.tracking,
      carrierGuess: trackingInfo.tracking ? detectType(trackingInfo.tracking) : 'Unknown',
      trackingCandidates: trackingInfo.candidates,
      nameSuggestions,
      caricomRef: caricom
    };
  }
  return { detect, process };
})();
 /**  ======================================================================== *
 *                           END DEFAULT ENGINE (focused)
 * ======================================================================== */