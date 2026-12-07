'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateMatch } = require('../extension/lib/odmp-validate.js');
const { buildMatch } = require('../extension/lib/odmp-match.js');
const { resolveSession, isRestart, isCorrectionOf } = require('../extension/lib/odmp-session.js');

const NOW = '2026-11-12T21:12:40+01:00';
const OLD_ID = '6f1d2c9a-3b7e-4a4c-9e21-7d0b8f3a6c55';

function inProgress() {
  const r = buildMatch({
    matchId: OLD_ID, playedAt: '2026-11-12T20:31:07+01:00', now: '2026-11-12T20:40:00+01:00',
    startScore: 501, format: 'best_of', legsToWin: 3, out: 'double',
    sides: [{ names: ['Jane Doe'] }, { names: ['John Doe'] }],
    legs: [{ perSide: [{ scores: [], darts: [] }, { scores: [60], darts: [null] }] }],
    nextSide: null,
  });
  assert.equal(r.error, undefined, r.error);
  assert.equal(r.match.result.outcome, 'in_progress');
  return r.match;
}

const stored = (over = {}) => ({
  matchId: OLD_ID, playedAt: '2026-11-12T20:31:07+01:00', playersKey: 'a|b',
  visitCount: 3, lastMatch: inProgress(), ...over,
});
const ctx = (over = {}) => ({ playersKey: 'a|b', visitCount: 4, now: NOW, newId: () => 'new-id', ...over });

test('isRestart', () => {
  assert.equal(isRestart(6, 0), true);
  assert.equal(isRestart(2, 0), true);
  assert.equal(isRestart(1, 0), false);
  assert.equal(isRestart(6, 1), false);
  assert.equal(isRestart(0, 0), false);
});

test('without stored: new session, abandoned null', () => {
  const r = resolveSession(null, ctx({ visitCount: 0 }));
  assert.deepEqual(r.session, { matchId: 'new-id', playedAt: NOW, playersKey: 'a|b', visitCount: 0, lastMatch: null });
  assert.equal(r.abandoned, null);
});

test('reload: same players, more visits -> matchId stays', () => {
  const r = resolveSession(stored(), ctx());
  assert.equal(r.session.matchId, OLD_ID);
  assert.equal(r.session.playedAt, '2026-11-12T20:31:07+01:00');
  assert.equal(r.abandoned, null);
});

test('reload with counter 0 after a visit keeps matchId', () => {
  const r = resolveSession(stored({ visitCount: 1 }), ctx({ visitCount: 0 }));
  assert.equal(r.session.matchId, OLD_ID);
});

test('different playersKey: new ID and abandoned', () => {
  const s = stored();
  const r = resolveSession(s, ctx({ playersKey: 'x|y' }));
  assert.equal(r.session.matchId, 'new-id');
  assert.equal(r.session.playedAt, NOW);
  assert.equal(r.session.playersKey, 'x|y');
  assert.equal(r.abandoned.result.outcome, 'abandoned');
  assert.equal(r.abandoned.match_id, OLD_ID);
  assert.deepEqual(validateMatch(r.abandoned, 'match.completed'), []);
});

test('rematch: visitCount 6 -> 0 gives new ID and abandoned', () => {
  const r = resolveSession(stored({ visitCount: 6 }), ctx({ visitCount: 0 }));
  assert.equal(r.session.matchId, 'new-id');
  assert.equal(r.abandoned.result.outcome, 'abandoned');
});

test('finished lastMatch: abandoned null', () => {
  const lm = inProgress();
  lm.result.outcome = 'won';
  const r = resolveSession(stored({ lastMatch: lm }), ctx({ playersKey: 'x|y' }));
  assert.equal(r.session.matchId, 'new-id');
  assert.equal(r.abandoned, null);
});

test('stored.visitCount 0: abandoned null', () => {
  const r = resolveSession(stored({ visitCount: 0 }), ctx({ playersKey: 'x|y' }));
  assert.equal(r.session.matchId, 'new-id');
  assert.equal(r.abandoned, null);
});

test('lastMatch null: abandoned null', () => {
  const r = resolveSession(stored({ lastMatch: null }), ctx({ playersKey: 'x|y' }));
  assert.equal(r.abandoned, null);
});

test('does not mutate the inputs', () => {
  const s = stored();
  const snap = JSON.parse(JSON.stringify(s));
  resolveSession(s, ctx({ playersKey: 'x|y' }));
  assert.deepEqual(s, snap);
});

