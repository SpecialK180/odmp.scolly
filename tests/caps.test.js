'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildMatch } = require('../extension/lib/odmp-match.js');
const { fitToCapabilities, capsAreStale } = require('../extension/lib/odmp-caps.js');

function obs(over = {}) {
  return {
    matchId: '6f1d2c9a-3b7e-4a4c-9e21-7d0b8f3a6c55',
    playedAt: '2026-11-12T20:31:07+01:00',
    now: '2026-11-12T21:12:40+01:00',
    startScore: 501, format: 'best_of', legsToWin: 3, out: 'double',
    sides: [{ names: ['Jane Doe'] }, { names: ['John Doe'] }],
    legs: [{ perSide: [{ scores: [140, 140, 140, 81], darts: [null, null, null, null] }, { scores: [100, 100, 100], darts: [null, null, null] }] }],
    nextSide: null,
    ...over,
  };
}
function built(o) { const r = buildMatch(o); assert.equal(r.error, undefined, r.error); return r.match; }

// Throw match: all visits with darts.
function throwsMatch() {
  const a = [60, 60, 20];
  const b = [60, 20, 20];
  return built(obs({ legsToWin: 1, legs: [{ perSide: [{ scores: [140, 140, 140, 81], darts: [a, a, a, [20, 20, 41]] }, { scores: [100, 100, 100], darts: [b, b, b] }] }] }));
}
function deepFreeze(o) { Object.values(o).forEach((v) => { if (v && typeof v === 'object') deepFreeze(v); }); return Object.freeze(o); }
const fullCaps = () => ({
  message_types: ['match.updated', 'match.completed'],
  detail_levels: ['result', 'visits', 'throws'],
  sides: { min: 2, max: 3 }, players_per_side: { min: 1, max: 2 },
  rules: { start_scores: [301, 501], in: ['straight'], out: ['straight', 'double'], bull: ['25_50'], sets: true, max_legs: true, max_rounds: true, handicap: false },
});

test('caps null: match unchanged', () => {
  const m = built(obs());
  assert.equal(fitToCapabilities(m, null).match, m);
});

test('full capabilities: match stays the same', () => {
  const m = throwsMatch();
  assert.deepEqual(fitToCapabilities(m, fullCaps()).match, m);
});

test('throws -> visits without darts', () => {
  const m = throwsMatch();
  assert.equal(m.detail_level, 'throws');
  const r = fitToCapabilities(m, { detail_levels: ['result', 'visits'] });
  assert.equal(r.match.detail_level, 'visits');
  const visits = r.match.legs.flatMap((l) => l.visits);
  assert.ok(visits.length > 0);
  assert.ok(visits.every((v) => !('darts' in v)));
});

test('result only: without legs and darts', () => {
  const r = fitToCapabilities(throwsMatch(), { detail_levels: ['result'] });
  assert.equal(r.match.detail_level, 'result');
  assert.ok(!('legs' in r.match));
});

test('visits -> result entfernt legs', () => {
  const r = fitToCapabilities(built(obs()), { detail_levels: ['result', 'throws'] });
  assert.equal(r.match.detail_level, 'result');
  assert.ok(!('legs' in r.match));
});

test('level lower than desired: highest allowed one not above the match', () => {
  const r = fitToCapabilities(built(obs()), { detail_levels: ['result', 'visits', 'throws'] });
  assert.equal(r.match.detail_level, 'visits');
});

test('no suitable detail level -> unfittable detail_levels', () => {
  assert.deepEqual(fitToCapabilities(built(obs()), { detail_levels: [] }), { unfittable: 'detail_levels' });
});

test('sides.max 2 with 3 sides -> unfittable sides', () => {
  const m = built(obs({ sides: [{ names: ['A'] }, { names: ['B'] }, { names: ['C'] }], legs: [] }));
  assert.equal(m.sides.length, 3);
  assert.deepEqual(fitToCapabilities(m, { sides: { max: 2 } }), { unfittable: 'sides' });
});

test('sides.min 2 (default 1) with fewer sides -> unfittable sides', () => {
  const m = built(obs());
  m.sides = m.sides.slice(0, 1);
  assert.deepEqual(fitToCapabilities(m, { sides: { min: 2 } }), { unfittable: 'sides' });
});

test('players_per_side.max 1 with doubles -> unfittable players_per_side', () => {
  const m = built(obs({ sides: [{ names: ['A', 'B'] }, { names: ['C', 'D'] }], legs: [] }));
  assert.deepEqual(fitToCapabilities(m, { players_per_side: { max: 1 } }), { unfittable: 'players_per_side' });
});

