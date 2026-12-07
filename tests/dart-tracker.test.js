'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createDartTracker } = require('../extension/lib/dart-tracker.js');

test('remembers the longest sequence', () => {
  const t = createDartTracker();
  t.observe('0:0:0', [20]);
  t.observe('0:0:0', [20, 5]);
  t.observe('0:0:0', [20, 5, 1]);
  assert.deepEqual(t.get('0:0:0'), [20, 5, 1]);
});

test('shorter or empty late observation does not overwrite', () => {
  const t = createDartTracker();
  t.observe('k', [20, 5, 1]);
  t.observe('k', []);
  t.observe('k', [20]);
  assert.deepEqual(t.get('k'), [20, 5, 1]);
});

test('differing sequence replaces the remembered one', () => {
  const t = createDartTracker();
  t.observe('k', [20, 5]);
  t.observe('k', [60]);
  assert.deepEqual(t.get('k'), [60]);
  t.observe('k', [60, 1]);
  assert.deepEqual(t.get('k'), [60, 1]);
});

test('sequences above 3 values are ignored, an empty sequence alone yields null', () => {
  const t = createDartTracker();
  t.observe('k', [1, 2, 3, 4]);
  assert.equal(t.get('k'), null);
  t.observe('e', []);
  assert.equal(t.get('e'), null);
  t.observe('k', [7]);
  t.observe('k', [7, 1, 1, 1]);
  assert.deepEqual(t.get('k'), [7]);
});

test('unknown key yields null', () => {
  assert.equal(createDartTracker().get('unknown'), null);
});

test('restore(snapshot()) yields the same get values, also via JSON', () => {
  const t = createDartTracker();
  t.observe('0:0:0', [20, 5]);
  t.observe('1:1:2', [60]);
  const u = createDartTracker();
  u.restore(JSON.parse(JSON.stringify(t.snapshot())));
  assert.deepEqual(u.get('0:0:0'), [20, 5]);
  assert.deepEqual(u.get('1:1:2'), [60]);
  assert.equal(u.get('x'), null);
});

test('restore replaces the previous state', () => {
  const t = createDartTracker();
  t.observe('a', [1]);
  const u = createDartTracker();
  u.observe('b', [2]);
  u.restore(t.snapshot());
  assert.equal(u.get('b'), null);
  assert.deepEqual(u.get('a'), [1]);
});

test('resetAll leert', () => {
  const t = createDartTracker();
  t.observe('a', [1]);
  t.resetAll();
  assert.equal(t.get('a'), null);
  assert.deepEqual(t.snapshot(), {});
});

test('get returns a copy', () => {
  const t = createDartTracker();
  t.observe('a', [1, 2]);
  t.get('a').push(99);
  assert.deepEqual(t.get('a'), [1, 2]);
  const src = [5];
  t.observe('b', src);
  src.push(6);
  assert.deepEqual(t.get('b'), [5]);
  const snap = t.snapshot();
  snap.a.push(7);
  assert.deepEqual(t.get('a'), [1, 2]);
});

test('sectors are stored with the scores, via snapshot/restore too', () => {
  const t = createDartTracker();
  t.observe('0:0:0', [20, 60], ['S20', 'T20']);
  assert.deepEqual(t.getSectors('0:0:0'), ['S20', 'T20']);
  const u = createDartTracker();
  u.restore(JSON.parse(JSON.stringify(t.snapshot())));
  assert.deepEqual(u.get('0:0:0'), [20, 60]);
  assert.deepEqual(u.getSectors('0:0:0'), ['S20', 'T20']);
});

test('incomplete or invalid sectors yield null, scores stay', () => {
  const t = createDartTracker();
  t.observe('a', [20, 60], ['S20', null]);
  assert.deepEqual(t.get('a'), [20, 60]);
  assert.equal(t.getSectors('a'), null);
  t.observe('b', [20], ['X9']);
  assert.equal(t.getSectors('b'), null);
  t.observe('c', [20]);
  assert.equal(t.getSectors('c'), null);
});

test('a longer observation replaces the sectors, a shorter prefix keeps them', () => {
  const t = createDartTracker();
  t.observe('a', [20], ['S20']);
  t.observe('a', [20, 60], ['S20', 'T20']);
  t.observe('a', [20], ['S20']);
  assert.deepEqual(t.getSectors('a'), ['S20', 'T20']);
});

test('restore of old state without sectors still works', () => {
  const t = createDartTracker();
  t.restore({ a: [20, 5] });
  assert.deepEqual(t.get('a'), [20, 5]);
  assert.equal(t.getSectors('a'), null);
});

test('thrower: latest observation wins, survives snapshot/restore, resetAll clears', () => {
  const t = createDartTracker();
  assert.equal(t.getThrower('0:0:0'), null);
  t.observeThrower('0:0:0', 'Taylor');
  t.observeThrower('0:0:0', 'Elite');
  t.observeThrower('0:1:0', '');
  t.observeThrower('0:1:1', null);
  assert.equal(t.getThrower('0:0:0'), 'Elite');
  assert.equal(t.getThrower('0:1:0'), null);
  const u = createDartTracker();
  u.restore(JSON.parse(JSON.stringify(t.snapshot())));
  assert.equal(u.getThrower('0:0:0'), 'Elite');
  assert.equal(u.get('thr:0:0:0'), null, 'thrower entries are no dart sequences');
  t.resetAll();
  assert.equal(t.getThrower('0:0:0'), null);
});
