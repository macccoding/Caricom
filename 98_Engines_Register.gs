/**  98_Engines_Register.gs */
var Engines = (typeof Engines === 'object' && Engines) || {};

// ... DEFAULT unchanged ...

function normalizeEngineKey_(s) {
  var u = String(s || '').trim().toUpperCase();
  if (!u) return '';
  var withUnderscore = u.replace(/[\s\-]+/g, '_');

  // add alias
// add to alias map (in normalizeEngineKey_)
var alias = {
    'WALMART HOME': 'WALMART_HOME',
    'WALMART_DELIVERY': 'WALMART_DELIVERY',
    'FEDEX': 'FEDEX',
    'UPS': 'UPS',
    'USPS': 'USPS',
    'AMAZON': 'AMAZON',
    'GOFO': 'GOFO',
    'SPEEDX': 'SPEEDX',
    'LASERSHIP': 'LASERSHIP',
    'UNIUNI': 'UNIUNI',
    'YANWEN': 'YANWEN',
    'YAN WEN': 'YANWEN',
    'YW': 'YANWEN',
    'YWMIA': 'YANWEN',
    'TEMU': 'YANWEN',
    'VEHO': 'VEHO',
    'UNKNOWN': 'DEFAULT'
  };

  // IMPORTANT: use "in" checks so alias['AUTO']==='' is returned (and not
  // overridden by the || fallback).
  if (u in alias) return alias[u];
  if (withUnderscore in alias) return alias[withUnderscore];
  return withUnderscore;
}

var EngineRouter = {
  analyze: function (rawLines, forceKey) {
    rawLines = rawLines || [];

    // 1) Forced engine (UI override / LabelType)
    var k = normalizeEngineKey_(forceKey);
    if (k && Engines[k] && typeof Engines[k].process === 'function') {
      return Engines[k].process(rawLines);
    }

    
    // detection order:
var order = [
  'WALMART_HOME',
  'WALMART_DELIVERY',
  'AMAZON',
  'VEHO',
  'SPEEDX',
  'LASERSHIP',
  'UNIUNI',
  'YANWEN',
  'GOFO',
  'USPS',
  'UPS',
  'FEDEX',
  'DEFAULT'
];

    var eng = null;
    for (var i = 0; i < order.length; i++) {
      var E = Engines[order[i]];
      if (!E || typeof E.detect !== 'function' || typeof E.process !== 'function') continue;
      try { if (E.detect(rawLines)) { eng = E; break; } } catch (err) {}
    }
    if (!eng) eng = Engines.DEFAULT;
    return eng.process(rawLines);
  }
};