test('session takes visitCount from ctx, lastMatch stays on reload', () => {
  const s = stored();
  const r = resolveSession(s, ctx({ visitCount: 5 }));
  assert.equal(r.session.visitCount, 5);
  assert.deepEqual(r.session.lastMatch, s.lastMatch);
});

test('ctx.restart forces a new session despite the same playersKey; abandoned only for an open match', () => {
  const r = resolveSession(stored(), ctx({ restart: true }));
  assert.equal(r.session.matchId, 'new-id');
  assert.equal(r.abandoned.result.outcome, 'abandoned');
  const won = stored({ lastMatch: { ...inProgress(), result: { ...inProgress().result, outcome: 'won', winner_side: 1 } } });
  const r2 = resolveSession(won, ctx({ restart: true }));
  assert.equal(r2.session.matchId, 'new-id');
  assert.equal(r2.abandoned, null);
  assert.equal(resolveSession(stored(), ctx({ restart: false })).session.matchId, OLD_ID);
});

function wonMatch() {
  // 101, Best Of 3: Leg 1 Jane 60/41 against John 45, leg 2 John 26/26 against Jane 60/41.
  const r = buildMatch({
    matchId: OLD_ID, playedAt: '2026-11-12T20:31:07+01:00', now: NOW,
    startScore: 101, format: 'best_of', legsToWin: 2, out: 'double',
    sides: [{ names: ['Jane Doe'] }, { names: ['John Doe'] }],
    legs: [
      { perSide: [{ scores: [60, 41], darts: [null, null] }, { scores: [45], darts: [null] }] },
      { perSide: [{ scores: [60, 41], darts: [null, null] }, { scores: [26, 26], darts: [null, null] }] },
    ],
    nextSide: null,
  });
  assert.equal(r.match.result.outcome, 'won');
  return r.match;
}

test('isCorrectionOf: identical or only the last visit of a side in the last leg differs', () => {
  const m = wonMatch();
  assert.equal(isCorrectionOf(m, [[[60, 41], [45]], [[60, 41], [26, 26]]]), true);
  assert.equal(isCorrectionOf(m, [[[60, 41], [45]], [[60], [26, 26]]]), true, 'checkout taken back');
  assert.equal(isCorrectionOf(m, [[[60, 41], [45]], [[60, 40], [26, 26]]]), true, 'checkout changed');
  assert.equal(isCorrectionOf(m, [[[60, 41], [45]], [[60, 41], [26, 25]]]), true, 'last visit of the other side');
  assert.equal(isCorrectionOf(m, [[[60, 41], [45]], [[60, 41], [26, 26]], []]), true, 'empty following leg does not count');
});

test('isCorrectionOf: rematch, earlier leg or older visit changed → false', () => {
  const m = wonMatch();
  assert.equal(isCorrectionOf(m, [[[60], []]]), false, 'rematch with first visit');
  assert.equal(isCorrectionOf(m, []), false, 'empty');
  assert.equal(isCorrectionOf(m, [[[60, 40], [45]], [[60, 41], [26, 26]]]), false, 'earlier leg');
  assert.equal(isCorrectionOf(m, [[[60, 41], [45]], [[60, 41], [25, 26]]]), false, 'older visit in the last leg');
  assert.equal(isCorrectionOf(m, [[[60, 41], [45]], [[], [26, 26]]]), false, 'two visits gone');
  assert.equal(isCorrectionOf(null, [[[60], []]]), false);
});

test('isCorrectionOf: visit count may change on at most one side', () => {
  const m = wonMatch();
  assert.equal(isCorrectionOf(m, [[[60, 41], [45]], [[60], [26]]]), false, 'two sides one visit fewer each');
  assert.equal(isCorrectionOf(m, [[[60, 41], [45]], [[60, 41, 5], [26, 26, 5]]]), false, 'two sides one more each');
  assert.equal(isCorrectionOf(m, [[[60, 41], [45]], [[60, 40], [26, 25]]]), true, 'both values changed, counts equal');
  assert.equal(isCorrectionOf(m, [[[60, 41], [45]], [[60], [26, 25]]]), true, 'one count changed, the other only a value');
});

test('new session: played_at is the first dart if known, otherwise now', () => {
  const first = resolveSession(null, ctx({ startedAt: '2026-11-12T21:12:30+01:00' }));
  assert.equal(first.session.playedAt, '2026-11-12T21:12:30+01:00');
  assert.equal(resolveSession(null, ctx()).session.playedAt, NOW);
  // An ongoing match keeps its played_at.
  assert.equal(resolveSession(stored(), ctx({ startedAt: '2026-11-12T21:12:30+01:00' })).session.playedAt, stored().playedAt);
});
