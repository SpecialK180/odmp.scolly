// Outbox reducer: pure state machine behind the persistent queue (PROTOCOL 9 rules 1-3, 9, 10; 13).
// All functions return a new state and never mutate their input. The state is JSON-safe.
// IIFE: classic scripts share the global let/const scope, only the exports escape.
// pickNext marks nothing as "in flight" (no single-flight): callers must not call it concurrently,
// but send one message and wait for applyAnswer before picking the next.
// applyAnswer receives the sent revision (payload.revision): an answer to a message that has meanwhile
// been replaced via enqueue (rule 9) must not hit the replacement.
(function () {
'use strict';

// OutboxState = { counters: { [matchId]: number }, pending: { [matchId]: Pending },
//   paused: { code, message } | null, lastReject: { code, message, at, matchId } | null, nextSeq: number }
// Pending = { kind, match, revision: number|null, attempts, notBefore, fitTries, seq }
// seq: insertion order (from state.nextSeq) so pickNext stably picks the oldest due message.

const BACKOFF_BASE_MS = 1000;
const BACKOFF_MAX_MS = 60000;
const PAUSE_CODES = ['unauthorized', 'forbidden'];
const FIT_CODES = ['unsupported_version', 'unsupported_capability', 'unsupported_rules', 'too_large'];

function clone(state) {
  return JSON.parse(JSON.stringify(state));
}

function emptyState() {
  return { counters: {}, pending: {}, paused: null, lastReject: null, nextSeq: 1 };
}

// Rule 9: a new message replaces every older unanswered one of the same match, sent or not.
function enqueue(state, kind, match) {
  const s = clone(state);
  const seq = s.nextSeq || 1;
  s.nextSeq = seq + 1;
  s.pending[match.match_id] = {
    kind, match: clone(match), revision: null, attempts: 0, notBefore: 0, fitTries: 0, seq,
  };
  return s;
}

// revision as the first member so the payload is built deterministically from match + revision.
function buildPayload(match, revision) {
  const payload = { revision };
  for (const key of Object.keys(match)) {
    if (key !== 'revision') payload[key] = match[key];
  }
  return payload;
}

// Rule 2: the revision is assigned on the first send and stays; retries are byte-identical.
function pickNext(state, now) {
  if (state.paused) return { state, send: null };
  let best = null;
  for (const [matchId, p] of Object.entries(state.pending)) {
    if (p.notBefore > now) continue;
    if (!best || p.seq < best.p.seq) best = { matchId, p };
  }
  if (!best) return { state, send: null };
  const s = clone(state);
  const p = s.pending[best.matchId];
  if (p.revision === null) {
    p.revision = (s.counters[best.matchId] || 0) + 1;
    s.counters[best.matchId] = p.revision;
  }
  return {
    state: s,
    send: { matchId: best.matchId, type: 'match.' + p.kind, payload: buildPayload(p.match, p.revision) },
  };
}

function setReject(s, matchId, answer, iso) {
  s.lastReject = { code: answer.code, message: answer.message || '', at: iso, matchId };
}

function rateLimitDelay(answer) {
  const secs = Number.isFinite(answer.retry_after) && answer.retry_after >= 0 ? answer.retry_after : 1;
  return secs * 1000;
}

// Answer to a message that enqueue has meanwhile replaced (rule 9; revision null always counts
// as replaced): the replacement stays untouched. Only counters and global effects apply.
function applyToReplaced(state, matchId, sentRevision, answer, now, iso) {
  const s = clone(state);
  const p = s.pending[matchId];
  if (answer.type === 'ack') {
    // The receiver holds at least answer.revision (with stale: false that is the sent one).
    const held = Math.max(answer.revision || 0, answer.stale ? 0 : (sentRevision || 0));
    s.counters[matchId] = Math.max(s.counters[matchId] || 0, held);
  } else if (answer.type === 'setup_fault') {
    s.paused = { code: 'setup_fault', message: 'HTTP status ' + answer.status + ' without a valid answer' };
  } else if (answer.type === 'reject' && answer.code === 'rate_limited') {
    p.notBefore = Math.max(p.notBefore, now + rateLimitDelay(answer));
  } else if (answer.type === 'reject' && PAUSE_CODES.includes(answer.code)) {
    setReject(s, matchId, answer, iso);
    s.paused = { code: answer.code, message: answer.message || '' };
  } else {
    // no_answer, discard and fit rejects only concern the replaced message.
    return { state, effects: [] };
  }
  return { state: s, effects: [] };
}

// sentRevision: payload.revision of the sent message that answer responds to.
function applyAnswer(state, matchId, sentRevision, answer, now, iso) {
  if (!state.pending[matchId]) return { state, effects: [] };
  if (state.pending[matchId].revision === null || state.pending[matchId].revision !== sentRevision) {
    return applyToReplaced(state, matchId, sentRevision, answer, now, iso);
  }
  const s = clone(state);
  const p = s.pending[matchId];
  const effects = [];

  if (answer.type === 'ack') {
    // A duplicate already sent without an answer is answered with stale: true (rule 11):
    // then our own revision arrived, not a foreign one (rule 2 only applies to the first send).
    const duplicate = answer.stale && p.attempts > 0 && answer.revision === p.revision;
    if (!answer.stale || duplicate) {
      delete s.pending[matchId];
    } else {
      s.counters[matchId] = Math.max(s.counters[matchId] || 0, answer.revision);
      p.revision = null;
      p.attempts = 0; // the next revision is sent for the first time
      p.notBefore = 0;
    }
  } else if (answer.type === 'no_answer') {
    p.attempts += 1;
    p.notBefore = now + Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** (p.attempts - 1));
  } else if (answer.type === 'setup_fault') {
    s.paused = { code: 'setup_fault', message: 'HTTP status ' + answer.status + ' without a valid answer' };
  } else if (answer.type === 'reject') {
    const code = answer.code;
    if (code === 'rate_limited') {
      p.notBefore = now + rateLimitDelay(answer);
    } else if (PAUSE_CODES.includes(code)) {
      setReject(s, matchId, answer, iso);
      s.paused = { code, message: answer.message || '' };
    } else if (FIT_CODES.includes(code)) {
      setReject(s, matchId, answer, iso);
      effects.push('refresh_capabilities');
      if (p.fitTries === 0) {
        p.fitTries = 1;
        effects.push('fit_again');
      } else {
        delete s.pending[matchId];
      }
    } else {
      // invalid_message, inconsistent_result, too_old, unknown_fixture, fixture_taken, unknown_player,
      // player_conflict and unknown codes: discard, never silently (lastReject shows it).
      setReject(s, matchId, answer, iso);
      delete s.pending[matchId];
    }
  } else {
    return { state, effects: [] };
  }
  return { state: s, effects };
}

// After a token change: resume sending, everything due immediately, revisions unchanged.
function resume(state) {
  const s = clone(state);
  s.paused = null;
  for (const p of Object.values(s.pending)) p.notBefore = 0;
  return s;
}

// After fit_again (rule 10): replace the waiting match with the adjusted one, under the same revision.
// attempts, fitTries and seq stay; notBefore 0 so the adjusted state is due immediately.
function refit(state, matchId, match) {
  if (!state.pending[matchId]) return state;
  const s = clone(state);
  s.pending[matchId].match = clone(match);
  s.pending[matchId].notBefore = 0;
  return s;
}

const api = { emptyState, enqueue, pickNext, applyAnswer, resume, refit };
if (typeof module !== 'undefined') module.exports = api;
else globalThis.OdmpBridge = Object.assign(globalThis.OdmpBridge || {}, api);
})();
