// Topbar parser: turns the topbar text ("501 ∙ Best Of 5 legs ∙ D-Out") into the game rules.
// IIFE: classic scripts share the global let/const scope, only the exports escape.
(function () {
'use strict';

function parseMode(text) {
  const t = typeof text === 'string' ? text : '';
  // Defaults for unreadable input: 501, Best Of 5, Double Out (assumption, not visible in the popup).
  let startScore = 501;
  let format = 'best_of';
  let legsToWin = 3;
  let out = 'double';

  const score = t.match(/^\s*(\d+)/);
  if (score) startScore = parseInt(score[1], 10);

  const bestOf = t.match(/Best[\s-]*Of\s*(\d+)/i);
  const firstTo = t.match(/(?:Race|First)\s*To\s*(\d+)/i);
  if (bestOf) {
    format = 'best_of';
    legsToWin = Math.floor(parseInt(bestOf[1], 10) / 2) + 1;
  } else if (firstTo) {
    format = 'first_to';
    legsToWin = parseInt(firstTo[1], 10);
  }

  if (/\bM[\s-]*Out\b|Master[\s-]*Out/i.test(t)) out = 'master';
  else if (/\bS[\s-]*Out\b|Straight[\s-]*Out|Single[\s-]*Out/i.test(t)) out = 'straight';
  else if (/\bD[\s-]*Out\b|Doub(?:le|el)/i.test(t)) out = 'double';

  return { startScore, format, legsToWin, out };
}

const api = { parseMode };
if (typeof module !== 'undefined') module.exports = api;
else globalThis.OdmpBridge = Object.assign(globalThis.OdmpBridge || {}, api);
})();
