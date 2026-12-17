'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSender, buildEnvelope } = require('../extension/lib/odmp-sender.js');
const { buildMatch } = require('../extension/lib/odmp-match.js');

const MATCH_ID = '6f1d2c9a-3b7e-4a4c-9e21-7d0b8f3a6c55';
const ISO = '2026-12-06T20:00:00+01:00';
const BASE = 'https://recv.example/odmp';
const CFG = { baseUrl: BASE, token: 'T', device: 'board-4' };
const SECRET = 'tok-SECRET-9f3a7c';
const FULL_CAPS = {
  protocol: ['odmp/1'],
  message_types: ['match.updated', 'match.completed', 'match.corrected'],
  detail_levels: ['result', 'visits', 'throws'],
  sides: { min: 2, max: 3 },
  players_per_side: { min: 1, max: 2 },
  rules: { start_scores: [301, 501], in: ['straight'], out: ['straight', 'double'], bull: ['25_50'] },
};
const T0 = 1_800_000_000_000;

// ---------- Matches ----------

function obs(over = {}) {
  return {
    matchId: MATCH_ID,
    playedAt: '2026-12-06T19:31:07+01:00',
    now: ISO,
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
const D3 = [60, 60, 20];
const D100 = [20, 60, 20];
const wonLeg = { perSide: [{ scores: [140, 140, 140, 81], darts: [D3, D3, D3, [20, 20, 41]] }, { scores: [100, 100, 100], darts: [D100, D100, D100] }] };

function built(o) {
  const r = buildMatch(o);
  assert.equal(r.error, undefined, r.error);
  return r.match;
}
// Snapshot 1: leg 2 running, side 2 threw 60, side 1 is up.
const snap1 = () => built(obs({ legs: [wonLeg, { perSide: [{ scores: [], darts: [] }, { scores: [60], darts: [[20, 20, 20]] }] }], nextSide: 1 }));
// Snapshot 2: side 1 added 100.
const snap2 = () => built(obs({ legs: [wonLeg, { perSide: [{ scores: [100], darts: [[20, 40, 40]] }, { scores: [60], darts: [[20, 20, 20]] }] }], nextSide: 2 }));

// ---------- Fakes ----------

function fakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]));
  return {
    map,
    async get(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      const out = {};
      for (const k of list) if (map.has(k)) out[k] = JSON.parse(map.get(k));
      return out;
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) map.set(k, JSON.stringify(v));
    },
    raw(k) { return map.has(k) ? JSON.parse(map.get(k)) : undefined; },
  };
}

function envelope(type, payload) {
  return JSON.stringify({ protocol: 'odmp/1', type, sent_at: ISO, source: { client: 'recv', version: '1' }, payload });
}
const json = (status, body, headers = {}) =>
  new Response(body, { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });
const ackRes = (revision, stale = false) => json(200, envelope('ack', { stale, revision }));
const rejectRes = (code, status = 200, extra = {}, headers = {}) =>
  json(status, envelope('reject', { code, message: 'm-' + code, ...extra }), headers);
const autoAck = (req) => ackRes(JSON.parse(req.body).payload.revision);

