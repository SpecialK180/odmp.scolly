'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { emptyState, enqueue, pickNext, applyAnswer, resume, refit } = require('../extension/lib/odmp-outbox.js');

const A = '6f1d2c9a-3b7e-4a4c-9e21-7d0b8f3a6c55';
const B = '0b3e7c1a-9d2f-4e8b-8a6c-5f4d3e2c1b0a';
const ISO = '2026-12-06T20:00:00+01:00';

function match(id, extra) {
  return { match_id: id, outcome: 'in_progress', legs: [{ number: 1 }], ...extra };
}

function deepFreeze(o) {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o)) deepFreeze(v);
  }
  return o;
}

// Applies a function to a frozen state: throws if it mutates.
const frozen = (s) => deepFreeze(JSON.parse(JSON.stringify(s)));

const ack = (revision, stale = false) => ({ type: 'ack', stale, revision });
const reject = (code, extra) => ({ type: 'reject', code, message: 'm-' + code, ...extra });

test('first message gets revision 1, after ack the second gets revision 2', () => {
  let s = enqueue(emptyState(), 'updated', match(A));
  let r = pickNext(s, 0);
  assert.equal(r.send.matchId, A);
  assert.equal(r.send.type, 'match.updated');
  assert.equal(r.send.payload.revision, 1);
  assert.equal(r.send.payload.match_id, A);
  assert.equal(r.state.counters[A], 1);
  s = applyAnswer(r.state, A, r.send.payload.revision, ack(1), 0, ISO).state;
  assert.equal(s.pending[A], undefined);
  assert.equal(s.counters[A], 1);
  s = enqueue(s, 'completed', match(A, { outcome: 'won' }));
  r = pickNext(s, 0);
  assert.equal(r.send.type, 'match.completed');
  assert.equal(r.send.payload.revision, 2);
});

test('another match counts independently', () => {
  let s = enqueue(emptyState(), 'updated', match(A));
  let r = pickNext(s, 0);
  s = applyAnswer(r.state, A, r.send.payload.revision, ack(1), 0, ISO).state;
  s = enqueue(s, 'updated', match(A));
  r = pickNext(s, 0);
  s = applyAnswer(r.state, A, r.send.payload.revision, ack(2), 0, ISO).state;
  s = enqueue(s, 'updated', match(B));
  r = pickNext(s, 0);
  assert.equal(r.send.matchId, B);
  assert.equal(r.send.payload.revision, 1);
  assert.equal(r.state.counters[A], 2);
});

test('two enqueues before sending: only the second, with revision 1 (rule 9)', () => {
  let s = enqueue(emptyState(), 'updated', match(A, { v: 1 }));
  s = enqueue(s, 'updated', match(A, { v: 2 }));
  const r = pickNext(s, 0);
  assert.equal(r.send.payload.v, 2);
  assert.equal(r.send.payload.revision, 1);
  const s2 = applyAnswer(r.state, A, r.send.payload.revision, ack(1), 0, ISO).state;
  assert.equal(pickNext(s2, 0).send, null);
});

test('enqueue replaces a sent unanswered message, counter stays', () => {
  let s = enqueue(emptyState(), 'updated', match(A, { v: 1 }));
  let r = pickNext(s, 0);
  s = applyAnswer(r.state, A, r.send.payload.revision, { type: 'no_answer' }, 0, ISO).state;
  s = enqueue(s, 'updated', match(A, { v: 2 }));
  assert.deepEqual(
    { revision: s.pending[A].revision, attempts: s.pending[A].attempts, notBefore: s.pending[A].notBefore, fitTries: s.pending[A].fitTries },
    { revision: null, attempts: 0, notBefore: 0, fitTries: 0 });
  r = pickNext(s, 0);
  assert.equal(r.send.payload.v, 2);
  assert.equal(r.send.payload.revision, 2);
});

