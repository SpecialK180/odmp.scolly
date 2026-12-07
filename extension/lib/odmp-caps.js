// Fits an ODMP match to the receiver's capabilities document (PROTOCOL section 11).
// Pure functions, dual-load. IIFE: only the exports escape.
(function () {
'use strict';

const LEVELS = ['result', 'visits', 'throws'];
const DAY_MS = 86_400_000;

const has = (o, k) => o !== null && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
const listed = (list, v) => !Array.isArray(list) || list.includes(v);
const inRange = (n, range) => {
  if (range === null || typeof range !== 'object') return true;
  const min = Number.isInteger(range.min) ? range.min : 1;
  if (n < min) return false;
  return !Number.isInteger(range.max) || n <= range.max;
};

// Returns the name of the first member that does not fit, otherwise null.
function findMisfit(match, caps) {
  if (!inRange(match.sides.length, caps.sides)) return 'sides';
  if (match.sides.some((s) => !inRange(s.players.length, caps.players_per_side))) return 'players_per_side';
  const rules = caps.rules !== null && typeof caps.rules === 'object' ? caps.rules : {};
  const g = match.game;
  if (Array.isArray(rules.start_scores) && !rules.start_scores.includes(g.start_score)) return 'game.start_score';
  if (!listed(rules.in, g.in)) return 'game.in';
  if (!listed(rules.out, g.out)) return 'game.out';
  if (!listed(rules.bull, g.bull)) return 'game.bull';
  if (rules.sets === false && g.sets_to_win != null) return 'game.sets_to_win';
  if (rules.max_legs === false && g.max_legs != null) return 'game.max_legs';
  if (rules.max_rounds === false && g.max_rounds != null) return 'game.max_rounds';
  return null;
}

// kind (optional): updated|completed|corrected. Without the match.corrected capability a match.completed
// counts as a correction (rule 5); the result then carries kind: 'completed'.
function fitToCapabilities(match, caps, kind) {
  if (caps === null || caps === undefined) return { match };

  const bad = findMisfit(match, caps);
  if (bad) return { unfittable: bad };

  const finished = match.result.outcome !== 'in_progress';
  let needed = !finished ? 'match.updated' : kind === 'corrected' ? 'match.corrected' : 'match.completed';
  let newKind;
  const types = caps.message_types;
  if (Array.isArray(types) && !types.includes(needed)) {
    if (needed === 'match.corrected' && types.includes('match.completed')) { needed = 'match.completed'; newKind = 'completed'; }
    else return { unfittable: 'message_types' };
  }
  const out = (m) => (newKind ? { match: m, kind: newKind } : { match: m });

  if (!Array.isArray(caps.detail_levels)) return out(match);
  const have = LEVELS.indexOf(match.detail_level);
  let target = -1;
  for (let i = have; i >= 0; i--) {
    if (caps.detail_levels.includes(LEVELS[i])) { target = i; break; }
  }
  if (target < 0) return { unfittable: 'detail_levels' };
  if (target === have) return out(match);

  const m = JSON.parse(JSON.stringify(match));
  m.detail_level = LEVELS[target];
  if (target < 2 && Array.isArray(m.legs)) {
    for (const l of m.legs) for (const v of l.visits) delete v.darts;
  }
  if (target < 1) delete m.legs;
  return out(m);
}

function capsAreStale(fetchedAt, now) {
  return fetchedAt === null || fetchedAt === undefined || now - fetchedAt > DAY_MS;
}

const api = { fitToCapabilities, capsAreStale };
if (typeof module !== 'undefined') module.exports = api;
else globalThis.OdmpBridge = Object.assign(globalThis.OdmpBridge || {}, api);
})();
