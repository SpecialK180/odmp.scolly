'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseMode } = require('../extension/lib/mode-parser.js');

test('Best Of 5, D-Out', () => {
  assert.deepEqual(parseMode('501 ∙ Best Of 5 legs ∙ D-Out'),
    { startScore: 501, format: 'best_of', legsToWin: 3, out: 'double' });
});

test('Race To 3, S-Out', () => {
  assert.deepEqual(parseMode('301 ∙ Race To 3 legs ∙ S-Out'),
    { startScore: 301, format: 'first_to', legsToWin: 3, out: 'straight' });
});

test('First To 2', () => {
  const m = parseMode('First To 2');
  assert.equal(m.format, 'first_to');
  assert.equal(m.legsToWin, 2);
});

test('Best Of 7 -> 4 Legs, case-insensitive', () => {
  const m = parseMode('701 best of 7 legs');
  assert.equal(m.startScore, 701);
  assert.equal(m.legsToWin, 4);
});

test('Out-Varianten', () => {
  assert.equal(parseMode('501 Double Out').out, 'double');
  assert.equal(parseMode('501 Straight Out').out, 'straight');
  assert.equal(parseMode('501 Master Out').out, 'master');
  assert.equal(parseMode('501 M-Out').out, 'master');
});

test('garbage yields defaults', () => {
  const d = { startScore: 501, format: 'best_of', legsToWin: 3, out: 'double' };
  assert.deepEqual(parseMode('xyz ???'), d);
  assert.deepEqual(parseMode(''), d);
  assert.deepEqual(parseMode(undefined), d);
});
