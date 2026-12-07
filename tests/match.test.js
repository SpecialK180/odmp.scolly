'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateMatch } = require('../extension/lib/odmp-validate.js');
const { buildMatch, inferStarter, abandonMatch, eventKind } = require('../extension/lib/odmp-match.js');

const NOW = '2026-11-12T21:12:40+01:00';

function obs(over = {}) {
  return {
    matchId: '6f1d2c9a-3b7e-4a4c-9e21-7d0b8f3a6c55',
    playedAt: '2026-11-12T20:31:07+01:00',
    now: NOW,
    startScore: 501,
    format: 'best_of',
    legsToWin: 3,
    out: 'double',
    sides: [{ names: ['Jane Doe'] }, { names: ['John Doe'] }],
    legs: [],
    nextSide: null,
    ...over,
  };
}

// Leg won by side 1: 140, 140, 140, 81 against 100, 100, 100.
function wonLeg(d1 = [null, null, null, null], d2 = [null, null, null]) {
  return { perSide: [{ scores: [140, 140, 140, 81], darts: d1 }, { scores: [100, 100, 100], darts: d2 }] };
}

// Running leg: side 2 starts with 60, side 1 is up.
function runningLeg(d2 = [null]) {
  return { perSide: [{ scores: [], darts: [] }, { scores: [60], darts: d2 }] };
}

function built(o) {
  const r = buildMatch(o);
  assert.equal(r.error, undefined, r.error);
  return r.match;
}

function assertValid(match) {
  assert.deepEqual(validateMatch(match), []);
  const type = match.result.outcome === 'in_progress' ? 'match.updated' : 'match.completed';
  assert.deepEqual(validateMatch(match, type), []);
}

const allVisits = (m) => m.legs.flatMap((l) => l.visits);

test('inferStarter: winner with more visits began', () => {
  assert.equal(inferStarter([3, 2], null, 1, null), 1);
});

test('inferStarter: winner with the same number of visits -> the other began', () => {
  assert.equal(inferStarter([3, 3], null, 1, null), 2);
});

test('inferStarter: running, equal counts, side 1 is up', () => {
  assert.equal(inferStarter([2, 2], 1, null, null), 1);
});

test('inferStarter: without a hint rotates from the previous leg', () => {
  assert.equal(inferStarter([0, 0], null, null, 2), 1);
  assert.equal(inferStarter([0, 0], null, null, 1), 2);
  assert.equal(inferStarter([0, 0], null, null, null), 1);
});

test('inferStarter: three sides [3,3,2], winner 2 -> starter 1', () => {
  assert.equal(inferStarter([3, 3, 2], null, 2, null), 1);
});

test('inferStarter: running, counts drop by 1', () => {
  assert.equal(inferStarter([1, 2], null, null, null), 2);
  assert.equal(inferStarter([2, 1, 1], null, null, null), 1);
  assert.equal(inferStarter([1, 2, 2], null, null, null), 2);
});

test('inferStarter: nextSide contradicts the counts -> counts apply', () => {
  assert.equal(inferStarter([1, 2], 2, null, null), 2);
  assert.equal(inferStarter([2, 1], 1, null, null), 1);
});

test('buildMatch: nextSide contradicts the counts -> valid rotation', () => {
  const running = { perSide: [{ scores: [100], darts: [] }, { scores: [60, 60], darts: [] }] };
  const m = built(obs({ legs: [running], nextSide: 2 }));
  assertValid(m);
  const leg = m.legs[0];
  assert.equal(leg.starter_side, 2);
  assert.deepEqual(leg.visits.map((v) => v.side), [2, 1, 2]);
  for (let i = 1; i < leg.visits.length; i++) assert.notEqual(leg.visits[i].side, leg.visits[i - 1].side);
});

