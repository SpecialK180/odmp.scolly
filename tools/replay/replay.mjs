// Replays a snapshot recording of the extension (popup -> Record -> Download as JSON)
// through extension/content.js and shows which ODMP events the extension would send.
//
//   node replay.mjs <snapshots.json> [--out events.json] [--polls N] [--coverage]
//
// For each snapshot the recorded HTML is loaded into a jsdom document and the poll is
// triggered N times (default 1). The state of content.js (leg detection, session) is kept
// between snapshots. Every ODMP_EVENT is checked with validateMatch.
//
// Exit codes: 0 ok, 1 usage, 2 at least one event invalid, 3 version constants inconsistent.
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const OPTS = ['out', 'polls'];
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const file = args.find((a, i) => !a.startsWith('--') && !OPTS.includes(args[i - 1]?.replace(/^--/, '')));
if (!file) {
  console.error('Usage: node replay.mjs <snapshots.json> [--out events.json] [--polls N] [--coverage]');
  process.exit(1);
}
const polls = Math.max(1, Number(opt('polls', 1)) || 1);
const extDir = join(dirname(fileURLToPath(import.meta.url)), '../../extension');
const { validateMatch } = require('../../extension/lib/odmp-validate.js');

// Version constants in content.js/background.js must match manifest.json
const manifestVersion = JSON.parse(readFileSync(join(extDir, 'manifest.json'), 'utf8')).version;
const constOf = (f, name) => readFileSync(join(extDir, f), 'utf8').match(new RegExp(`const ${name} = '([^']+)'`))?.[1];
const backgroundVersion = constOf('background.js', 'BACKGROUND_VERSION');
const contentVersion = constOf('content.js', 'CONTENT_VERSION');
if (backgroundVersion !== manifestVersion || contentVersion !== manifestVersion) {
  console.error(`Versions do not match: manifest.json ${manifestVersion}, BACKGROUND_VERSION ${backgroundVersion}, CONTENT_VERSION ${contentVersion}`);
  process.exit(3);
}

const snapshots = JSON.parse(readFileSync(file, 'utf8')).snapshots ?? [];

// Load content scripts in manifest order
const LIBS = ['lib/odmp-validate.js', 'lib/odmp-match.js', 'lib/dart-tracker.js', 'lib/odmp-session.js', 'lib/mode-parser.js'];
const sources = [...LIBS, 'content.js'].map((f) => readFileSync(join(extDir, f), 'utf8'));

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const tick = () => new Promise((r) => setImmediate(r));
const storage = new Map();
const events = [];
let current = null;

const later = (cb, v) => { const p = Promise.resolve(v); if (cb) p.then(cb); return p; };
const pick = (keys) => {
  const out = {};
  if (keys === null || keys === undefined) {
    for (const [k, v] of storage) out[k] = clone(v);
  } else if (typeof keys === 'string' || Array.isArray(keys)) {
    for (const k of [].concat(keys)) if (storage.has(k)) out[k] = clone(storage.get(k));
  } else {
    for (const k of Object.keys(keys)) out[k] = storage.has(k) ? clone(storage.get(k)) : keys[k];
  }
  return out;
};

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  runScripts: 'outside-only', url: 'https://game.scoliadarts.com/game/1',
});
const { window } = dom;
let pollFn = null;
window.setInterval = (fn) => { pollFn = fn; return 1; }; // we control the polling ourselves
window.console.warn = () => {};
window.chrome = {
  runtime: {
    lastError: undefined,
    sendMessage(msg) {
      if (msg?.type === 'ODMP_EVENT') events.push({ snap: current, kind: msg.kind, match: clone(msg.match) });
      return Promise.resolve();
    },
  },
  storage: {
    local: {
      get(keys, cb) { return later(cb, pick(keys)); },
      set(obj, cb) { for (const k of Object.keys(obj)) storage.set(k, clone(obj[k])); return later(cb); },
      remove(keys, cb) { for (const k of [].concat(keys)) storage.delete(k); return later(cb); },
    },
    onChanged: { addListener() {} },
  },
};
for (const src of sources) window.eval(src);
await tick();
if (typeof pollFn !== 'function') {
  console.error('content.js registers no poll');
  process.exit(1);
}