test('players_per_side.min 2 with singles -> unfittable players_per_side', () => {
  assert.deepEqual(fitToCapabilities(built(obs()), { players_per_side: { min: 2 } }), { unfittable: 'players_per_side' });
});

test('start_score not listed -> unfittable game.start_score; null allows all', () => {
  const m = built(obs());
  assert.deepEqual(fitToCapabilities(m, { rules: { start_scores: [301] } }), { unfittable: 'game.start_score' });
  assert.ok(fitToCapabilities(m, { rules: { start_scores: null } }).match);
});

test('out straight with rules.out double -> unfittable game.out', () => {
  const m = built(obs({ out: 'straight' }));
  assert.deepEqual(fitToCapabilities(m, { rules: { out: ['double'] } }), { unfittable: 'game.out' });
});

test('in and bull not listed -> unfittable game.in / game.bull', () => {
  const m = built(obs());
  assert.deepEqual(fitToCapabilities(m, { rules: { in: ['double'] } }), { unfittable: 'game.in' });
  assert.deepEqual(fitToCapabilities(m, { rules: { bull: ['50_50'] } }), { unfittable: 'game.bull' });
});

test('rules.sets false with sets_to_win -> unfittable game.sets_to_win; null is ok', () => {
  const m = built(obs());
  assert.ok(fitToCapabilities(m, { rules: { sets: false } }).match);
  const withSets = JSON.parse(JSON.stringify(m));
  withSets.game.sets_to_win = 2;
  assert.deepEqual(fitToCapabilities(withSets, { rules: { sets: false } }), { unfittable: 'game.sets_to_win' });
});

test('rules.max_legs/max_rounds false with set values -> unfittable', () => {
  const m = JSON.parse(JSON.stringify(built(obs())));
  m.game.max_legs = 5;
  assert.deepEqual(fitToCapabilities(m, { rules: { max_legs: false } }), { unfittable: 'game.max_legs' });
  m.game.max_legs = null;
  m.game.max_rounds = 20;
  assert.deepEqual(fitToCapabilities(m, { rules: { max_rounds: false } }), { unfittable: 'game.max_rounds' });
});

test('message_types without match.updated for a running match -> unfittable message_types', () => {
  const m = built(obs({ legs: [] }));
  assert.equal(m.result.outcome, 'in_progress');
  assert.deepEqual(fitToCapabilities(m, { message_types: ['match.completed'] }), { unfittable: 'message_types' });
});

test('message_types without match.completed for a won match -> unfittable message_types', () => {
  const m = built(obs({ legsToWin: 1 }));
  assert.equal(m.result.outcome, 'won');
  assert.deepEqual(fitToCapabilities(m, { message_types: ['match.updated'] }), { unfittable: 'message_types' });
  assert.ok(fitToCapabilities(m, { message_types: ['match.completed'] }).match);
});

test('match.corrected without capability but with match.completed -> send as completed', () => {
  const m = built(obs({ legsToWin: 1 }));
  const r = fitToCapabilities(m, { message_types: ['match.updated', 'match.completed'] }, 'corrected');
  assert.ok(r.match);
  assert.equal(r.kind, 'completed');
  assert.equal(fitToCapabilities(m, { message_types: ['match.updated', 'match.completed', 'match.corrected'] }, 'corrected').kind, undefined);
  assert.deepEqual(fitToCapabilities(m, { message_types: ['match.updated'] }, 'corrected'), { unfittable: 'message_types' });
});

test('handicap capability is ignored', () => {
  const m = built(obs());
  assert.ok(fitToCapabilities(m, { rules: { handicap: false } }).match);
  assert.ok(fitToCapabilities(m, { rules: { handicap: true } }).match);
});

test('input is not mutated', () => {
  const m = deepFreeze(throwsMatch());
  const r = fitToCapabilities(m, { detail_levels: ['result'] });
  assert.equal(r.match.detail_level, 'result');
  assert.equal(m.detail_level, 'throws');
  assert.ok(m.legs[0].visits[0].darts);
  const r2 = fitToCapabilities(m, { detail_levels: ['visits'] });
  assert.ok(m.legs[0].visits[0].darts);
  assert.ok(!('darts' in r2.match.legs[0].visits[0]));
});

test('capsAreStale', () => {
  assert.equal(capsAreStale(null, 1), true);
  assert.equal(capsAreStale(0, 86400001), true);
  assert.equal(capsAreStale(0, 86400000), false);
  assert.equal(capsAreStale(0, 86399999), false);
});
