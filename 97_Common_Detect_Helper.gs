/**  97_CommonDetect.gs */
// Minimal global helper for generic tracking detection.

var CommonDetect = (typeof CommonDetect === 'object' && CommonDetect) || {};

/**
 * Pulls generic tracking IDs from raw OCR lines.
 *  - UPS 1Zxxxxxxxxxxxxxxxx
 *  - USPS eVS starting 92/93/94/95 (20–22 more digits)
 *  - Amazon TBA / T8A… (normalizes T8A → TBA)
 *  - Any long run of 12–24 digits (fallback)
 */
CommonDetect.detectGenericTracking_ = function (raw) {
  var set = new Set();

  var rxUPS  = /\b1Z[0-9A-Z]{16}\b/i;
  var rxUSPS = /\b(94|92|93|95)\d{20,22}\b/;
  var rxAMZ  = /\bT[8B]A[0-9A-Z]+\b/i;
  var rxLong = /(?:\b\d[ -]?){12,24}\d\b/;

  (raw || []).forEach(function (line) {
    [rxUPS, rxUSPS, rxAMZ, rxLong].forEach(function (rx) {
      var hits = String(line || '').match(rx);
      if (!hits) return;
      hits.forEach(function (h) {
        var v = h.replace(/[ -]/g, '');
        if (/^T8A/i.test(v)) v = 'TBA' + v.slice(3); // normalize T8A → TBA
        set.add(v);
      });
    });
  });

  var arr = Array.from(set);
  arr.sort(function (a, b) { return b.length - a.length; }); // prefer longer
  return { tracking: arr[0] || '', candidates: arr };
};
CommonDetect.detectWeight_ = function (raw) {
  for (var i = 0; i < (raw || []).length; i++) {
    var s = String(raw[i] || '');
    var m = s.match(/(\d+(?:\.\d+)?)\s*(LB|LBS|KG|OZ)\b/i);
    if (m) return (m[1] + ' ' + m[2].toUpperCase());
  }
  return '';
};