for (let i = 0; i < snapshots.length; i++) {
  const s = snapshots[i];
  current = { i, iso: s.iso ?? '' };
  window.document.body.innerHTML = String(s.html).replace(/^<body[^>]*>/i, '').replace(/<\/body>\s*$/i, '');
  for (let p = 0; p < polls; p++) { pollFn(); await tick(); }
}
await tick();

// --- Evaluation -------------------------------------------------------------
let invalid = 0;
console.log(`${snapshots.length} snapshots -> ${events.length} ODMP events`);
for (const { snap, kind, match } of events) {
  const errors = validateMatch(match, 'match.' + kind);
  const legs = (match.result?.legs ?? []).join(':') || '-';
  const visits = (match.legs ?? []).reduce((n, l) => n + (l.visits?.length ?? 0), 0);
  console.log([
    `#${snap.i}`, snap.iso.slice(11, 19) || '-', kind.padEnd(9), String(match.match_id).slice(0, 8),
    `outcome=${match.result?.outcome ?? '-'}`, `legs=${legs}`, `detail=${match.detail_level}`,
    `${(match.legs ?? []).length} legs/${visits} visits`,
  ].join('  '));
  if (errors.length) {
    invalid++;
    for (const e of errors) console.log(`    INVALID: ${e}`);
  }
}
console.log(`\n${events.length - invalid}/${events.length} events valid`);

// --- Coverage of the snapshot checklist -----------------------
if (args.includes('--coverage')) {
  const last = new Map();
  for (const { kind, match } of events) last.set(match.match_id, { kind, match });
  const matches = [...last.values()].map((e) => e.match);
  const throwsLevel = matches.filter((m) => m.detail_level === 'throws');
  const visits = throwsLevel.flatMap((m) => m.legs.flatMap((l) => l.visits));
  const darts = visits.flatMap((v) => v.darts ?? []);
  const count = (pred) => darts.filter((d) => pred(d.sector ?? '')).length;
  const distinct = (re) => new Set(darts.map((d) => d.sector).filter((s) => re.test(s ?? ''))).size;
  const finished = matches.filter((m) => m.result.outcome === 'won');
  const alternating = finished.filter((m) => m.legs.every((l, i) => i === 0 || l.starter_side !== m.legs[i - 1].starter_side));
  // A bust's rest after its last dart: below 0 = over the rest, 1 = rest 1, 0 = 0 without a double.
  const bustRest = (v) => v.remaining - v.darts.reduce((t, d) => t + d.score, 0);
  const busts = visits.filter((v) => v.bust && v.darts);
  const checkouts = visits.filter((v) => v.remaining === 0);
  const line = (label, n, note = '') => console.log(`  ${n > 0 ? 'ok     ' : 'MISSING'}  ${label}: ${n}${note ? '  ' + note : ''}`);

  console.log('\nCoverage');
  console.log(`  ${matches.length} matches (${finished.length} finished), ${throwsLevel.length} at detail level throws`
    + (matches.length > throwsLevel.length ? ' (matches joined in the middle or with a visit without darts stay at visits)' : ''));
  line('matches with the starter alternating every leg', alternating.length, `of ${finished.length} finished`);
  line('rematches (more than one match)', matches.length - 1);
  line('Bull (50)', count((s) => s === 'Bull'));
  line('25', count((s) => s === '25'));
  line('misses (None)', count((s) => s === 'None'));
  line('different doubles', distinct(/^D/), '(of 20)');
  line('different trebles', distinct(/^T/), '(of 20)');
  line('bust over the rest', busts.filter((v) => bustRest(v) < 0).length);
  line('bust on rest 1', busts.filter((v) => bustRest(v) === 1).length);
  line('bust on 0 without a double', busts.filter((v) => bustRest(v) === 0).length);
  line('checkout with 1 dart', checkouts.filter((v) => v.darts_thrown === 1).length);
  line('checkout with 2 darts', checkouts.filter((v) => v.darts_thrown === 2).length);
  line('checkout with Bull', checkouts.filter((v) => v.darts.at(-1).sector === 'Bull').length);
  line('corrected events', events.filter((e) => e.kind === 'corrected').length);
  console.log('  not detectable here: darts outside the board (look like None), dart positions (page shows mm only in the bull throw)');
}

const outFile = opt('out');
if (outFile) {
  writeFileSync(outFile, JSON.stringify(events.map(({ kind, match }) => ({ kind, match })), null, 2));
  console.log('Events written to ' + outFile);
}
process.exit(invalid ? 2 : 0);
