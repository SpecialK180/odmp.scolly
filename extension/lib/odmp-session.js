// Match session: on every poll decides whether the DOM state still belongs to the stored match
// (page reload!) or is a new match. Pure functions, dual-load.
// IIFE: classic scripts share the global let/const scope, only the exports escape.
(function () {
'use strict';

function matchLib() {
  const dep = typeof module !== 'undefined' ? require('./odmp-match') : globalThis.OdmpBridge;
  if (!dep || typeof dep.abandonMatch !== 'function') {
    throw new Error('odmp-match.js must be loaded before odmp-session.js');
  }
  return dep;
}

// Rematch: the counter drops back to 0 after at least two visits.
function isRestart(prevVisitCount, curVisitCount) {
  return prevVisitCount >= 2 && curVisitCount === 0;
}

// Does the observed state (legs: per leg an array per side with the scores, chronological) still fit
// a finished match? Yes, if it is identical or differs only in the last leg, in the last visit
// of a side (correction on the board: checkout changed or taken back) and
// the visit count of at most one side changes.
// Otherwise it is a new match (e.g. a rematch whose first visit is already there).
function isCorrectionOf(finishedMatch, legs) {
  if (!finishedMatch || !Array.isArray(finishedMatch.legs) || !Array.isArray(legs)) return false;
  const n = Array.isArray(finishedMatch.sides) ? finishedMatch.sides.length : 0;
  const prev = finishedMatch.legs
    .map((l) => Array.from({ length: n }, (_, i) => l.visits.filter((v) => v.side === i + 1).map((v) => v.score)))
    .filter((perSide) => perSide.some((s) => s.length > 0));
  const cur = legs.filter((perSide) => Array.isArray(perSide) && perSide.some((s) => s.length > 0));
  if (prev.length !== cur.length || prev.length === 0) return false;
  const same = (a, b) => a.length === b.length && a.every((v, k) => v === b[k]);
  // A correction changes the visit count of at most one side (values may change per side).
  const lastP = prev[prev.length - 1], lastC = cur[cur.length - 1];
  if (lastC.length !== n || lastP.filter((a, i) => a.length !== lastC[i].length).length > 1) return false;
  for (let l = 0; l < prev.length; l++) {
    if (cur[l].length !== n) return false;
    for (let i = 0; i < n; i++) {
      const a = prev[l][i], b = cur[l][i];
      if (l < prev.length - 1) { if (!same(a, b)) return false; continue; }
      // Last leg: common start except for at most the side's last visit.
      if (Math.abs(a.length - b.length) > 1) return false;
      const keep = Math.max(a.length, b.length) - 1;
      if (!same(a.slice(0, keep), b.slice(0, keep))) return false;
    }
  }
  return true;
}

// ctx.restart === true forces a new match (the caller has reliably detected a restart).
function resolveSession(stored, ctx) {
  if (stored && stored.playersKey === ctx.playersKey && ctx.restart !== true
      && !isRestart(stored.visitCount, ctx.visitCount)) {
    return {
      session: {
        matchId: stored.matchId,
        playedAt: stored.playedAt,
        playersKey: stored.playersKey,
        visitCount: ctx.visitCount,
        lastMatch: stored.lastMatch,
      },
      abandoned: null,
    };
  }
  let abandoned = null;
  if (stored && stored.lastMatch && stored.lastMatch.result
      && stored.lastMatch.result.outcome === 'in_progress' && stored.visitCount >= 1) {
    abandoned = matchLib().abandonMatch(stored.lastMatch, ctx.now);
  }
  return {
    session: {
      matchId: ctx.newId(),
      playedAt: ctx.startedAt || ctx.now,
      playersKey: ctx.playersKey,
      visitCount: ctx.visitCount,
      lastMatch: null,
    },
    abandoned,
  };
}

const api = { resolveSession, isRestart, isCorrectionOf };
if (typeof module !== 'undefined') module.exports = api;
else globalThis.OdmpBridge = Object.assign(globalThis.OdmpBridge || {}, api);
})();