test('duel 501: leg 1 won, leg 2 running', () => {
  const m = built(obs({ legs: [wonLeg(), runningLeg()], nextSide: 1 }));
  assertValid(m);
  assert.equal(m.revision, undefined);
  assert.equal(m.ended_at, undefined);
  assert.equal(m.detail_level, 'visits');
  assert.deepEqual(m.result, { outcome: 'in_progress', winner_side: null, legs: [1, 0], sets: null, set_scores: null, set_winners: null });
  assert.deepEqual(m.game, {
    start_score: 501, in: 'straight', out: 'double', bull: '25_50',
    format: 'best_of', legs_to_win: 3, max_legs: null, sets_to_win: null, max_rounds: null,
  });
  assert.deepEqual(m.sides, [
    { side: 1, players: [{ name: 'Jane Doe' }] },
    { side: 2, players: [{ name: 'John Doe' }] },
  ]);
  const [l1, l2] = m.legs;
  assert.equal(l1.starter_side, 1);
  assert.equal(l1.winner_side, 1);
  assert.equal(l1.ended_by, 'checkout');
  const s1 = l1.visits.filter((v) => v.side === 1);
  assert.deepEqual(s1.map((v) => v.remaining), [361, 221, 81, 0]);
  assert.equal(s1[3].darts_thrown, 3);
  assert.deepEqual(l1.visits.map((v) => v.side), [1, 2, 1, 2, 1, 2, 1]);
  assert.ok(l1.visits.every((v) => v.bust === false));
  assert.equal(l2.leg, 2);
  assert.equal(l2.starter_side, 2);
  assert.equal(l2.winner_side, null);
  assert.equal(l2.ended_by, null);
  assert.deepEqual(l2.visits, [{ side: 2, score: 60, remaining: 441, bust: false, darts_thrown: 3 }]);
  assert.ok(allVisits(m).every((v) => !('darts' in v)));
});

const D3 = [60, 60, 20];
const D100 = [20, 60, 20];

test('darts on all visits -> throws', () => {
  const m = built(obs({
    legs: [wonLeg([D3, D3, D3, [20, 20, 41]], [D100, D100, D100]), runningLeg([[20, 20, 20]])],
    nextSide: 1,
  }));
  assertValid(m);
  assert.equal(m.detail_level, 'throws');
  for (const v of allVisits(m)) {
    assert.equal(v.darts.length, v.darts_thrown);
    assert.equal(v.darts.reduce((a, d) => a + d.score, 0), v.score);
  }
  const checkout = m.legs[0].visits.at(-1);
  assert.equal(checkout.remaining, 0);
  assert.equal(checkout.darts_thrown, 3);
  assert.deepEqual(checkout.darts, [{ score: 20 }, { score: 20 }, { score: 41 }]);
});

test('checkout with one dart -> darts_thrown 1', () => {
  const m = built(obs({
    legs: [{ perSide: [
      { scores: [180, 180, 100, 41], darts: [[60, 60, 60], [60, 60, 60], [60, 20, 20], [41]] },
      { scores: [100, 100, 100], darts: [D100, D100, D100] },
    ] }],
  }));
  assertValid(m);
  assert.equal(m.detail_level, 'throws');
  const checkout = m.legs[0].visits.at(-1);
  assert.equal(checkout.darts_thrown, 1);
  assert.deepEqual(checkout.darts, [{ score: 41 }]);
});

test('checkout with one dart but visits level: darts_thrown still 1', () => {
  const m = built(obs({
    legs: [{ perSide: [
      { scores: [180, 180, 100, 41], darts: [null, null, null, [41]] },
      { scores: [100, 100, 100], darts: [null, null, null] },
    ] }],
  }));
  assertValid(m);
  assert.equal(m.detail_level, 'visits');
  assert.equal(m.legs[0].visits.at(-1).darts_thrown, 1);
  assert.ok(allVisits(m).every((v) => !('darts' in v)));
});

test('one visit without darts -> visits, no darts in the match', () => {
  const m = built(obs({
    legs: [wonLeg([D3, D3, null, [20, 20, 41]], [D100, D100, D100]), runningLeg([[20, 20, 20]])],
    nextSide: 1,
  }));
  assertValid(m);
  assert.equal(m.detail_level, 'visits');
  assert.ok(allVisits(m).every((v) => !('darts' in v)));
});

test('match decided -> won, ended_at = now', () => {
  const second = { perSide: [{ scores: [140, 140, 140, 81], darts: [] }, { scores: [100, 100, 100, 100], darts: [] }] };
  const o = obs({ legsToWin: 2, legs: [wonLeg(), second] });
  const m = built(o);
  assertValid(m);
  assert.deepEqual(validateMatch(m, 'match.completed'), []);
  assert.equal(m.result.outcome, 'won');
  assert.equal(m.result.winner_side, 1);
  assert.deepEqual(m.result.legs, [2, 0]);
  assert.equal(m.ended_at, o.now);
  assert.equal(m.legs[1].starter_side, 2);
});

test('match decided with empty following leg: following leg is dropped', () => {
  const second = { perSide: [{ scores: [140, 140, 140, 81], darts: [] }, { scores: [100, 100, 100, 100], darts: [] }] };
  const empty = { perSide: [{ scores: [], darts: [] }, { scores: [], darts: [] }] };
  const m = built(obs({ legsToWin: 2, legs: [wonLeg(), second, empty] }));
  assertValid(m);
  assert.equal(m.legs.length, 2);
});

