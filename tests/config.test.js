'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateConfig } = require('../extension/lib/config.js');

const ok = (over = {}) => ({ baseUrl: 'https://x.example', token: 'tok-123', device: 'Board 1', ...over });

test('valid configuration', () => {
  const r = validateConfig(ok());
  assert.equal(r.ok, true);
  assert.deepEqual(r.cfg, ok());
});

test('http:// is rejected', () => {
  const r = validateConfig(ok({ baseUrl: 'http://x' }));
  assert.equal(r.ok, false);
  assert.equal(r.errors.length, 1);
});

test('trailing slashes removed, scheme case-insensitive', () => {
  assert.equal(validateConfig(ok({ baseUrl: 'https://x.example/' })).cfg.baseUrl, 'https://x.example');
  assert.equal(validateConfig(ok({ baseUrl: ' HTTPS://x.example/api// ' })).cfg.baseUrl, 'HTTPS://x.example/api');
});

test('baseUrl with spaces or without host rejected', () => {
  assert.equal(validateConfig(ok({ baseUrl: 'https://x .example' })).ok, false);
  assert.equal(validateConfig(ok({ baseUrl: '' })).ok, false);
});

test('empty token rejected, token is trimmed', () => {
  assert.equal(validateConfig(ok({ token: '   ' })).ok, false);
  assert.equal(validateConfig(ok({ token: '  abc ' })).cfg.token, 'abc');
});

test('device: 40 characters ok, 41 error, empty error, control characters error', () => {
  assert.equal(validateConfig(ok({ device: 'a'.repeat(40) })).ok, true);
  assert.equal(validateConfig(ok({ device: 'a'.repeat(41) })).ok, false);
  assert.equal(validateConfig(ok({ device: '  ' })).ok, false);
  assert.equal(validateConfig(ok({ device: 'a\nb' })).ok, false);
  assert.equal(validateConfig(ok({ device: 'a\u007fb' })).ok, false);
});

test('device counts code points', () => {
  assert.equal(validateConfig(ok({ device: '🎯'.repeat(40) })).ok, true);
  assert.equal(validateConfig(ok({ device: '🎯'.repeat(41) })).ok, false);
});

test('several errors at once, token never in messages', () => {
  const r = validateConfig({ baseUrl: 'http://x', token: '', device: 'a'.repeat(41) });
  assert.equal(r.ok, false);
  assert.equal(r.errors.length, 3);
  const r2 = validateConfig({ baseUrl: 'ftp://secret-token', token: 'secret-token', device: '' });
  assert.equal(r2.ok, false);
  assert.ok(!r2.errors.some((e) => e.includes('secret-token')));
});

test('missing fields and wrong types', () => {
  const r = validateConfig({});
  assert.equal(r.ok, false);
  assert.equal(r.errors.length, 3);
  assert.equal(validateConfig(null).ok, false);
});

test('token with control characters or characters outside Latin-1 is rejected', () => {
  for (const token of ['ab\ncd', 'ab\u0000cd', 'ab\u007fcd', 'tok\u20acn', 'tok\u0100n']) {
    const r = validateConfig(ok({ token }));
    assert.equal(r.ok, false, JSON.stringify(token));
    assert.ok(r.errors.some((e) => e.includes('token')));
    assert.ok(!r.errors.some((e) => e.includes('cd')));
  }
  assert.equal(validateConfig(ok({ token: 't\u00f6k-123' })).ok, true);
});