test('Review Focus 2: lost answer -> identical payload with the same revision', () => {
  let s = enqueue(emptyState(), 'updated', match(A, { nested: { x: [1, 2] } }));
  const first = pickNext(s, 1000);
  s = applyAnswer(first.state, A, first.send.payload.revision, { type: 'no_answer' }, 1000, ISO).state;
  assert.equal(pickNext(s, 1999).send, null, 'send nothing before the backoff has elapsed');
  const second = pickNext(s, 2000);
  assert.equal(JSON.stringify(second.send.payload), JSON.stringify(first.send.payload));
  assert.equal(second.send.payload.revision, 1);
  assert.equal(second.state.counters[A], 1);
  // identical even after a JSON round trip of the state (storage)
  const third = pickNext(JSON.parse(JSON.stringify(s)), 2000);
  assert.equal(JSON.stringify(third.send.payload), JSON.stringify(first.send.payload));
});

test('backoff 1000, 2000, 4000 ... capped at 60000; pickNext does not increase attempts', () => {
  let s = enqueue(emptyState(), 'updated', match(A));
  const waits = [];
  let now = 0;
  for (let i = 0; i < 9; i++) {
    const r = pickNext(s, now);
    assert.ok(r.send);
    assert.equal(r.state.pending[A].attempts, i);
    s = applyAnswer(r.state, A, r.send.payload.revision, { type: 'no_answer' }, now, ISO).state;
    assert.equal(s.pending[A].attempts, i + 1);
    waits.push(s.pending[A].notBefore - now);
    now = s.pending[A].notBefore;
  }
  assert.deepEqual(waits, [1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
});

test('ack stale revision 5 with sent 3 -> next pickNext sends 6', () => {
  let s = emptyState();
  for (let rev = 1; rev <= 2; rev++) {
    s = enqueue(s, 'updated', match(A));
    s = applyAnswer(pickNext(s, 0).state, A, rev, ack(rev), 0, ISO).state;
  }
  s = enqueue(s, 'updated', match(A, { v: 'latest' }));
  const r = pickNext(s, 0);
  assert.equal(r.send.payload.revision, 3);
  s = applyAnswer(r.state, A, r.send.payload.revision, ack(5, true), 0, ISO).state;
  assert.equal(s.counters[A], 5);
  assert.equal(s.pending[A].revision, null);
  const r2 = pickNext(s, 0);
  assert.equal(r2.send.payload.revision, 6);
  assert.equal(r2.send.payload.v, 'latest');
});

test('ack stale for a resent revision after a lost answer -> delivered', () => {
  let s = enqueue(emptyState(), 'updated', match(A));
  let r = pickNext(s, 0);
  s = applyAnswer(r.state, A, r.send.payload.revision, { type: 'no_answer' }, 0, ISO).state;
  r = pickNext(s, 1000);
  s = applyAnswer(r.state, A, r.send.payload.revision, ack(1, true), 1000, ISO).state;
  assert.equal(s.pending[A], undefined);
  assert.equal(s.counters[A], 1);
});

test('rate_limited retry_after 7 -> notBefore = now + 7000, no lastReject', () => {
  let s = enqueue(emptyState(), 'updated', match(A));
  const r = pickNext(s, 0);
  const out = applyAnswer(r.state, A, r.send.payload.revision, reject('rate_limited', { retry_after: 7 }), 5000, ISO);
  s = out.state;
  assert.equal(s.pending[A].notBefore, 12000);
  assert.equal(s.pending[A].revision, 1);
  assert.equal(s.lastReject, null);
  assert.deepEqual(out.effects, []);
  assert.equal(pickNext(s, 11999).send, null);
  assert.equal(pickNext(s, 12000).send.payload.revision, 1);
});

for (const code of ['unauthorized', 'forbidden']) {
  test(`${code} -> paused until resume, message stays unchanged`, () => {
    let s = enqueue(emptyState(), 'updated', match(A));
    const r = pickNext(s, 0);
    s = applyAnswer(r.state, A, r.send.payload.revision, reject(code), 0, ISO).state;
    assert.deepEqual(s.paused, { code, message: 'm-' + code });
    assert.equal(s.lastReject.code, code);
    assert.equal(s.pending[A].revision, 1);
    assert.equal(pickNext(s, 1e12).send, null);
    s = resume(s);
    assert.equal(s.paused, null);
    const r2 = pickNext(s, 0);
    assert.equal(JSON.stringify(r2.send.payload), JSON.stringify(r.send.payload));
  });
}

test('setup_fault -> paused with HTTP status, resume sets notBefore to 0', () => {
  let s = enqueue(emptyState(), 'updated', match(A));
  let r = pickNext(s, 0);
  s = applyAnswer(r.state, A, r.send.payload.revision, { type: 'no_answer' }, 0, ISO).state;
  r = pickNext(s, 1000);
  s = applyAnswer(r.state, A, r.send.payload.revision, { type: 'setup_fault', status: 404 }, 1000, ISO).state;
  assert.equal(s.paused.code, 'setup_fault');
  assert.match(s.paused.message, /404/);
  assert.equal(pickNext(s, 1e12).send, null);
  s = resume(s);
  assert.equal(s.pending[A].notBefore, 0);
  assert.equal(s.pending[A].revision, 1);
  assert.equal(pickNext(s, 0).send.payload.revision, 1);
});

test('inconsistent_result -> pending gone, lastReject set, counter stays', () => {
  let s = enqueue(emptyState(), 'updated', match(A));
  const r = pickNext(s, 0);
  s = applyAnswer(r.state, A, r.send.payload.revision, reject('inconsistent_result'), 0, ISO).state;
  assert.equal(s.pending[A], undefined);
  assert.deepEqual(s.lastReject, { code: 'inconsistent_result', message: 'm-inconsistent_result', at: ISO, matchId: A });
  assert.equal(s.counters[A], 1);
  s = enqueue(s, 'updated', match(A));
  assert.equal(pickNext(s, 0).send.payload.revision, 2);
});

test('lastReject.message is empty without message', () => {
  let s = enqueue(emptyState(), 'updated', match(A));
  s = applyAnswer(pickNext(s, 0).state, A, 1, { type: 'reject', code: 'too_old' }, 0, ISO).state;
  assert.equal(s.pending[A], undefined);
  assert.equal(s.lastReject.message, '');
});

for (const code of ['invalid_message', 'too_old', 'unknown_fixture', 'fixture_taken', 'unknown_player', 'player_conflict']) {
  test(`${code} -> discarded with lastReject`, () => {
    let s = enqueue(emptyState(), 'updated', match(A));
    const out = applyAnswer(pickNext(s, 0).state, A, 1, reject(code), 0, ISO);
    assert.equal(out.state.pending[A], undefined);
    assert.equal(out.state.lastReject.code, code);
    assert.deepEqual(out.effects, []);
  });
}

for (const code of ['unsupported_rules', 'unsupported_version', 'unsupported_capability', 'too_large']) {
  test(`${code} -> fit_again once (same revision), then discarded`, () => {
    let s = enqueue(emptyState(), 'updated', match(A));
    let r = pickNext(s, 0);
    let out = applyAnswer(r.state, A, r.send.payload.revision, reject(code), 0, ISO);
    assert.deepEqual(out.effects, ['refresh_capabilities', 'fit_again']);
    assert.equal(out.state.pending[A].fitTries, 1);
    assert.equal(out.state.pending[A].revision, 1);
    assert.equal(out.state.lastReject.code, code);
    r = pickNext(out.state, 0);
    assert.equal(r.send.payload.revision, 1);
    out = applyAnswer(r.state, A, r.send.payload.revision, reject(code), 0, ISO);
    assert.equal(out.state.pending[A], undefined);
    assert.equal(out.state.lastReject.code, code);
    assert.deepEqual(out.effects, ['refresh_capabilities']);
  });
}

// Replaced message: rev 1 sent, then enqueue v2 (revision null), then the old answer arrives.
function replacedInFlight() {
  const r = pickNext(enqueue(emptyState(), 'updated', match(A, { v: 1 })), 0);
  assert.equal(r.send.payload.revision, 1);
  return enqueue(r.state, 'updated', match(A, { v: 2 }));
}

test('R1: ack for a replaced message -> v2 stays and goes out as revision 2', () => {
  const out = applyAnswer(frozen(replacedInFlight()), A, 1, ack(1), 0, ISO);
  assert.deepEqual(out.effects, []);
  assert.equal(out.state.counters[A], 1);
  assert.equal(out.state.pending[A].revision, null);
  const r = pickNext(out.state, 0);
  assert.equal(r.send.payload.v, 2);
  assert.equal(r.send.payload.revision, 2);
});

test('R1b: ack for a replaced message raises the counter to at least the sent revision', () => {
  const s = replacedInFlight();
  s.counters[A] = 0; // e.g. lost counter state
  const out = applyAnswer(s, A, 1, ack(1), 0, ISO);
  assert.equal(out.state.counters[A], 1);
  assert.equal(pickNext(out.state, 0).send.payload.revision, 2);
});

test('R2: inconsistent_result for a replaced message -> v2 stays, no lastReject', () => {
  const s = replacedInFlight();
  const out = applyAnswer(frozen(s), A, 1, reject('inconsistent_result'), 0, ISO);
  assert.deepEqual(out.state, s);
  assert.deepEqual(out.effects, []);
  assert.equal(pickNext(out.state, 0).send.payload.v, 2);
});

test('R3: no_answer for a replaced message -> v2 without backoff', () => {
  const s = replacedInFlight();
  const out = applyAnswer(frozen(s), A, 1, { type: 'no_answer' }, 0, ISO);
  assert.equal(out.state.pending[A].attempts, 0);
  assert.equal(out.state.pending[A].notBefore, 0);
  assert.equal(pickNext(out.state, 0).send.payload.v, 2);
});

test('R4: stale ack for a replaced message only raises the counter', () => {
  const out = applyAnswer(frozen(replacedInFlight()), A, 1, ack(4, true), 0, ISO);
  assert.equal(out.state.counters[A], 4);
  assert.equal(pickNext(out.state, 0).send.payload.revision, 5);
});

test('R5: too_large for a replaced message -> no fit_again, v2 still has its fit attempt', () => {
  const s = replacedInFlight();
  let out = applyAnswer(frozen(s), A, 1, reject('too_large'), 0, ISO);
  assert.deepEqual(out.effects, []);
  assert.equal(out.state.pending[A].fitTries, 0);
  const r = pickNext(out.state, 0);
  out = applyAnswer(r.state, A, r.send.payload.revision, reject('too_large'), 0, ISO);
  assert.deepEqual(out.effects, ['refresh_capabilities', 'fit_again']);
  assert.equal(out.state.pending[A].match.v, 2);
});

test('replaced message with rate_limited -> delay also applies to v2', () => {
  const out = applyAnswer(frozen(replacedInFlight()), A, 1, reject('rate_limited', { retry_after: 7 }), 5000, ISO);
  assert.equal(out.state.pending[A].notBefore, 12000);
  assert.equal(out.state.lastReject, null);
  assert.equal(pickNext(out.state, 11999).send, null);
  assert.equal(pickNext(out.state, 12000).send.payload.v, 2);
});

test('replaced message with unauthorized -> paused, v2 stays unnumbered', () => {
  let s = applyAnswer(frozen(replacedInFlight()), A, 1, reject('unauthorized'), 0, ISO).state;
  assert.deepEqual(s.paused, { code: 'unauthorized', message: 'm-unauthorized' });
  assert.equal(s.lastReject.code, 'unauthorized');
  assert.equal(pickNext(s, 0).send, null);
  s = resume(s);
  const r = pickNext(s, 0);
  assert.equal(r.send.payload.v, 2);
  assert.equal(r.send.payload.revision, 2);
});

test('late answer to rev 1 while the replacement is in flight as rev 2 -> rev 2 untouched', () => {
  const r = pickNext(replacedInFlight(), 0);
  assert.equal(r.send.payload.revision, 2);
  const out = applyAnswer(frozen(r.state), A, 1, ack(1), 0, ISO);
  assert.equal(out.state.pending[A].revision, 2);
  const done = applyAnswer(out.state, A, 2, ack(2), 0, ISO);
  assert.equal(done.state.pending[A], undefined);
});

test('pickNext picks the oldest due message', () => {
  let s = enqueue(emptyState(), 'updated', match(A));
  s = enqueue(s, 'updated', match(B));
  let r = pickNext(s, 0);
  assert.equal(r.send.matchId, A);
  s = applyAnswer(r.state, A, r.send.payload.revision, { type: 'no_answer' }, 0, ISO).state;
  r = pickNext(s, 0);
  assert.equal(r.send.matchId, B, 'A waits in backoff');
  r = pickNext(r.state, 1000);
  assert.equal(r.send.matchId, A, 'A due again and older than B');
});

test('applyAnswer without pending -> unchanged, no effects', () => {
  const s = frozen(emptyState());
  const out = applyAnswer(s, A, 1, reject('inconsistent_result'), 0, ISO);
  assert.deepEqual(out.state, s);
  assert.deepEqual(out.effects, []);
});

test('input state is never mutated', () => {
  let s = enqueue(frozen(emptyState()), 'updated', frozen(match(A)));
  s = enqueue(frozen(s), 'updated', frozen(match(B)));
  let r = pickNext(frozen(s), 0);
  const answers = [{ type: 'no_answer' }, reject('rate_limited', { retry_after: 1 }), ack(9, true),
    reject('unsupported_rules'), reject('unauthorized'), { type: 'setup_fault', status: 400 }];
  let st = r.state;
  for (const a of answers) st = applyAnswer(frozen(st), A, 1, a, 0, ISO).state;
  st = resume(frozen(st));
  r = pickNext(frozen(st), 0);
  st = applyAnswer(frozen(r.state), r.send.matchId, r.send.payload.revision, ack(r.send.payload.revision), 0, ISO).state;
  st = applyAnswer(frozen(st), B, null, reject('invalid_message'), 0, ISO).state;
  assert.ok(st);
});

test('state survives a JSON round trip', () => {
  let s = enqueue(emptyState(), 'updated', match(A));
  s = enqueue(s, 'corrected', match(B));
  let r = pickNext(s, 0);
  s = applyAnswer(r.state, A, r.send.payload.revision, reject('unauthorized'), 0, ISO).state;
  s = applyAnswer(s, A, 1, reject('unsupported_rules'), 0, ISO).state;
  const copy = JSON.parse(JSON.stringify(s));
  assert.deepEqual(copy, s);
  const a = pickNext(resume(s), 0);
  const b = pickNext(resume(copy), 0);
  assert.deepEqual(b, a);
  assert.equal(a.send.type, 'match.updated');
});

test('refit replaces the match under the same revision, notBefore becomes 0', () => {
  let s = enqueue(emptyState(), 'updated', match(A, { v: 1 }));
  s = enqueue(s, 'updated', match(B));
  let r = pickNext(s, 0);
  let out = applyAnswer(r.state, A, 1, reject('too_large'), 0, ISO);
  const before = frozen({ ...out.state, pending: { ...out.state.pending, [A]: { ...out.state.pending[A], notBefore: 5000 } } });
  const after = refit(before, A, frozen(match(A, { v: 'fitted' })));
  const p = after.pending[A];
  assert.equal(p.match.v, 'fitted');
  assert.deepEqual(
    { revision: p.revision, attempts: p.attempts, fitTries: p.fitTries, seq: p.seq, kind: p.kind, notBefore: p.notBefore },
    { revision: 1, attempts: before.pending[A].attempts, fitTries: 1, seq: before.pending[A].seq, kind: 'updated', notBefore: 0 });
  assert.deepEqual(after.pending[B], before.pending[B]);
  assert.deepEqual(after.counters, before.counters);
  r = pickNext(after, 0);
  assert.equal(r.send.payload.revision, 1);
  assert.equal(r.send.payload.v, 'fitted');
});

test('refit without pending -> unchanged', () => {
  const s = frozen(emptyState());
  assert.deepEqual(refit(s, A, match(A)), s);
});