test('empty last leg in a running match -> visits []', () => {
  const empty = { perSide: [{ scores: [], darts: [] }, { scores: [], darts: [] }] };
  const m = built(obs({ legs: [wonLeg(), empty], nextSide: 2 }));
  assertValid(m);
  assert.deepEqual(m.legs[1], { leg: 2, set: null, starter_side: 2, winner_side: null, ended_by: null, visits: [] });
});

test('empty or duplicate names -> error', () => {
  for (const sides of [
    [{ names: ['Jane Doe'] }, { names: [''] }],
    [{ names: ['Jane Doe'] }, { names: ['   '] }],
    [{ names: ['Jane Doe'] }, { names: [] }],
    [{ names: ['Jane Doe'] }, { names: [' jane  doe '] }],
    [{ names: ['A', 'B'] }, { names: ['C', 'a'] }],
  ]) {
    const r = buildMatch(obs({ sides }));
    assert.equal(typeof r.error, 'string', JSON.stringify(sides));
    assert.equal(r.match, undefined);
  }
});

test('number of sides outside 2–3 -> error', () => {
  assert.equal(typeof buildMatch(obs({ sides: [{ names: ['A'] }] })).error, 'string');
  const four = ['A', 'B', 'C', 'D'].map((n) => ({ names: [n] }));
  assert.equal(typeof buildMatch(obs({ sides: four })).error, 'string');
});

test('doubles: two players entries', () => {
  const m = built(obs({ sides: [{ names: ['A', 'B'] }, { names: ['C', 'D'] }] }));
  assertValid(m);
  assert.deepEqual(m.sides[0].players, [{ name: 'A' }, { name: 'B' }]);
  assert.deepEqual(m.sides[1].players, [{ name: 'C' }, { name: 'D' }]);
  assert.deepEqual(m.legs, []);
});

test('trial: leg ends at the first checkout', () => {
  const m = built(obs({
    startScore: 101,
    sides: [{ names: ['A'] }, { names: ['B'] }, { names: ['C'] }],
    legs: [
      { perSide: [{ scores: [60, 41], darts: [] }, { scores: [50], darts: [] }, { scores: [50], darts: [] }] },
      { perSide: [{ scores: [], darts: [] }, { scores: [20], darts: [] }, { scores: [], darts: [] }] },
    ],
    nextSide: 3,
  }));
  assertValid(m);
  const [l1, l2] = m.legs;
  assert.equal(l1.starter_side, 1);
  assert.deepEqual(l1.visits.map((v) => v.side), [1, 2, 3, 1]);
  assert.equal(l1.visits.at(-1).remaining, 0);
  assert.equal(l1.winner_side, 1);
  assert.deepEqual(m.result.legs, [1, 0, 0]);
  assert.equal(l2.starter_side, 2);
});

test('eventKind', () => {
  const inProgress = built(obs({ legs: [wonLeg(), runningLeg()], nextSide: 1 }));
  const second = { perSide: [{ scores: [140, 140, 140, 81], darts: [] }, { scores: [100, 100, 100, 100], darts: [] }] };
  const won = built(obs({ legsToWin: 2, legs: [wonLeg(), second] }));
  assert.equal(eventKind(null, inProgress), 'updated');
  assert.equal(eventKind('in_progress', won), 'completed');
  assert.equal(eventKind(null, won), 'completed');
  assert.equal(eventKind('won', won), 'corrected');
  assert.equal(eventKind('won', inProgress), 'updated');
});

test('abandonMatch: running match is abandoned', () => {
  const inProgress = built(obs({ legs: [wonLeg(), runningLeg()], nextSide: 1 }));
  const copy = JSON.parse(JSON.stringify(inProgress));
  const a = abandonMatch(inProgress, NOW);
  assert.deepEqual(inProgress, copy, 'original stays unchanged');
  assert.deepEqual(validateMatch(a), []);
  assert.deepEqual(validateMatch(a, 'match.completed'), []);
  assert.equal(a.result.outcome, 'abandoned');
  assert.equal(a.result.winner_side, null);
  assert.equal(a.ended_at, NOW);
  assert.equal(a.legs.at(-1).ended_by, 'abandoned');
  assert.equal(a.legs.at(-1).winner_side, null);
  assert.deepEqual(a.result.legs, [1, 0]);
});

test('abandonMatch: last leg already ended by checkout stays', () => {
  const m = built(obs({ legs: [wonLeg()] }));
  const a = abandonMatch(m, NOW);
  assert.deepEqual(validateMatch(a, 'match.completed'), []);
  assert.equal(a.legs[0].ended_by, 'checkout');
});

