'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');

const dir = path.join(__dirname, '..', 'extension');
const html = fs.readFileSync(path.join(dir, 'popup.html'), 'utf8');
const code = fs.readFileSync(path.join(dir, 'popup.js'), 'utf8');

const flush = () => new Promise((r) => setImmediate(r));

function load({ stored = {}, status = {}, answers = {} } = {}) {
  const dom = new JSDOM(html, { runScripts: 'outside-only' });
  const w = dom.window;
  const sent = [];
  const timers = [];
  const state = { status, answers, lastError: undefined };
  w.setInterval = (fn) => { timers.push(fn); return timers.length; };
  w.chrome = {
    runtime: {
      get lastError() { return state.lastError; },
      getManifest: () => ({ version: '9.9.9' }),
      sendMessage: (msg, cb) => {
        sent.push(msg);
        const a = msg.type === 'ODMP_STATUS' ? state.status : state.answers[msg.type];
        if (a === undefined) { state.lastError = { message: 'no receiver' }; cb(undefined); state.lastError = undefined; }
        else cb(a);
      },
    },
    storage: { local: {
      get: (keys, cb) => cb(keys === null ? { ...stored } : { ...stored }),
      set: (_o, cb) => cb && cb(),
      remove: (_k, cb) => cb && cb(),
    } },
  };
  w.eval(code);
  return { w, d: w.document, sent, timers, state };
}

const PAUSED = {
  configured: true, queued: 3,
  paused: { code: 'auth', message: 'Token <img src=x onerror="window.pwned=1"> rejected' },
  lastReject: { code: 'bad', message: '<b>boom</b>', at: 1, matchId: 'm' },
  capsFetchedAt: null, warning: '<i>warn</i>',
};

test('status: paused, reject, warning as text', async () => {
  const { w, d } = load({ status: PAUSED });
  await flush();
  const txt = d.getElementById('odmpStatus').textContent;
  assert.match(txt, /Configured: yes/);
  assert.match(txt, /Queue: 3/);
  assert.match(txt, /Paused: auth – Token <img src=x onerror="window.pwned=1"> rejected/);
  assert.match(txt, /Last reject: bad – <b>boom<\/b>/);
  assert.match(txt, /Capabilities: not loaded yet/);
  assert.match(txt, /Warning: <i>warn<\/i>/);
  assert.equal(d.querySelector('#odmpStatus img, #odmpStatus b, #odmpStatus i'), null);
  assert.equal(w.pwned, undefined);
});

test('resume button sends ODMP_RESUME and refreshes', async () => {
  const { d, sent } = load({ status: PAUSED, answers: { ODMP_RESUME: { ok: true } } });
  await flush();
  const btn = d.getElementById('resume');
  assert.ok(btn && btn.style.display !== 'none');
  const before = sent.filter((m) => m.type === 'ODMP_STATUS').length;
  btn.click();
  await flush();
  assert.ok(sent.some((m) => m.type === 'ODMP_RESUME'));
  assert.equal(sent.filter((m) => m.type === 'ODMP_STATUS').length, before + 1);
});

test('without pause no resume button, capabilities date, interval refreshes', async () => {
  const { d, state, timers } = load({ status: { configured: false, queued: 0, paused: null, lastReject: null, capsFetchedAt: 1700000000000, warning: null } });
  await flush();
  assert.equal(d.getElementById('resume').style.display, 'none');
  const txt = d.getElementById('odmpStatus').textContent;
  assert.match(txt, /Configured: no/);
  assert.doesNotMatch(txt, /Paused|Last reject|Warning|not loaded yet/);
  assert.match(txt, /Capabilities: \S/);
  state.status = { ...state.status, queued: 7 };
  timers.forEach((f) => f());
  await flush();
  assert.match(d.getElementById('odmpStatus').textContent, /Queue: 7/);
});

test('no answer: status unavailable', async () => {
  const { d } = load({ status: undefined });
  await flush();
  assert.match(d.getElementById('odmpStatus').textContent, /Status unavailable/);
});

test('form is prefilled from odmpConfig', async () => {
  const { d } = load({ stored: { odmpConfig: { baseUrl: 'https://r.test', token: 'sekret', device: 'board-9' } }, status: PAUSED });
  await flush();
  assert.equal(d.getElementById('baseUrl').value, 'https://r.test');
  assert.equal(d.getElementById('token').value, 'sekret');
  assert.equal(d.getElementById('device').value, 'board-9');
  assert.equal(d.getElementById('token').type, 'password');
  assert.equal(d.getElementById('device').maxLength, 40);
  assert.doesNotMatch(d.getElementById('odmpStatus').textContent, /sekret/);
});

test('saving with errors shows them line by line', async () => {
  const { d, sent } = load({ status: PAUSED, answers: { ODMP_CONFIG: { ok: false, errors: ['baseUrl: <b>x</b>', 'device empty'] } } });
  await flush();
  d.getElementById('baseUrl').value = 'http://x';
  d.getElementById('token').value = 'tok';
  d.getElementById('device').value = 'd';
  d.getElementById('save').click();
  await flush();
  const msg = sent.find((m) => m.type === 'ODMP_CONFIG');
  assert.equal(JSON.stringify(msg.cfg), JSON.stringify({ baseUrl: 'http://x', token: 'tok', device: 'd' }));
  const el = d.getElementById('saveResult');
  assert.equal(el.textContent, 'baseUrl: <b>x</b>\ndevice empty');
  assert.equal(el.querySelector('b'), null);
  assert.doesNotMatch(d.getElementById('odmpStatus').textContent, /tok\b/);
});

test('saving successfully shows a message, token stays', async () => {
  const { d } = load({ status: PAUSED, answers: { ODMP_CONFIG: { ok: true } } });
  await flush();
  d.getElementById('token').value = 'tok';
  d.getElementById('save').click();
  await flush();
  assert.equal(d.getElementById('saveResult').textContent, 'Settings saved!');
  assert.equal(d.getElementById('token').value, 'tok');
});

test('saving without an answer shows status unavailable', async () => {
  const { d } = load({ status: PAUSED });
  await flush();
  d.getElementById('save').click();
  await flush();
  assert.match(d.getElementById('saveResult').textContent, /unavailable/);
});
