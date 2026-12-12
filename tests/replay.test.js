'use strict';
// tools/replay/replay.mjs against a synthetic recording (tests/helpers/dart-dom.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { validateMatch } = require('../extension/lib/odmp-validate.js');
const { renderDartPage, cur } = require('./helpers/dart-dom.js');

const SCRIPT = path.join(__dirname, '..', 'tools', 'replay', 'replay.mjs');
const MODE = '101 ∙ Best Of 3 legs ∙ D-Out';
const P = (names, legs, extra = {}) => ({ names: [].concat(names), legs, throws: null, ...extra });

// Short duel: visits, leg win by Anna (WinnerTile), start of leg 2.
const STATES = [
  { active: 0, panels: [P('Anna', [[cur(0)]], { throws: [] }), P('Ben', [[cur(0)]])] },
  { active: 0, panels: [P('Anna', [[cur(60)]], { throws: [20, 20, 20] }), P('Ben', [[cur(0)]])] },
  { active: 1, panels: [P('Anna', [[60, cur(0)]]), P('Ben', [[cur(0)]], { throws: [] })] },
  { active: 1, panels: [P('Anna', [[60, cur(0)]]), P('Ben', [[cur(45)]], { throws: [15, 15, 15] })] },
  { active: 0, panels: [P('Anna', [[60, cur(0)]], { throws: [] }), P('Ben', [[45, cur(0)]])] },
  { active: 0, panels: [P('Anna', [[60, cur(21)]], { throws: [1, 20] }), P('Ben', [[45, cur(0)]])] },
  { active: 0, winner: 0, panels: [P('Anna', [[60, cur(41)]], { throws: [1, 20, 20] }), P('Ben', [[45, cur(0)]])] },
  {
    active: 1,
    panels: [P('Anna', [[60, 41], [cur(0)]], { wonLegs: 1 }), P('Ben', [[45], [cur(0)]], { throws: [] })],
  },
];

function writeRecording(dir) {
  const snapshots = STATES.map((s, i) => ({
    t: i * 1000,
    iso: new Date(Date.UTC(2026, 11, 6, 12, 0, i)).toISOString(),
    url: 'https://game.scoliadarts.com/game/1',
    event: 'poll',
    html: '<body>' + renderDartPage({ mode: MODE, layout: 'vertical', winner: -1, ...s }) + '</body>',
  }));
  const file = path.join(dir, 'snapshots.json');
  fs.writeFileSync(file, JSON.stringify({ exportedAt: new Date().toISOString(), snapshots }));
  return file;
}

const run = (...args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' });

test('replay: synthetic recording yields valid ODMP events, exit 0', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odmp-replay-'));
  try {
    const file = writeRecording(dir);
    const out = path.join(dir, 'events.json');
    const r = run(file, '--out', out);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const events = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.ok(events.length > 0, 'no events produced');
    for (const e of events) {
      assert.ok(['updated', 'completed', 'corrected'].includes(e.kind), e.kind);
      assert.deepEqual(validateMatch(e.match, 'match.' + e.kind), []);
    }
    assert.match(r.stdout, /updated/);
    assert.match(r.stdout, new RegExp(`${events.length}/${events.length} events valid`));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('replay: --polls is accepted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odmp-replay-'));
  try {
    const r = run(writeRecording(dir), '--polls', '2');
    assert.equal(r.status, 0, r.stdout + r.stderr);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('replay: without argument usage and exit code 1', () => {
  const r = run();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /Usage/);
});

test('replay: --coverage reports what the recording contains and what is missing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'odmp-replay-'));
  try {
    const r = run(writeRecording(dir), '--coverage');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Coverage/);
    assert.match(r.stdout, /1 matches \(0 finished\), 1 at detail level throws/);
    assert.match(r.stdout, /MISSING\s+Bull \(50\): 0/);
    assert.match(r.stdout, /MISSING\s+bust over the rest: 0/);
    assert.match(r.stdout, /MISSING\s+checkout with Bull: 0/);
    assert.match(r.stdout, /MISSING\s+rematches \(more than one match\): 0/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