test('inconsistent observation -> error instead of an invalid match', () => {
  const over = { perSide: [{ scores: [180, 180, 180], darts: [] }, { scores: [], darts: [] }] };
  assert.equal(typeof buildMatch(obs({ legs: [over] })).error, 'string');
  const bad = { perSide: [{ scores: [181], darts: [] }, { scores: [], darts: [] }] };
  assert.equal(typeof buildMatch(obs({ legs: [bad] })).error, 'string');
});

test('sectors matching the darts are emitted, mismatching ones are dropped', () => {
  const m = buildMatch(obs({
    legsToWin: 1,
    legs: [{ perSide: [
      { scores: [140, 140, 140, 81], darts: [[60, 60, 20], [60, 60, 20], [60, 60, 20], [60, 20, 1]],
        sectors: [['T20', 'T20', 'S20'], ['T20', 'T20', 'S20'], ['T20', 'T20', 'S20'], ['T20', 'S20', 'S5']] },
      { scores: [100, 100, 100], darts: [[20, 60, 20], [20, 60, 20], [20, 60, 20]],
        sectors: [['S20', 'T20', 'S20'], ['S20', 'T20', 'S20'], ['S20', 'T20', 'S20']] },
    ] }],
  }));
  assert.ok(!m.error, m.error);
  const v = m.match.legs[0].visits;
  const first = v.find((x) => x.side === 1);
  assert.deepEqual(first.darts, [{ score: 60, sector: 'T20' }, { score: 60, sector: 'T20' }, { score: 20, sector: 'S20' }]);
  // Last visit of side 1: sector S5 does not fit score 1 → no sectors for that visit, scores remain.
  const last = v.filter((x) => x.side === 1).pop();
  assert.deepEqual(last.darts, [{ score: 60 }, { score: 20 }, { score: 1 }]);
  assert.deepEqual(validateMatch(m.match, 'match.completed'), []);
});

// Doubles: `player` on every visit of a side or on none (PROTOCOL 7.3).
function doublesObs(throwers) {
  return {
    matchId: '6f1d2c9a-3b7e-4a4c-9e21-7d0b8f3a6c55', playedAt: '2026-12-07T12:06:45+01:00', now: '2026-12-07T12:08:00+01:00',
    startScore: 501, format: 'best_of', legsToWin: 1, out: 'double',
    sides: [{ names: ['Taylor', 'Elite'] }, { names: ['Fortgeschritten', 'Mittelstufe'] }],
    legs: [{ perSide: [
      { scores: [140, 43], darts: [null, null], throwers: throwers[0] },
      { scores: [60, 85], darts: [null, null], throwers: throwers[1] },
    ] }],
    nextSide: null,
  };
}

test('doubles: player is set on every visit when all throwers are known', () => {
  const r = buildMatch(doublesObs([['Taylor', 'Elite'], ['Fortgeschritten', 'Mittelstufe']]));
  assert.equal(r.error, undefined);
  assert.deepEqual(r.match.legs[0].visits.map((v) => [v.side, v.player.name]),
    [[1, 'Taylor'], [2, 'Fortgeschritten'], [1, 'Elite'], [2, 'Mittelstufe']]);
  assert.deepEqual(validateMatch(r.match, 'match.updated'), []);
});

test('doubles: names are matched normalised and written as in sides', () => {
  const r = buildMatch(doublesObs([[' taylor ', 'ELITE'], ['Fortgeschritten', 'Mittelstufe']]));
  assert.deepEqual(r.match.legs[0].visits.filter((v) => v.side === 1).map((v) => v.player.name), ['Taylor', 'Elite']);
});

test('doubles: one unknown or foreign thrower leaves that side without player', () => {
  for (const bad of [null, undefined, 'Nobody', 'Fortgeschritten']) {
    const r = buildMatch(doublesObs([['Taylor', bad], ['Fortgeschritten', 'Mittelstufe']]));
    assert.equal(r.error, undefined);
    assert.deepEqual(r.match.legs[0].visits.filter((v) => v.side === 1).map((v) => v.player), [undefined, undefined]);
    assert.deepEqual(r.match.legs[0].visits.filter((v) => v.side === 2).map((v) => v.player.name), ['Fortgeschritten', 'Mittelstufe']);
    assert.deepEqual(validateMatch(r.match, 'match.updated'), []);
  }
});

test('singles: no player on visits', () => {
  const r = buildMatch({ ...doublesObs([[], []]), sides: [{ names: ['A'] }, { names: ['B'] }] });
  assert.ok(r.match.legs[0].visits.every((v) => v.player === undefined));
});