// messages / caps: lists of answers (response, function(req) or error to throw).
function fakeFetch({ messages = [], caps = [] } = {}) {
  const calls = [];
  const queues = { messages: [...messages], caps: [...caps] };
  const fn = async (url, init = {}) => {
    const req = { url, method: init.method || 'GET', headers: init.headers || {}, body: init.body };
    calls.push(req);
    const q = url.endsWith('/v1/capabilities') ? queues.caps : queues.messages;
    if (q.length === 0) throw new Error('unexpected call ' + req.method + ' ' + url);
    let r = q.shift();
    if (typeof r === 'function') r = await r(req);
    if (r instanceof Error) throw r;
    return r;
  };
  fn.calls = calls;
  fn.posts = () => calls.filter((c) => c.method === 'POST');
  fn.bodies = () => fn.posts().map((c) => JSON.parse(c.body));
  fn.queues = queues;
  return fn;
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

function setup({ storage, fetch, cfg = CFG, caps = FULL_CAPS, capsAt = 'fresh' } = {}) {
  const clock = { t: T0 };
  const init = {};
  if (cfg) init.odmpConfig = cfg;
  if (caps !== undefined && capsAt !== null) init.odmpCaps = { caps, fetchedAt: capsAt === 'fresh' ? T0 : capsAt };
  const st = storage || fakeStorage(init);
  const f = fetch || fakeFetch();
  const sender = createSender({ storage: st, fetch: f, now: () => clock.t, iso: () => ISO, version: '9.9.9' });
  return { sender, storage: st, fetch: f, clock };
}

const flush = () => new Promise((r) => setImmediate(r));

// ---------- Tests ----------

test('event -> exactly one POST with bearer token, envelope and revision 1', async () => {
  const { sender, fetch } = setup({ fetch: fakeFetch({ messages: [autoAck] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  const posts = fetch.posts();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, BASE + '/v1/messages');
  assert.equal(posts[0].headers.Authorization, 'Bearer T');
  assert.equal(posts[0].headers['Content-Type'], 'application/json; charset=utf-8');
  const body = JSON.parse(posts[0].body);
  assert.equal(body.protocol, 'odmp/1');
  assert.equal(body.type, 'match.updated');
  assert.equal(body.sent_at, ISO);
  assert.deepEqual(body.source, { client: 'odmp-dart-bridge', version: '9.9.9', device: 'board-4', system: 'dart-web' });
  assert.equal(body.payload.revision, 1);
  assert.equal(body.payload.match_id, MATCH_ID);
  assert.deepEqual(Object.keys(body), ['protocol', 'type', 'sent_at', 'source', 'payload']);
  assert.equal((await sender.getStatus()).queued, 0);
});

test('buildEnvelope builds the envelope in a fixed order', () => {
  const env = buildEnvelope({ type: 'match.updated', payload: { revision: 1 }, sentAt: ISO, version: '1.0', device: 'b' });
  assert.deepEqual(env, {
    protocol: 'odmp/1', type: 'match.updated', sent_at: ISO,
    source: { client: 'odmp-dart-bridge', version: '1.0', device: 'b', system: 'dart-web' }, payload: { revision: 1 },
  });
});

test('getStatus has exactly the agreed fields', async () => {
  const { sender } = setup();
  const st = await sender.getStatus();
  assert.deepEqual(Object.keys(st).sort(), ['capsFetchedAt', 'configured', 'lastReject', 'paused', 'queued', 'warning']);
  assert.deepEqual(st, { configured: true, paused: null, lastReject: null, queued: 0, capsFetchedAt: T0, warning: null });
});

test('Review Focus 4: visit 181 -> no fetch, warning, next valid snapshot gets revision 1', async () => {
  const { sender, fetch } = setup({ fetch: fakeFetch({ messages: [autoAck] }) });
  const bad = snap1();
  bad.legs[1].visits[0].score = 181;
  await sender.handleEvent({ kind: 'updated', match: bad });
  await sender.pump();
  assert.equal(fetch.calls.length, 0);
  const st = await sender.getStatus();
  assert.ok(st.warning.startsWith('Match discarded: '), st.warning);
  assert.equal(st.queued, 0);
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  assert.equal((await sender.getStatus()).warning, null, 'a valid enqueue clears the warning');
  await sender.pump();
  assert.equal(fetch.bodies()[0].payload.revision, 1);
});

test('won match as updated -> discarded with warning', async () => {
  const { sender, fetch } = setup();
  const won = built(obs({ legs: [wonLeg, wonLeg, wonLeg] }));
  assert.equal(won.result.outcome, 'won');
  await sender.handleEvent({ kind: 'updated', match: won });
  await sender.pump();
  assert.equal(fetch.calls.length, 0);
  assert.match((await sender.getStatus()).warning, /^Match discarded: /);
});

test('Review Focus 2: network error -> queue stays, new sender with the same storage sends byte-identically', async () => {
  const f1 = fakeFetch({ messages: [new TypeError('Failed to fetch')] });
  const a = setup({ fetch: f1 });
  await a.sender.handleEvent({ kind: 'updated', match: snap1() });
  await a.sender.pump();
  assert.equal(f1.posts().length, 1);
  assert.equal((await a.sender.getStatus()).queued, 1);
  assert.equal((await a.sender.getStatus()).paused, null);

  // Service worker restarted: new sender, same storage (via JSON).
  const f2 = fakeFetch({ messages: [autoAck] });
  const b = setup({ storage: a.storage, fetch: f2 });
  b.clock.t = T0 + 999;
  await b.sender.pump();
  assert.equal(f2.posts().length, 0, 'backoff of 1 s not yet elapsed');
  b.clock.t = T0 + 1000;
  await b.sender.pump();
  assert.equal(f2.posts().length, 1);
  assert.equal(f2.posts()[0].body, f1.posts()[0].body);
  assert.equal(JSON.parse(f2.posts()[0].body).payload.revision, 1);
  assert.equal((await b.sender.getStatus()).queued, 0);
});

test('401 -> paused unauthorized, resume sends the same message again', async () => {
  const { sender, fetch } = setup({ fetch: fakeFetch({ messages: [json(401, ''), autoAck] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  let st = await sender.getStatus();
  assert.equal(st.paused.code, 'unauthorized');
  assert.equal(st.lastReject.code, 'unauthorized');
  assert.equal(st.queued, 1);
  await sender.pump();
  assert.equal(fetch.posts().length, 1, 'paused: send nothing');
  await sender.resume();
  await sender.pump();
  assert.equal(fetch.posts().length, 2);
  assert.equal(fetch.posts()[1].body, fetch.posts()[0].body);
  st = await sender.getStatus();
  assert.equal(st.paused, null);
  assert.equal(st.queued, 0);
});

test('401 with reject body yields message', async () => {
  const { sender } = setup({ fetch: fakeFetch({ messages: [rejectRes('unauthorized', 401)] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  assert.deepEqual((await sender.getStatus()).paused, { code: 'unauthorized', message: 'm-unauthorized' });
});

test('403 -> paused forbidden', async () => {
  const { sender } = setup({ fetch: fakeFetch({ messages: [json(403, 'nope')] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  assert.equal((await sender.getStatus()).paused.code, 'forbidden');
});

test('429 with Retry-After: 3 -> second attempt only after 3 s', async () => {
  const { sender, fetch, clock } = setup({ fetch: fakeFetch({ messages: [rejectRes('rate_limited', 429, {}, { 'Retry-After': '3' }), autoAck] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  assert.equal(fetch.posts().length, 1);
  assert.equal((await sender.getStatus()).lastReject, null);
  clock.t = T0 + 2999;
  await sender.pump();
  assert.equal(fetch.posts().length, 1);
  clock.t = T0 + 3000;
  await sender.pump();
  assert.equal(fetch.posts().length, 2);
  assert.equal(fetch.posts()[1].body, fetch.posts()[0].body);
});

test('429 without header takes retry_after from the body', async () => {
  const { sender, fetch, clock } = setup({ fetch: fakeFetch({ messages: [rejectRes('rate_limited', 429, { retry_after: 5 }), autoAck] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  clock.t = T0 + 4999;
  await sender.pump();
  assert.equal(fetch.posts().length, 1);
  clock.t = T0 + 5000;
  await sender.pump();
  assert.equal(fetch.posts().length, 2);
});

test('ack stale revision 4 after revision 2 -> next body has revision 5', async () => {
  const { sender, fetch } = setup({ fetch: fakeFetch({ messages: [autoAck, ackRes(4, true), autoAck] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  await sender.handleEvent({ kind: 'updated', match: snap2() });
  await sender.pump();
  const revs = fetch.bodies().map((b) => b.payload.revision);
  assert.deepEqual(revs, [1, 2, 5]);
  assert.deepEqual(fetch.bodies()[2].payload.legs, snap2().legs);
  assert.equal((await sender.getStatus()).queued, 0);
});

test('token is in no stored value except odmpConfig', async () => {
  const cfg = { baseUrl: BASE, token: SECRET, device: 'board-4' };
  const { sender, storage, fetch, clock } = setup({
    cfg, capsAt: null,
    fetch: fakeFetch({
      caps: [json(200, JSON.stringify(FULL_CAPS)), json(500, '')],
      messages: [new TypeError('Failed to fetch'), json(500, ''), rejectRes('unsupported_capability'), rejectRes('inconsistent_result'),
        autoAck, json(401, envelope('reject', { code: 'unauthorized', message: 'kaputt' }))],
    }),
  });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  for (let i = 0; i < 6; i++) { clock.t += 120_000; await sender.pump(); }
  const bad = snap2(); bad.legs[1].visits[0].score = 181;
  await sender.handleEvent({ kind: 'updated', match: bad });
  await sender.handleEvent({ kind: 'updated', match: snap2() });
  clock.t += 120_000; await sender.pump();
  await sender.setConfig({ baseUrl: BASE, token: '', device: 'board-4' });
  const status = await sender.getStatus();
  assert.ok(fetch.calls.every((c) => c.headers.Authorization === 'Bearer ' + SECRET));
  assert.ok(fetch.calls.length >= 5);
  for (const [k, v] of storage.map) {
    if (k === 'odmpConfig') { assert.ok(v.includes(SECRET)); continue; }
    assert.ok(!v.includes(SECRET), 'Token in ' + k);
  }
  assert.ok(!JSON.stringify(status).includes(SECRET));
});

test('caps stale -> GET /v1/capabilities first, detail_levels visits -> no darts in the body', async () => {
  const caps = { ...FULL_CAPS, detail_levels: ['result', 'visits'] };
  const { sender, fetch } = setup({ capsAt: null, fetch: fakeFetch({ caps: [json(200, JSON.stringify(caps))], messages: [autoAck] }) });
  const m = snap1();
  assert.equal(m.detail_level, 'throws');
  await sender.handleEvent({ kind: 'updated', match: m });
  await sender.pump();
  assert.equal(fetch.calls.length, 2);
  assert.equal(fetch.calls[0].method, 'GET');
  assert.equal(fetch.calls[0].url, BASE + '/v1/capabilities');
  assert.equal(fetch.calls[0].headers.Authorization, 'Bearer T');
  const body = fetch.bodies()[0];
  assert.equal(body.payload.detail_level, 'visits');
  assert.ok(body.payload.legs.every((l) => l.visits.every((v) => !('darts' in v))));
  assert.equal((await sender.getStatus()).capsFetchedAt, T0);
});

test('caps fetch fails -> not fatal, sending continues anyway', async () => {
  const { sender, fetch } = setup({ capsAt: T0 - 2 * 86_400_000, fetch: fakeFetch({ caps: [new TypeError('offline')], messages: [autoAck] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  assert.equal(fetch.posts().length, 1);
  const st = await sender.getStatus();
  assert.equal(st.paused, null);
  assert.equal(st.capsFetchedAt, T0 - 2 * 86_400_000, 'old caps stay');
});

test('caps fetch with 401 pauses like unauthorized', async () => {
  const { sender, fetch } = setup({ capsAt: null, fetch: fakeFetch({ caps: [json(401, '')] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  assert.equal(fetch.posts().length, 0);
  const st = await sender.getStatus();
  assert.equal(st.paused.code, 'unauthorized');
  assert.equal(st.queued, 1);
});

test('unfitting per caps -> do not enqueue, warning "Match not sendable"', async () => {
  const { sender, fetch } = setup({ caps: { ...FULL_CAPS, sides: { min: 3, max: 3 } } });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  assert.equal(fetch.calls.length, 0);
  const st = await sender.getStatus();
  assert.equal(st.warning, 'Match not sendable: sides');
  assert.equal(st.queued, 0);
});

test('single in flight: two simultaneous pump() -> one request', async () => {
  const d = deferred();
  const { sender, fetch } = setup({ fetch: fakeFetch({ messages: [() => d.promise] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  const p1 = sender.pump();
  const p2 = sender.pump();
  await flush(); await flush();
  assert.equal(fetch.posts().length, 1);
  d.resolve(ackRes(1));
  await Promise.all([p1, p2]);
  assert.equal(fetch.posts().length, 1);
  assert.equal((await sender.getStatus()).queued, 0);
});

test('replaced message answered late -> newer one goes out with the next revision', async () => {
  const d = deferred();
  const { sender, fetch } = setup({ fetch: fakeFetch({ messages: [() => d.promise, autoAck] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  const p = sender.pump();
  for (let i = 0; i < 5 && fetch.posts().length === 0; i++) await flush();
  assert.equal(fetch.posts().length, 1);
  await sender.handleEvent({ kind: 'updated', match: snap2() }); // while rev 1 is in flight
  d.resolve(ackRes(1));
  await p;
  await sender.pump();
  const bodies = fetch.bodies();
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0].payload.revision, 1);
  assert.equal(bodies[1].payload.revision, 2);
  assert.deepEqual(bodies[1].payload.legs, snap2().legs);
  assert.equal((await sender.getStatus()).queued, 0);
});

test('fit_again: unsupported_capability -> caps refetched, same revision without darts', async () => {
  const caps = { ...FULL_CAPS, detail_levels: ['visits'] };
  const { sender, fetch } = setup({
    fetch: fakeFetch({ caps: [json(200, JSON.stringify(caps))], messages: [rejectRes('unsupported_capability'), autoAck] }),
  });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  assert.deepEqual(fetch.calls.map((c) => c.method), ['POST', 'GET', 'POST']);
  const [first, second] = fetch.bodies();
  assert.equal(first.payload.revision, 1);
  assert.equal(first.payload.detail_level, 'throws');
  assert.equal(second.payload.revision, 1);
  assert.equal(second.payload.detail_level, 'visits');
  assert.ok(second.payload.legs.every((l) => l.visits.every((v) => !('darts' in v))));
  const st = await sender.getStatus();
  assert.equal(st.queued, 0);
  assert.equal(st.lastReject.code, 'unsupported_capability');
});

test('413 -> too_large, caps refetched, retry under the same revision', async () => {
  const { sender, fetch } = setup({
    fetch: fakeFetch({ caps: [json(200, JSON.stringify(FULL_CAPS))], messages: [json(413, ''), autoAck] }),
  });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  assert.deepEqual(fetch.calls.map((c) => c.method), ['POST', 'GET', 'POST']);
  assert.deepEqual(fetch.bodies().map((b) => b.payload.revision), [1, 1]);
  assert.equal((await sender.getStatus()).lastReject.code, 'too_large');
});

test('fit_again and new caps do not fit -> discarded with warning', async () => {
  const caps = { ...FULL_CAPS, sides: { min: 3, max: 3 } };
  const { sender, fetch } = setup({ fetch: fakeFetch({ caps: [json(200, JSON.stringify(caps))], messages: [rejectRes('unsupported_rules')] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  assert.equal(fetch.posts().length, 1);
  const st = await sender.getStatus();
  assert.equal(st.queued, 0);
  assert.equal(st.warning, 'Match not sendable: sides');
  assert.equal(st.lastReject.code, 'unsupported_rules');
});

test('200 without valid body, 500 and 408 -> no answer, backoff', async () => {
  const { sender, fetch, clock } = setup({
    fetch: fakeFetch({ messages: [json(200, 'not json'), json(200, envelope('ack', { revision: 1 })), json(503, ''), json(408, ''), autoAck] }),
  });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  for (const wait of [0, 1000, 2000, 4000, 8000]) {
    clock.t += wait;
    await sender.pump();
  }
  assert.equal(fetch.posts().length, 5);
  assert.ok(fetch.posts().every((p) => p.body === fetch.posts()[0].body));
  const st = await sender.getStatus();
  assert.equal(st.paused, null);
  assert.equal(st.queued, 0);
});

for (const status of [400, 404, 405, 415]) {
  test(`HTTP ${status} -> setup fault, paused with status`, async () => {
    const { sender, fetch } = setup({ fetch: fakeFetch({ messages: [json(status, '')] }) });
    await sender.handleEvent({ kind: 'updated', match: snap1() });
    await sender.pump();
    await sender.pump();
    assert.equal(fetch.posts().length, 1);
    const st = await sender.getStatus();
    assert.equal(st.paused.code, 'setup_fault');
    assert.match(st.paused.message, new RegExp(String(status)));
  });
}

test('HTTP 400 with valid reject body -> handled as reject, queue not paused', async () => {
  const { sender, fetch } = setup({ fetch: fakeFetch({ messages: [rejectRes('invalid_message', 400)] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  assert.equal(fetch.posts().length, 1);
  const st = await sender.getStatus();
  assert.equal(st.paused, null);
  assert.equal(st.queued, 0);
  assert.equal(st.lastReject.code, 'invalid_message');
});

test('match.corrected is sent as match.completed without the capability', async () => {
  const caps = { ...FULL_CAPS, message_types: ['match.updated', 'match.completed'] };
  const { sender, fetch } = setup({ caps, fetch: fakeFetch({ messages: [autoAck] }) });
  await sender.handleEvent({ kind: 'corrected', match: built(obs({ legsToWin: 1, legs: [wonLeg] })) });
  await sender.pump();
  assert.equal(fetch.bodies()[0].type, 'match.completed');
  assert.equal((await sender.getStatus()).queued, 0);
});

test('reject with 200 (inconsistent_result) -> discarded, lastReject visible', async () => {
  const { sender } = setup({ fetch: fakeFetch({ messages: [rejectRes('inconsistent_result')] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  const st = await sender.getStatus();
  assert.equal(st.queued, 0);
  assert.equal(st.lastReject.code, 'inconsistent_result');
  assert.equal(st.lastReject.message, 'm-inconsistent_result');
});

test('not configured -> enqueue without sending, after setConfig it is sent', async () => {
  const { sender, fetch, storage } = setup({ cfg: null, fetch: fakeFetch({ caps: [json(200, JSON.stringify(FULL_CAPS))], messages: [autoAck] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  assert.equal(fetch.calls.length, 0);
  let st = await sender.getStatus();
  assert.equal(st.configured, false);
  assert.equal(st.queued, 1);
  const r = await sender.setConfig({ baseUrl: ' https://recv.example/odmp/ ', token: ' T ', device: 'board-4' });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(storage.raw('odmpConfig'), CFG);
  await sender.pump();
  assert.equal(fetch.posts().length, 1);
  st = await sender.getStatus();
  assert.equal(st.configured, true);
  assert.equal(st.queued, 0);
});

test('setConfig invalid -> error, nothing stored, error without token', async () => {
  const { sender, storage } = setup();
  const r = await sender.setConfig({ baseUrl: 'http://x', token: SECRET, device: '' });
  assert.equal(r.ok, false);
  assert.ok(r.errors.length >= 2);
  assert.ok(!JSON.stringify(r).includes(SECRET));
  assert.deepEqual(storage.raw('odmpConfig'), CFG);
});

test('new token during pause -> resume, sending continues', async () => {
  const { sender, fetch } = setup({ fetch: fakeFetch({ caps: [json(200, JSON.stringify(FULL_CAPS))], messages: [json(401, ''), autoAck] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  assert.equal((await sender.getStatus()).paused.code, 'unauthorized');
  const r = await sender.setConfig({ ...CFG, token: 'T2' });
  assert.equal(r.ok, true);
  assert.equal((await sender.getStatus()).paused, null);
  await sender.pump();
  assert.equal(fetch.posts()[1].headers.Authorization, 'Bearer T2');
  assert.equal(fetch.posts()[1].body, fetch.posts()[0].body);
});

test('same configuration during pause -> stays paused', async () => {
  const { sender } = setup({ fetch: fakeFetch({ messages: [json(401, '')] }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  await sender.setConfig({ ...CFG, device: 'board-5' });
  assert.equal((await sender.getStatus()).paused.code, 'unauthorized');
});

// ---------- rate_limited: wait clamped to 1..3600 s, never rapid-fire ----------

// Permanently throttling server: every answer 429 with headers/body.
function rateLimiter(headers, body = {}, status = 429) {
  return Array.from({ length: 10 }, () => rejectRes('rate_limited', status, body, headers));
}

// Returns the effective wait in ms and checks: exactly one POST per pump(), no attempt before it.
async function observedDelay(headers, body, status) {
  const { sender, fetch, clock, storage } = setup({ fetch: fakeFetch({ messages: rateLimiter(headers, body, status) }) });
  await sender.handleEvent({ kind: 'updated', match: snap1() });
  await sender.pump();
  assert.equal(fetch.posts().length, 1, 'exactly one POST per pump() with a throttling server');
  await sender.pump();
  assert.equal(fetch.posts().length, 1, 'even another pump() does not send before expiry');
  const delay = storage.raw('odmpOutbox').pending[MATCH_ID].notBefore - T0;
  clock.t = T0 + delay - 1;
  await sender.pump();
  assert.equal(fetch.posts().length, 1, 'no attempt before expiry');
  clock.t = T0 + delay;
  await sender.pump();
  assert.equal(fetch.posts().length, 2, 'exactly one attempt after expiry');
  assert.equal(fetch.posts()[1].body, fetch.posts()[0].body);
  return delay;
}

const rfc = (ms) => new Date(ms).toUTCString(); // IMF-fixdate, z. B. "Tue, 15 Jan 2027 08:00:00 GMT"

for (const [label, header, expected] of [
  ['Retry-After: 0 -> 1 s', '0', 1000],
  ['Retry-After: "3.5" (invalid) -> 1 s', '3.5', 1000],
  ['Retry-After: "-5" (invalid) -> 1 s', '-5', 1000],
  ['Retry-After: "1.5" (invalid) -> 1 s', '1.5', 1000],
  ['Retry-After: Unsinn -> 1 s', 'bald 12', 1000],
  ['Retry-After: huge -> 3600 s', '99999999999999999999', 3_600_000],
  ['Retry-After: 7200 -> 3600 s', '7200', 3_600_000],
  ['Retry-After: HTTP date in the past -> 1 s', rfc(T0 - 60_000), 1000],
  ['Retry-After: HTTP-Datum in 42 s -> 42 s', rfc(T0 + 42_000), 42_000],
  ['Retry-After: date without GMT (not IMF-fixdate) -> 1 s', '2027-01-15T08:00:00Z', 1000],
]) {
  test('429 ' + label, async () => {
    assert.equal(await observedDelay({ 'Retry-After': header }), expected);
  });
}

for (const [label, value, expected] of [
  ['0 -> 1 s', 0, 1000],
  ['2.5 -> 1 s', 2.5, 1000],
  ['-3 -> 1 s', -3, 1000],
  ['"5" (not a number) -> 1 s', '5', 1000],
  ['huge -> 3600 s', 1e20, 3_600_000],
  ['6 -> 6 s', 6, 6000],
]) {
  test('429 without header, body retry_after ' + label, async () => {
    assert.equal(await observedDelay({}, { retry_after: value }), expected);
  });
}

test('429 invalid header, valid body -> body applies', async () => {
  assert.equal(await observedDelay({ 'Retry-After': '3.5' }, { retry_after: 4 }), 4000);
});

test('rate_limited with 200 and retry_after 0 -> 1 s, one POST per pump()', async () => {
  assert.equal(await observedDelay({}, { retry_after: 0 }, 200), 1000);
});

test('lost visit (order of play broken) -> result only is sent, with a warning', async () => {
  const { sender, fetch } = setup({ fetch: fakeFetch({ messages: [autoAck] }) });
  const m = snap2();
  m.legs[0].starter_side = 2; // same visits, but the order of play no longer fits
  await sender.handleEvent({ kind: 'updated', match: m });
  const st = await sender.getStatus();
  assert.match(st.warning, /^Visits dropped, result only: .*order of play/);
  assert.equal(st.queued, 1);
  await sender.pump();
  const sent = fetch.bodies()[0].payload;
  assert.equal(sent.detail_level, 'result');
  assert.equal(sent.legs, undefined);
  assert.deepEqual(sent.result, m.result);
});
