'use strict';
// content.js against a synthetic page DOM (tests/helpers/dart-dom.js).
// No real timers: setInterval is intercepted in the jsdom window, the poll is triggered by hand.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const { validateMatch } = require('../extension/lib/odmp-validate.js');
const { renderDartPage, cur } = require('./helpers/dart-dom.js');

const EXT = path.join(__dirname, '..', 'extension');
const LIBS = ['lib/odmp-validate.js', 'lib/odmp-match.js', 'lib/dart-tracker.js', 'lib/odmp-session.js', 'lib/mode-parser.js'];
const SOURCES = [...LIBS, 'content.js'].map((f) => fs.readFileSync(path.join(EXT, f), 'utf8'));
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const MODE = '101 ∙ Best Of 3 legs ∙ D-Out';
const CONFIRM = 6; // polls of empty history until the rematch (RESTART_CONFIRM_POLLS)

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const tick = () => new Promise((r) => setImmediate(r));

function makeChrome(storage, events) {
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
  const later = (cb, v) => {
    const p = Promise.resolve(v);
    if (cb) p.then(cb);
    return p;
  };
  return {
    runtime: {
      lastError: undefined,
      sendMessage(msg) { events.push(clone(msg)); return Promise.resolve(); },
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
}

// Loads libs + content.js into a fresh jsdom window (= page reload), storage is kept.
async function load(storage = new Map()) {
  const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>', {
    runScripts: 'outside-only', url: 'https://game.scoliadarts.com/game/1',
  });
  const w = dom.window;
  const events = [];
  const warns = [];
  let pollFn = null;
  w.setInterval = (fn) => { pollFn = fn; return 1; };
  w.console.warn = (...a) => warns.push(a.join(' '));
  w.chrome = makeChrome(storage, events);
  for (const src of SOURCES) w.eval(src);
  await tick();
  assert.equal(typeof pollFn, 'function', 'content.js registers no poll');
  return {
    storage, events, warns, window: w,
    show(state) {
      w.document.body.innerHTML = renderDartPage({ mode: MODE, layout: 'vertical', winner: -1, ...state });
      pollFn();
    },
  };
}

function assertValid(events) {
  for (const e of events) {
    assert.equal(e.type, 'ODMP_EVENT');
    assert.ok(['updated', 'completed', 'corrected'].includes(e.kind), e.kind);
    assert.equal(e.match.revision, undefined, 'content.js must not set a revision');
    assert.deepEqual(validateMatch(e.match, 'match.' + e.kind), [], `${e.kind}: ${JSON.stringify(e.match)}`);
  }
}

const P = (names, legs, extra = {}) => ({ names: [].concat(names), legs, throws: null, ...extra });

// Duel Anna against Ben, 101, Best Of 3. Returns the states for the scenarios after each step.
// Leg 1 (Anna beginnt): Anna 60 [20,20,20], Ben 45 [15,15,15], Anna 41 [1,20,20] Checkout.
// Leg 2 (Ben beginnt):  Ben 26 [6,10,10], Anna 60 [20,20,20], Ben 26 [6,10,10], Anna 41 [1,20,20] Checkout.
const S = {
  start: { active: 0, panels: [P('Anna', [[cur(0)]], { throws: [] }), P('Ben', [[cur(0)]])] },
  annaDart1: { active: 0, panels: [P('Anna', [[cur(20)]], { throws: [20] }), P('Ben', [[cur(0)]])] },
  annaDart3: { active: 0, panels: [P('Anna', [[cur(60)]], { throws: [20, 20, 20] }), P('Ben', [[cur(0)]])] },
  benUp: { active: 1, panels: [P('Anna', [[60, cur(0)]]), P('Ben', [[cur(0)]], { throws: [] })] },
  benDart3: { active: 1, panels: [P('Anna', [[60, cur(0)]]), P('Ben', [[cur(45)]], { throws: [15, 15, 15] })] },
  annaUp2: { active: 0, panels: [P('Anna', [[60, cur(0)]], { throws: [] }), P('Ben', [[45, cur(0)]])] },
  annaDart2b: { active: 0, panels: [P('Anna', [[60, cur(21)]], { throws: [1, 20] }), P('Ben', [[45, cur(0)]])] },
  leg1Won: {
    active: 0, winner: 0,
    panels: [P('Anna', [[60, cur(41)]], { throws: [1, 20, 20] }), P('Ben', [[45, cur(0)]])],
  },
  leg2Start: {
    active: 1,
    panels: [P('Anna', [[60, 41], [cur(0)]], { wonLegs: 1 }), P('Ben', [[45], [cur(0)]], { throws: [] })],
  },
  benL2Dart3: {
    active: 1,
    panels: [P('Anna', [[60, 41], [cur(0)]], { wonLegs: 1 }), P('Ben', [[45], [cur(26)]], { throws: [6, 10, 10] })],
  },
  annaL2Up: {
    active: 0,
    panels: [P('Anna', [[60, 41], [cur(0)]], { wonLegs: 1, throws: [] }), P('Ben', [[45], [26, cur(0)]])],
  },
  annaL2Dart3: {
    active: 0,
    panels: [P('Anna', [[60, 41], [cur(60)]], { wonLegs: 1, throws: [20, 20, 20] }), P('Ben', [[45], [26, cur(0)]])],
  },
  benL2Up2: {
    active: 1,
    panels: [P('Anna', [[60, 41], [60, cur(0)]], { wonLegs: 1 }), P('Ben', [[45], [26, cur(0)]], { throws: [] })],
  },
  benL2Dart3b: {
    active: 1,
    panels: [P('Anna', [[60, 41], [60, cur(0)]], { wonLegs: 1 }), P('Ben', [[45], [26, cur(26)]], { throws: [6, 10, 10] })],
  },
  annaL2Up2: {
    active: 0,
    panels: [P('Anna', [[60, 41], [60, cur(0)]], { wonLegs: 1, throws: [] }), P('Ben', [[45], [26, 26, cur(0)]])],
  },
  annaL2Dart3b: {
    active: 0,
    panels: [P('Anna', [[60, 41], [60, cur(41)]], { wonLegs: 1, throws: [1, 20, 20] }), P('Ben', [[45], [26, 26, cur(0)]])],
  },
  matchWon: {
    active: 0, winner: 0,
    panels: [P('Anna', [[60, 41], [60, cur(41)]], { wonLegs: 1, throws: [1, 20, 20] }), P('Ben', [[45], [26, 26, cur(0)]])],
  },
};

const FULL = ['start', 'annaDart1', 'annaDart3', 'benUp', 'benDart3', 'annaUp2', 'annaDart2b', 'leg1Won', 'leg2Start',
  'benL2Dart3', 'annaL2Up', 'annaL2Dart3', 'benL2Up2', 'benL2Dart3b', 'annaL2Up2', 'annaL2Dart3b', 'matchWon'];

async function playUntil(last, env) {
  const e = env || await load();
  for (const k of FULL) {
    e.show(S[k]);
    if (k === last) break;
  }
  return e;
}

test('duel: leg win via WinnerTile, next leg, match win → completed, all matches valid', async () => {
  const env = await playUntil('matchWon');
  assertValid(env.events);
  const ids = new Set(env.events.map((e) => e.match.match_id));
  assert.equal(ids.size, 1);
  assert.match([...ids][0], UUID_RE);
  const kinds = env.events.map((e) => e.kind);
  assert.deepEqual(kinds.slice(0, -1).every((k) => k === 'updated'), true);
  assert.equal(kinds[kinds.length - 1], 'completed');

  const m = env.events[env.events.length - 1].match;
  assert.equal(m.result.outcome, 'won');
  assert.equal(m.result.winner_side, 1);
  assert.deepEqual(m.result.legs, [2, 0]);
  assert.equal(m.detail_level, 'throws');
  assert.deepEqual(m.sides.map((s) => s.players.map((p) => p.name)), [['Anna'], ['Ben']]);
  assert.deepEqual(m.game, {
    start_score: 101, in: 'straight', out: 'double', bull: '25_50', format: 'best_of', legs_to_win: 2,
    max_legs: null, sets_to_win: null, max_rounds: null,
  });
  assert.equal(m.legs.length, 2);
  assert.equal(m.legs[0].starter_side, 1);
  assert.equal(m.legs[1].starter_side, 2);
  assert.deepEqual(m.legs[0].visits.map((v) => [v.side, v.score, v.remaining]), [[1, 60, 41], [2, 45, 56], [1, 41, 0]]);
  assert.deepEqual(m.legs[0].visits[2].darts, [{ score: 1 }, { score: 20 }, { score: 20 }]);
  assert.ok(m.ended_at);
  assert.ok(m.played_at);
});

test('no event per dart: throws within a visit do not rebuild', async () => {
  const env = await load();
  env.show(S.start);
  const n = env.events.length;
  env.show(S.annaDart1);
  env.show(S.annaDart3);
  assert.equal(env.events.length, n);
  env.show(S.benUp);
  assert.equal(env.events.length, n + 1);
  const v = env.events[n].match.legs[0].visits;
  assert.deepEqual(v.map((x) => x.score), [60]);
  assert.equal(env.events[n].match.detail_level, 'throws');
});

test('leg end: transition WinnerTile → new leg changes nothing in the match and sends nothing', async () => {
  const env = await playUntil('leg1Won');
  const n = env.events.length;
  assert.equal(env.events[n - 1].match.legs[0].winner_side, 1);
  env.show(S.leg2Start);
  assert.equal(env.events.length, n);
});

test('missed darts: visit without observed throws → detail_level visits', async () => {
  const env = await load();
  env.show(S.start);
  env.show(S.benUp); // Anna's throws never seen
  const last = env.events[env.events.length - 1];
  assert.equal(last.match.detail_level, 'visits');
  assert.equal(last.match.legs[0].visits[0].darts, undefined);
  assertValid(env.events);
});

test('Review Focus 1: reload with the same storage and the same DOM → no new match_id, no duplicate event', async () => {
  const env = await playUntil('annaL2Up');
  const id = env.events[0].match.match_id;
  assert.ok(env.storage.get('odmpSession'));
  assert.ok(env.storage.get('odmpTracker'));

  const env2 = await load(env.storage);
  env2.show(S.annaL2Up);
  assert.deepEqual(env2.events, []);
  // Play continues: same match_id, darts from the stored tracker are kept.
  for (const k of ['annaL2Dart3', 'benL2Up2']) env2.show(S[k]);
  assert.equal(env2.events.length, 1);
  assert.equal(env2.events[0].match.match_id, id);
  assert.equal(env2.events[0].match.detail_level, 'throws');
  assertValid(env2.events);
});

test('Review Focus 1: reload after match win sends no second completed', async () => {
  const env = await playUntil('matchWon');
  const env2 = await load(env.storage);
  env2.show(S.matchWon);
  assert.deepEqual(env2.events, []);
});

test('Review Focus 3: duplicate nickname → no event, odmpWarning set, cleared after fix', async () => {
  const env = await load();
  env.show({ active: 0, panels: [P('Anna', [[cur(0)]]), P('anna ', [[cur(0)]])] });
  assert.deepEqual(env.events, []);
  assert.ok(env.storage.get('odmpWarning'));
  assert.ok(env.warns.length >= 1);
  env.show(S.start);
  assert.equal(env.events.length, 1);
  assert.equal(env.storage.get('odmpWarning'), null);
});

test('Review Focus 3: empty nickname → no event, odmpWarning set, session untouched', async () => {
  const env = await playUntil('benUp');
  const before = clone(env.storage.get('odmpSession'));
  const n = env.events.length;
  env.show({ active: 0, panels: [P('Anna', [[60, cur(0)]]), P('', [[45, cur(0)]])] });
  assert.equal(env.events.length, n);
  assert.ok(env.storage.get('odmpWarning'));
  assert.deepEqual(env.storage.get('odmpSession'), before);
});

test('Review Focus 5: checkout corrected after completed (leg continues) → updated with the same match_id', async () => {
  const env = await playUntil('matchWon');
  const id = env.events[0].match.match_id;
  const n = env.events.length;
  // the page takes the checkout back: no WinnerTile, Anna keeps throwing.
  env.show({
    active: 0,
    panels: [P('Anna', [[60, 41], [60, cur(0)]], { wonLegs: 1, throws: [] }), P('Ben', [[45], [26, 26, cur(0)]])],
  });
  assert.equal(env.events.length, n + 1);
  const e = env.events[n];
  assert.equal(e.kind, 'updated');
  assert.equal(e.match.match_id, id);
  assert.equal(e.match.result.outcome, 'in_progress');
  assert.equal(e.match.ended_at, undefined);
  // Checkout again → completed again.
  env.show(S.matchWon);
  assert.equal(env.events[env.events.length - 1].kind, 'completed');
  assertValid(env.events);
});

test('Review Focus 5: visit changed after completed, match stays won → corrected', async () => {
  const env = await playUntil('matchWon');
  const id = env.events[0].match.match_id;
  const ended = env.events[env.events.length - 1].match.ended_at;
  env.show({
    active: 0, winner: 0,
    panels: [P('Anna', [[60, 41], [60, cur(41)]], { wonLegs: 1, throws: [1, 20, 20] }), P('Ben', [[45], [26, 25, cur(0)]])],
  });
  const e = env.events[env.events.length - 1];
  assert.equal(e.kind, 'corrected');
  assert.equal(e.match.match_id, id);
  assert.equal(e.match.ended_at, ended);
  assertValid(env.events);
});

test('rematch after a won match: new match_id, no abandoned', async () => {
  const env = await playUntil('matchWon');
  const id = env.events[0].match.match_id;
  const n = env.events.length;
  for (let i = 0; i < CONFIRM; i++) env.show(S.start);
  const fresh = env.events.slice(n);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].kind, 'updated');
  assert.notEqual(fresh[0].match.match_id, id);
  assert.match(fresh[0].match.match_id, UUID_RE);
  assertValid(env.events);
});

test('rematch in the middle of a match: first completed/abandoned of the old match, then new match_id', async () => {
  const env = await playUntil('annaL2Up');
  const id = env.events[0].match.match_id;
  const n = env.events.length;
  for (let i = 0; i < CONFIRM; i++) env.show(S.start);
  const fresh = env.events.slice(n);
  assert.equal(fresh.length, 2);
  assert.equal(fresh[0].kind, 'completed');
  assert.equal(fresh[0].match.match_id, id);
  assert.equal(fresh[0].match.result.outcome, 'abandoned');
  assert.equal(fresh[1].kind, 'updated');
  assert.notEqual(fresh[1].match.match_id, id);
  assertValid(env.events);
  // Tracker reset: no darts of the old match in the new one.
  assert.deepEqual(env.storage.get('odmpTracker'), {});
});

test('rematch: fewer than CONFIRM empty polls or throws in between → no restart', async () => {
  const env = await playUntil('annaL2Up');
  const n = env.events.length;
  for (let i = 0; i < CONFIRM - 1; i++) env.show(S.start);
  env.show({ active: 0, panels: [P('Anna', [[cur(20)]], { throws: [20] }), P('Ben', [[cur(0)]])] });
  for (let i = 0; i < CONFIRM - 1; i++) env.show(S.start);
  assert.equal(env.events.length, n);
  env.show(S.start); // now CONFIRM empty polls in a row without throws
  assert.equal(env.events.length, n + 2);
  assert.equal(env.events[n].match.result.outcome, 'abandoned');
});

// Probe F/G (review): reload, history not rendered yet.
test('reload in leg 1 with still empty history → no abandoned, no new match_id', async () => {
  const env = await playUntil('annaUp2');
  const id = env.events[0].match.match_id;
  const env2 = await load(env.storage);
  env2.show({ active: 0, panels: [P('Anna', [], { throws: [] }), P('Ben', [])] });
  env2.show({ active: 0, panels: [P('Anna', [], { throws: [] }), P('Ben', [])] });
  env2.show(S.annaUp2);
  assert.deepEqual(env2.events, []);
  env2.show(S.annaDart2b);
  env2.show(S.leg1Won);
  assert.equal(env2.events.length, 1);
  assert.equal(env2.events[0].match.match_id, id);
});

test('reload in leg 2, legs label still reads 0, history empty → no abandoned', async () => {
  const env = await playUntil('annaL2Up');
  const env2 = await load(env.storage);
  for (let i = 0; i < CONFIRM - 1; i++) env2.show({ active: 0, panels: [P('Anna', []), P('Ben', [])] });
  env2.show(S.annaL2Up);
  assert.deepEqual(env2.events, []);
});

// Probe A/A2/B/C (review): checkout stays counted after the WinnerTile.
test('residual after WinnerTile, winner still active → leg stays won, no event', async () => {
  const env = await playUntil('leg1Won');
  const n = env.events.length;
  env.show({ active: 0, panels: [P('Anna', [[60, cur(41)]], { wonLegs: 1, throws: [] }), P('Ben', [[45, cur(0)]])] });
  assert.equal(env.events.length, n);
  env.show(S.leg2Start);
  assert.equal(env.events.length, n);
  assert.deepEqual(env.warns, []);
});

test('residual after WinnerTile, no panel active → leg stays won, no event', async () => {
  const env = await playUntil('leg1Won');
  const n = env.events.length;
  env.show({ active: -1, panels: [P('Anna', [[60, cur(41)]], { wonLegs: 1 }), P('Ben', [[45, cur(0)]])] });
  assert.equal(env.events.length, n);
  assert.deepEqual(env.warns, []);
});

test('match end: WinnerTile gone, winner still active, DOM otherwise equal → no updated after completed', async () => {
  const env = await playUntil('matchWon');
  const n = env.events.length;
  env.show({ ...S.matchWon, winner: -1 });
  env.show({ ...S.matchWon, winner: -1, active: -1 });
  assert.equal(env.events.length, n);
  assert.equal(env.storage.get('odmpSession').lastMatch.result.outcome, 'won');
});

test('residual rendered twice in both panels, winner active → no event', async () => {
  const env = await playUntil('leg1Won');
  const n = env.events.length;
  env.show({ active: 0, panels: [P('Anna', [[60, 41], [60, cur(41)]], { wonLegs: 1, throws: [] }), P('Ben', [[45], [45, cur(0)]])] });
  assert.equal(env.events.length, n);
  assert.deepEqual(env.warns, []);
});

// Probe D (review): residual only in the winner's panel.
test('residual doubled only in the winner panel, loser already in the new leg → no false completed', async () => {
  const env = await playUntil('leg1Won');
  const n = env.events.length;
  env.show({ active: 1, panels: [P('Anna', [[60, 41], [60, cur(41)]], { wonLegs: 1 }), P('Ben', [[45], [cur(0)]], { throws: [] })] });
  assert.equal(env.events.length, n);
  assert.deepEqual(env.warns, []);
});

test('residual after WinnerTile: checkout throws of the active winner stay with the checkout visit', async () => {
  const env = await playUntil('leg1Won');
  env.show({ active: 0, panels: [P('Anna', [[60, cur(41)]], { wonLegs: 1, throws: [1, 20, 20] }), P('Ben', [[45, cur(0)]])] });
  const t = env.storage.get('odmpTracker');
  assert.deepEqual(t['0:0:1'], [1, 20, 20]);
  assert.equal(t['0:0:2'], undefined, 'do not assign throws to the next visit');
});

// Probe P1/P1b (re-review): bust that briefly appears as a running score equal to the remainder.
test('bust on the remainder in the deciding leg (without WinnerTile) → no completed, no back and forth', async () => {
  const env = await playUntil('annaL2Up2');
  const n = env.events.length;
  env.show({ active: 0, panels: [P('Anna', [[60, 41], [60, cur(41)]], { wonLegs: 1, throws: [20, 20, 1] }), P('Ben', [[45], [26, 26, cur(0)]])] });
  assert.equal(env.events.length, n, 'a running visit must not win a leg');
  env.show({ active: 1, panels: [P('Anna', [[60, 41], [60, 0, cur(0)]], { wonLegs: 1 }), P('Ben', [[45], [26, 26, cur(0)]], { throws: [] })] });
  const fresh = env.events.slice(n);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].kind, 'updated');
  assert.equal(fresh[0].match.result.outcome, 'in_progress');
  assert.deepEqual(fresh[0].match.result.legs, [1, 0]);
  assertValid(env.events);
});

test('bust on the remainder in leg 1 (without WinnerTile) → exactly one updated, leg stays open', async () => {
  const env = await playUntil('annaUp2');
  const n = env.events.length;
  env.show({ active: 0, panels: [P('Anna', [[60, cur(41)]], { throws: [20, 20, 1] }), P('Ben', [[45, cur(0)]])] });
  assert.equal(env.events.length, n);
  env.show({ active: 1, panels: [P('Anna', [[60, 0, cur(0)]]), P('Ben', [[45, cur(0)]], { throws: [] })] });
  const fresh = env.events.slice(n);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].match.legs[0].winner_side, null);
  assert.deepEqual(fresh[0].match.legs[0].visits.map((v) => v.score), [60, 45, 0]);
});

test('reload after leg win: residual with active winner stays won (lastMatch from storage)', async () => {
  const env = await playUntil('leg1Won');
  const env2 = await load(env.storage);
  env2.show({ active: 0, panels: [P('Anna', [[60, cur(41)]], { wonLegs: 1, throws: [] }), P('Ben', [[45, cur(0)]])] });
  env2.show(S.leg2Start);
  assert.deepEqual(env2.events, []);
  assert.deepEqual(env2.warns, []);
});

// Probe P3 (re-review): fast rematch after a won match.
test('fast rematch: first visit before the 3 s are over → new match_id, won match untouched', async () => {
  const env = await playUntil('matchWon');
  const oldId = env.events[0].match.match_id;
  const n = env.events.length;
  env.show(S.start);
  env.show(S.annaDart1);
  env.show(S.annaDart3);
  env.show(S.benUp);
  const fresh = env.events.slice(n);
  assert.ok(fresh.length >= 1);
  assert.ok(fresh.every((e) => e.match.match_id !== oldId), 'no more event for the won match');
  assert.ok(fresh.every((e) => e.match.result.outcome !== 'abandoned'));
  const last = fresh[fresh.length - 1];
  assert.equal(last.kind, 'updated');
  assert.deepEqual(last.match.legs[0].visits.map((v) => v.score), [60]);
  assert.notEqual(env.storage.get('odmpSession').matchId, oldId);
  assertValid(env.events);
});

test('correction after a won match (last visit only) keeps the same match_id', async () => {
  const env = await playUntil('matchWon');
  const oldId = env.events[0].match.match_id;
  const n = env.events.length;
  // Checkout changed: 41 → 40 (no checkout any more), leg continues.
  env.show({
    active: 1,
    panels: [P('Anna', [[60, 41], [60, 40, cur(0)]], { wonLegs: 1 }), P('Ben', [[45], [26, 26, cur(0)]], { throws: [] })],
  });
  const fresh = env.events.slice(n);
  assert.equal(fresh.length, 1);
  assert.equal(fresh[0].kind, 'updated');
  assert.equal(fresh[0].match.match_id, oldId);
});

// Probes 4b/8/8b (re-review 3): unfitting but not rematch-like state after a won match.
function assertOldMatchKept(env2, oldId, { valid = true } = {}) {
  assert.ok(env2.events.every((e) => e.match.match_id === oldId), 'no new match_id');
  const s = env2.storage.get('odmpSession');
  assert.equal(s.matchId, oldId);
  assert.equal(s.lastMatch.result.outcome, 'won');
  assert.deepEqual(s.lastMatch.result.legs, [2, 0]);
  if (valid) assertValid(env2.events);
}

test('reload after match win, only leg 1 rendered (legs label shows 2) → old match_id, full render restores', async () => {
  const env = await playUntil('matchWon');
  const oldId = env.events[0].match.match_id;
  const env2 = await load(env.storage);
  env2.show({ active: -1, panels: [P('Anna', [[60, 41]], { wonLegs: 2 }), P('Ben', [[45]])] });
  env2.show({ ...S.matchWon, winner: -1, active: -1 });
  assertOldMatchKept(env2, oldId);
});

test('reload after match win, only leg 1 rendered, legs label reads 0 → old match_id (completed leg)', async () => {
  const env = await playUntil('matchWon');
  const oldId = env.events[0].match.match_id;
  const env2 = await load(env.storage);
  env2.show({ active: -1, panels: [P('Anna', [[60, 41]]), P('Ben', [[45]])] });
  env2.show({ ...S.matchWon, winner: -1, active: -1 });
  assertOldMatchKept(env2, oldId);
});

test('reload after match win, only one panel rendered → no additional matches', async () => {
  const env = await playUntil('matchWon');
  const oldId = env.events[0].match.match_id;
  const env2 = await load(env.storage);
  env2.show({ active: -1, panels: [P('Anna', [[60, 41], [60, 41]]), P('Ben', [])] });
  env2.show({ ...S.matchWon, winner: -1, active: -1 });
  // The garbage intermediate state breaks the order of play: the sender discards that message (validateMatch).
  assertOldMatchKept(env2, oldId, { valid: false });
});

test('match end: residual only in the loser panel, winner active, legs 2 → no new match', async () => {
  const env = await playUntil('matchWon');
  const oldId = env.events[0].match.match_id;
  const n = env.events.length;
  env.show({ active: 0, panels: [P('Anna', [[60, 41], [60, cur(41)]], { wonLegs: 2 }), P('Ben', [[45], [26, 26], [26, 26, cur(0)]])] });
  // Next full render: WinnerTile gone, winner active, legs label still shows 2.
  env.show({ active: 0, panels: [P('Anna', [[60, 41], [60, cur(41)]], { wonLegs: 2 }), P('Ben', [[45], [26, 26, cur(0)]])] });
  const after = { events: env.events.slice(n), storage: env.storage };
  // The residual state breaks the order of play: the sender discards that message (validateMatch).
  assertOldMatchKept(after, oldId, { valid: false });
});

test('correction after match win: both last visits changed in value → same match_id', async () => {
  const env = await playUntil('matchWon');
  const oldId = env.events[0].match.match_id;
  const n = env.events.length;
  env.show({ active: 1, panels: [P('Anna', [[60, 41], [60, 40, cur(0)]], { wonLegs: 1 }), P('Ben', [[45], [26, 25, cur(0)]], { throws: [] })] });
  assert.equal(env.events.length, n + 1);
  assert.equal(env.events[n].match.match_id, oldId);
  assert.equal(env.events[n].kind, 'updated');
});

test('Best Of 1: rematch with a different first visit or Ben starts → new match_id without waiting', async () => {
  const bo1 = (state) => ({ mode: '101 ∙ Best Of 1 legs ∙ D-Out', ...state });
  for (const rematch of [
    { active: 1, panels: [P('Anna', [[45, cur(0)]]), P('Ben', [[cur(0)]], { throws: [] })] },
    { active: 0, panels: [P('Anna', [[cur(0)]], { throws: [] }), P('Ben', [[45, cur(0)]])] },
  ]) {
    const env = await load();
    for (const k of ['start', 'annaDart3', 'benUp', 'benDart3', 'annaUp2', 'leg1Won']) {
      env.window.document.body.innerHTML = '';
      env.show(bo1(S[k]));
    }
    const won = env.events[env.events.length - 1];
    assert.equal(won.kind, 'completed');
    const n = env.events.length;
    env.show(bo1(rematch));
    const fresh = env.events.slice(n);
    assert.equal(fresh.length, 1);
    assert.notEqual(fresh[0].match.match_id, won.match.match_id);
    assertValid(env.events);
  }
});

test('trial: three panels yield three sides', async () => {
  const env = await load();
  const names = ['Anna', 'Ben', 'Cleo'];
  env.show({ active: 0, panels: names.map((n, i) => P(n, [[cur(0)]], i === 0 ? { throws: [] } : {})) });
  env.show({ active: 0, panels: names.map((n, i) => P(n, [[cur(i === 0 ? 60 : 0)]], i === 0 ? { throws: [20, 20, 20] } : {})) });
  env.show({ active: 1, panels: [P('Anna', [[60, cur(0)]]), P('Ben', [[cur(0)]], { throws: [] }), P('Cleo', [[cur(0)]])] });
  const m = env.events[env.events.length - 1].match;
  assert.equal(m.sides.length, 3);
  assert.deepEqual(m.sides.map((s) => s.players[0].name), names);
  assert.deepEqual(m.result.legs, [0, 0, 0]);
  assertValid(env.events);
});

test('doubles: two players on one side (playerContainer)', async () => {
  const env = await load();
  env.show({ active: 0, panels: [P(['Anna', 'Ben'], [[cur(0)]], { throws: [] }), P(['Cleo', 'Dan'], [[cur(0)]])] });
  const m = env.events[env.events.length - 1].match;
  assert.deepEqual(m.sides.map((s) => s.players.map((p) => p.name)), [['Anna', 'Ben'], ['Cleo', 'Dan']]);
  assertValid(env.events);
});

test('horizontal layout yields the same visits', async () => {
  const env = await load();
  env.show({ ...S.start, layout: 'horizontal' });
  env.show({ ...S.benUp, layout: 'horizontal' });
  const m = env.events[env.events.length - 1].match;
  assert.deepEqual(m.legs[0].visits.map((v) => v.score), [60]);
});

test('leg transition: leg block rendered twice in all panels counts only once', async () => {
  const env = await playUntil('leg1Won');
  const n = env.events.length;
  // Residual: leg 1 once more with isCurrent, once completed; new leg not rendered yet.
  env.show({
    active: 1,
    panels: [P('Anna', [[60, 41], [60, cur(41)]], { wonLegs: 1 }), P('Ben', [[45], [45, cur(0)]], { throws: [] })],
  });
  assert.equal(env.events.length, n, 'a duplicate must not create a new leg');
  assert.deepEqual(env.warns, []);
});

test('same score sequence of a player in two legs is kept (no panel duplicate)', async () => {
  // Anna's leg 1 and leg 2 are both [60, 41]; Ben's legs differ.
  const env = await playUntil('matchWon');
  const m = env.events[env.events.length - 1].match;
  assert.deepEqual(m.legs[1].visits.filter((v) => v.side === 1).map((v) => v.score), [60, 41]);
});

test('manifest loads the libs before content.js', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.content_scripts[0].js, [...LIBS, 'content.js']);
  assert.equal(manifest.name, 'ODMP Dart Bridge');
});

// Leg-transition quirks seen in a real recording: the page briefly renders inconsistent blocks.
// None of them may change the match or send an event (same as the clean leg2Start after leg1Won).
const L1 = { wonLegs: 1 };

test('leg transition: new leg block shows a leading placeholder plus stale visits of the previous leg → ignored', async () => {
  const env = await playUntil('leg1Won');
  const n = env.events.length;
  env.show({
    active: 1,
    panels: [
      P('Anna', [[60, 41], [cur(0), cur(41)]], L1),
      P('Ben', [[45], [cur(0), 45, cur(26)]], { throws: [] }),
    ],
  });
  assert.equal(env.events.length, n);
  env.show(S.leg2Start);
  assert.equal(env.events.length, n);
  assert.deepEqual(env.warns, []);
});

test('leg transition: placeholder lands as extra trailing 0 in the finished leg of the loser → dropped', async () => {
  const env = await playUntil('matchWon');
  const n = env.events.length;
  // Leg 2 was started by Ben, Anna checked out: Ben has at most 2 visits there, not [26, 26, 0].
  env.show({
    active: 0,
    panels: [P('Anna', [[60, 41], [60, 41]], { wonLegs: 2 }), P('Ben', [[45], [26, 26, 0]])],
  });
  assert.equal(env.events.length, n);
});

test('leg transition: trailing 0 of a finished leg stays if the visit order allows it', async () => {
  const env = await playUntil('matchWon');
  const n = env.events.length;
  // Ben started leg 2 and Anna checked out: Ben has 2 visits, the last one a real 0 → not a placeholder.
  env.show({
    active: 0,
    panels: [P('Anna', [[60, 41], [60, 41]], { wonLegs: 2 }), P('Ben', [[45], [26, 0]])],
  });
  const ev = env.events.slice(n);
  assert.ok(ev.length >= 1);
  assert.deepEqual(ev[ev.length - 1].match.legs[1].visits.filter((v) => v.side === 2).map((v) => v.score), [26, 0]);
});

test('leg transition: stale checkout throws on a 0 placeholder of the inactive panel do not create a 0 visit', async () => {
  const env = await playUntil('leg1Won');
  const n = env.events.length;
  env.show({
    active: 1,
    panels: [P('Anna', [[60, 41], [cur(0)]], { ...L1, throws: [1, 20, 20] }), P('Ben', [[45], [cur(0)]], { throws: [] })],
  });
  assert.equal(env.events.length, n);
  assert.deepEqual(env.warns, []);
});

test('sectors: every dart carries its sector, a miss ("Keine") counts as None and keeps the visit complete', async () => {
  const env = await load();
  env.show(S.start);
  const sectors = ['S20', 'Keine', 'T20'];
  env.show({ active: 0, panels: [P('Anna', [[cur(80)]], { throws: [20, 0, 60], sectors }), P('Ben', [[cur(0)]])] });
  env.show({ active: 1, panels: [P('Anna', [[80, cur(0)]]), P('Ben', [[cur(0)]], { throws: [] })] });
  assertValid(env.events);
  const v = env.events[env.events.length - 1].match.legs[0].visits[0];
  assert.deepEqual(v.darts, [
    { score: 20, sector: 'S20' }, { score: 0, sector: 'None' }, { score: 60, sector: 'T20' },
  ]);
});

test('sectors: a label that does not fit the score drops the sectors of the visit, scores stay', async () => {
  const env = await load();
  env.show(S.start);
  env.show({ active: 0, panels: [P('Anna', [[cur(80)]], { throws: [20, 0, 60], sectors: ['S20', 'Keine', 'D20'] }), P('Ben', [[cur(0)]])] });
  env.show({ active: 1, panels: [P('Anna', [[80, cur(0)]]), P('Ben', [[cur(0)]], { throws: [] })] });
  assertValid(env.events);
  const v = env.events[env.events.length - 1].match.legs[0].visits[0];
  assert.deepEqual(v.darts, [{ score: 20 }, { score: 0 }, { score: 60 }]);
});

// Real doubles game (Scolia recording 2026-12-07): the page marks the teammate who is not up with
// styles_secondary__ on the nickname. The thrower of every visit ends up in visits[].player.
const REAL_DOUBLES = [
  [0, 0, [20, 60, 60]], [1, 0, [20, 20, 20]], [0, 1, [20, 20, 3]], [1, 1, [20, 5, 60]],
  [0, 0, [60, 20, 20]], [1, 0, [60, 60, 20]], [0, 1, [60, 20, 20]], [1, 1, [5, 20, 20]],
  [0, 0, [20, 60, 38]],
];
const TEAMS = [['Taylor', 'Elite'], ['Fortgeschritten', 'Mittelstufe']];
const sumOf = (a) => a.reduce((t, x) => t + x, 0);

// Frame of the page while visit `k` is thrown (`darts` shown) or just before (`darts` empty).
// As on the page: the active panel ends in the running visit (placeholder 0 before the first dart),
// the waiting panel keeps its last visit as isCurrent.
function doublesFrame(k, showDarts) {
  const done = REAL_DOUBLES.slice(0, k);
  const [team, who, darts] = REAL_DOUBLES[k];
  const last = REAL_DOUBLES.length - 1;
  const panels = TEAMS.map((names, t) => {
    const mine = done.filter((v) => v[0] === t);
    const scores = mine.map((v) => sumOf(v[2]));
    let legs;
    if (t === team) legs = [...scores, cur(showDarts ? sumOf(darts) : 0)];
    else legs = scores.length ? [...scores.slice(0, -1), cur(scores[scores.length - 1])] : [cur(0)];
    // Waiting team still marks its last thrower, the active team marks the one who is up.
    const thrower = t === team ? who : (mine.length ? mine[mine.length - 1][1] : 0);
    return P(names, [legs], { thrower, throws: t === team && showDarts ? darts : null });
  });
  return { mode: '501 ∙ Best Of 1 legs ∙ D-Out', active: team, winner: showDarts && k === last ? team : -1, panels };
}

function playDoubles(env, upTo = REAL_DOUBLES.length) {
  for (let k = 0; k < upTo; k++) { env.show(doublesFrame(k, false)); env.show(doublesFrame(k, true)); }
}

test('doubles: thrower of every visit is taken from the teammate marker (real recording)', async () => {
  const env = await load();
  playDoubles(env);
  const m = env.events[env.events.length - 1].match;
  assert.equal(m.result.outcome, 'won');
  assert.deepEqual(m.legs[0].visits.map((v) => v.player.name),
    ['Taylor', 'Fortgeschritten', 'Elite', 'Mittelstufe', 'Taylor', 'Fortgeschritten', 'Elite', 'Mittelstufe', 'Taylor']);
  assert.deepEqual(m.legs[0].visits.map((v) => v.score), [140, 60, 43, 85, 100, 140, 100, 45, 118]);
  assertValid(env.events);
});

test('doubles: one unreadable thrower drops player for that side only', async () => {
  const env = await load();
  for (let k = 0; k < 4; k++) {
    const f = doublesFrame(k, false), g = doublesFrame(k, true);
    // Team 1's first visit: both teammates marked (nobody up) → unreadable.
    if (k === 0) [f, g].forEach((x) => { x.panels[0].thrower = 5; });
    env.show(f); env.show(g);
  }
  env.show(doublesFrame(4, false));
  const m = env.events[env.events.length - 1].match;
  assert.deepEqual(m.legs[0].visits.map((v) => (v.player ? v.player.name : null)),
    [null, 'Fortgeschritten', null, 'Mittelstufe']);
  assertValid(env.events);
});

test('rematch: played_at is the first dart, not the first finished visit', async () => {
  const env = await load();
  playDoubles(env);
  const first = env.events[env.events.length - 1].match.match_id;
  const t0 = Date.now();
  const fresh = (t0Throws, running, active) => ({
    mode: '501 ∙ Best Of 1 legs ∙ D-Out', active,
    panels: [
      P(TEAMS[0], [[cur(running)]], { thrower: 0, throws: active === 0 ? t0Throws : null }),
      P(TEAMS[1], [[cur(0)]], { thrower: 0 }),
    ],
  });
  env.show(fresh([20], 0, 0));
  await new Promise((r) => setTimeout(r, 2100));
  env.show(fresh([20, 20, 20], 60, 0));
  env.show(fresh(null, 60, 1));
  const m = env.events[env.events.length - 1].match;
  assert.notEqual(m.match_id, first, 'a new match is expected');
  assert.ok(Date.parse(m.played_at) <= t0 + 1000, `played_at ${m.played_at} is after the first dart`);
});

// ---- Real recordings 2026-12-09: leg-starter marker, bust, corrected visit of the waiting player, Bull label ----

const lastMatch = (env) => env.events[env.events.length - 1].match;
const sideScores = (leg, side) => leg.visits.filter((v) => v.side === side).map((v) => v.score);

// Leg 1 is over (Anna 60, 41 = 101), Ben has an extra trailing 0. Ben starts leg 2.
const LEG1_DONE = {
  active: 1,
  panels: [
    P('Anna', [[60, 41], [cur(0)]], { wonLegs: 1 }),
    P('Ben', [[45, 0], [cur(0)]], { throws: [], legStarter: true }),
  ],
};

test('leg starter marker: the observed starter of leg 1 resolves the loser\'s trailing placeholder 0', async () => {
  const env = await load();
  env.show({ active: 0, panels: [P('Anna', [[cur(0)]], { throws: [], legStarter: true }), P('Ben', [[cur(0)]])] });
  env.show(LEG1_DONE);
  assertValid(env.events);
  const m = lastMatch(env);
  // Counts 2/2 alone cannot tell "Ben began" from "Anna began and Ben's 0 is the placeholder": the marker says Anna.
  assert.equal(m.legs[0].starter_side, 1);
  assert.deepEqual(sideScores(m.legs[0], 2), [45]);
});

test('leg starter marker: seen only in leg 2 (e.g. after a reload), earlier legs rotate from it', async () => {
  const env = await load();
  env.show(LEG1_DONE);
  assertValid(env.events);
  const m = lastMatch(env);
  assert.equal(m.legs[0].starter_side, 1);
  assert.deepEqual(sideScores(m.legs[0], 2), [45]);
});

test('leg starter marker: survives a reload with the same storage', async () => {
  const first = await load();
  first.show({ active: 0, panels: [P('Anna', [[cur(0)]], { throws: [], legStarter: true }), P('Ben', [[cur(0)]])] });
  const env = await load(first.storage);
  env.show(LEG1_DONE);
  assert.deepEqual(sideScores(lastMatch(env).legs[0], 2), [45]);
});

test('leg starter marker: without a marker the counts decide as before', async () => {
  const env = await load();
  env.show({ ...LEG1_DONE, panels: [LEG1_DONE.panels[0], { ...LEG1_DONE.panels[1], legStarter: false }] });
  const m = lastMatch(env);
  assert.equal(m.legs[0].starter_side, 2);
  assert.deepEqual(sideScores(m.legs[0], 2), [45, 0]);
});

test('leg starter marker: two markers at once are ignored', async () => {
  const env = await load();
  env.show({ ...LEG1_DONE, panels: [{ ...LEG1_DONE.panels[0], legStarter: true }, LEG1_DONE.panels[1]] });
  const m = lastMatch(env);
  assert.equal(m.legs[0].starter_side, 2);
});

// Anna 60 [20,20,20], Ben 45 [15,15,15], then Anna throws T20 on 41 → bust. Ben 26, Anna is up again.
function bustStates(busted) {
  const darts = { throws: [60], sectors: ['T20'], busted };
  return [
    S.start, S.annaDart3, S.benUp, S.benDart3, S.annaUp2,
    { active: 0, panels: [P('Anna', [[60, cur(0)]], darts), P('Ben', [[45, cur(0)]])] },
    { active: 1, panels: [P('Anna', [[60, cur(0)]], darts), P('Ben', [[45, cur(0)]], { throws: [] })] },
    { active: 1, panels: [P('Anna', [[60, cur(0)]], darts), P('Ben', [[45, cur(26)]], { throws: [6, 10, 10] })] },
    { active: 0, panels: [P('Anna', [[60, 0, cur(0)]], { throws: [] }), P('Ben', [[45, 26, cur(0)]])] },
  ];
}

for (const marker of [true, false]) {
  test(`bust (${marker ? 'page marker "Überwurf"' : 'arithmetic only'}): visit 0 with the busting dart, remaining unchanged`, async () => {
    const env = await load();
    for (const s of bustStates(marker)) env.show(s);
    assertValid(env.events);
    const m = lastMatch(env);
    assert.equal(m.detail_level, 'throws');
    const v = m.legs[0].visits[2];
    assert.deepEqual(v, {
      side: 1, score: 0, remaining: 41, bust: true, darts_thrown: 3, darts: [{ score: 60, sector: 'T20' }],
    });
    assert.deepEqual(m.legs[0].visits.map((x) => [x.side, x.score]), [[1, 60], [2, 45], [1, 0], [2, 26]]);
  });
}

test('bust: the marker alone marks the visit even if the busting dart was never seen', async () => {
  const env = await load();
  const states = bustStates(true);
  // Anna's bust is only ever shown with the marker, never with its darts.
  states[5] = { active: 0, panels: [P('Anna', [[60, cur(0)]], { throws: [], busted: true }), P('Ben', [[45, cur(0)]])] };
  states[6] = { active: 1, panels: [P('Anna', [[60, cur(0)]], { throws: [], busted: true }), P('Ben', [[45, cur(0)]], { throws: [] })] };
  states[7] = { active: 1, panels: [P('Anna', [[60, cur(0)]], { throws: [], busted: true }), P('Ben', [[45, cur(26)]], { throws: [6, 10, 10] })] };
  for (const s of states) env.show(s);
  assertValid(env.events);
  const m = lastMatch(env);
  assert.equal(m.detail_level, 'visits');
  assert.equal(m.legs[0].visits[2].bust, true);
});

test('three misses are a plain 0 visit, not a bust', async () => {
  const env = await load();
  const miss = { throws: [0, 0, 0], sectors: ['Keine', 'Keine', 'Keine'] };
  const states = [
    S.start, S.annaDart3, S.benUp, S.benDart3, S.annaUp2,
    { active: 0, panels: [P('Anna', [[60, cur(0)]], miss), P('Ben', [[45, cur(0)]])] },
    { active: 1, panels: [P('Anna', [[60, cur(0)]], miss), P('Ben', [[45, cur(0)]], { throws: [] })] },
    { active: 1, panels: [P('Anna', [[60, cur(0)]], miss), P('Ben', [[45, cur(26)]], { throws: [6, 10, 10] })] },
    { active: 0, panels: [P('Anna', [[60, 0, cur(0)]], { throws: [] }), P('Ben', [[45, 26, cur(0)]])] },
  ];
  for (const s of states) env.show(s);
  assertValid(env.events);
  const v = lastMatch(env).legs[0].visits[2];
  assert.equal(v.bust, false);
  assert.deepEqual(v.darts.map((d) => d.sector), ['None', 'None', 'None']);
});

test('correction of the visit of the player who is no longer up: corrected darts replace the old ones', async () => {
  const env = await load();
  const anna = (extra, score = 60) => P('Anna', [[cur(score)]], extra);
  env.show(S.start);
  env.show(S.annaDart3);
  // Ben is up; Anna's panel still shows her darts and her visit as the latest (real page).
  env.show({ active: 1, panels: [anna({ throws: [20, 20, 20] }), P('Ben', [[cur(0)]], { throws: [] })] });
  // Correction in the modal: third dart T20 instead of S20 ... only the waiting panel changes.
  env.show({ active: 1, panels: [anna({ throws: [20, 60, 0], sectors: ['S20', 'T20', 'Keine'] }, 80), P('Ben', [[cur(0)]], { throws: [] })] });
  env.show({ active: 1, panels: [anna({ throws: [20, 60, 0], sectors: ['S20', 'T20', 'Keine'] }, 80), P('Ben', [[cur(45)]], { throws: [15, 15, 15] })] });
  assertValid(env.events);
  const m = lastMatch(env);
  assert.equal(m.detail_level, 'throws');
  assert.deepEqual(m.legs[0].visits[0], {
    side: 1, score: 80, remaining: 21, bust: false, darts_thrown: 3,
    darts: [{ score: 20, sector: 'S20' }, { score: 60, sector: 'T20' }, { score: 0, sector: 'None' }],
  });
});

test('waiting panel whose darts do not add up to its latest visit is not taken as that visit\'s darts', async () => {
  const env = await load();
  env.show(S.start);
  env.show(S.annaDart3);
  env.show({ active: 1, panels: [P('Anna', [[cur(60)]], { throws: [20, 20, 20] }), P('Ben', [[cur(0)]], { throws: [] })] });
  // Stale or half-rendered throws of the waiting panel (sum 45 ≠ 60) must not overwrite the remembered ones.
  env.show({ active: 1, panels: [P('Anna', [[cur(60)]], { throws: [15, 15, 15] }), P('Ben', [[cur(0)]], { throws: [] })] });
  env.show({ active: 1, panels: [P('Anna', [[cur(60)]], { throws: [15, 15, 15] }), P('Ben', [[cur(45)]], { throws: [15, 15, 15] })] });
  assertValid(env.events);
  assert.deepEqual(lastMatch(env).legs[0].visits[0].darts, [{ score: 20 }, { score: 20 }, { score: 20 }]);
});

test('sectors: Bull is recognised whatever the page calls the bullseye, other unknown labels drop the sectors', async () => {
  const env = await load();
  env.show(S.start);
  env.show({ active: 0, panels: [P('Anna', [[cur(50)]], { throws: [50, 0, 0], sectors: ['Bullseye', 'Keine', 'Keine'] }), P('Ben', [[cur(0)]])] });
  env.show({ active: 1, panels: [P('Anna', [[50, cur(0)]]), P('Ben', [[cur(0)]], { throws: [] })] });
  assertValid(env.events);
  assert.deepEqual(lastMatch(env).legs[0].visits[0].darts, [
    { score: 50, sector: 'Bull' }, { score: 0, sector: 'None' }, { score: 0, sector: 'None' },
  ]);
  const env2 = await load();
  env2.show(S.start);
  env2.show({ active: 0, panels: [P('Anna', [[cur(20)]], { throws: [20, 0, 0], sectors: ['Foo', 'Keine', 'Keine'] }), P('Ben', [[cur(0)]])] });
  env2.show({ active: 1, panels: [P('Anna', [[20, cur(0)]]), P('Ben', [[cur(0)]], { throws: [] })] });
  assert.deepEqual(lastMatch(env2).legs[0].visits[0].darts, [{ score: 20 }, { score: 0 }, { score: 0 }]);
});

// ---- Trial (3 players): the new leg's placeholder 0 lands in the finished leg of the next starter ----
// Real recording 2026-12-12 (trial recording, match 5): without handling, the 0 became a visit without darts and kept the
// whole match at detail_level visits; the leg starter marker no longer fitted the counts and was ignored.

// Leg 1 is over (Anna 60, 41 = 101; Anna started: Anna, Ben, Cleo, Anna). Ben has an extra trailing 0 and starts leg 2.
const TRIAL_LEG1_DONE = (benStarter) => ({
  active: 1,
  panels: [
    P('Anna', [[60, 41], [cur(0)]], { wonLegs: 1 }),
    P('Ben', [[45, 0], [cur(0)]], { throws: [], legStarter: benStarter }),
    P('Cleo', [[30], [cur(0)]]),
  ],
});

test('trial: placeholder 0 in the finished leg of the next starter is dropped (marker of leg 2)', async () => {
  const env = await load();
  env.show(TRIAL_LEG1_DONE(true));
  assertValid(env.events);
  const m = lastMatch(env);
  assert.equal(m.legs[0].starter_side, 1);
  assert.deepEqual(sideScores(m.legs[0], 2), [45]);
  assert.deepEqual(sideScores(m.legs[0], 3), [30]);
});

test('trial: placeholder 0 is dropped without a marker, the counts fit only one starter', async () => {
  const env = await load();
  env.show(TRIAL_LEG1_DONE(false));
  assertValid(env.events);
  const m = lastMatch(env);
  assert.equal(m.legs[0].starter_side, 1);
  assert.deepEqual(sideScores(m.legs[0], 2), [45]);
});

test('trial: a trailing 0 stays if the visit order allows it', async () => {
  const env = await load();
  // Ben started leg 1: Ben, Cleo, Anna, Ben, Cleo, Anna. Ben's last 0 is a real visit (2 visits = Anna's 2).
  env.show({
    active: 2,
    panels: [
      P('Anna', [[60, 41], [cur(0)]], { wonLegs: 1 }),
      P('Ben', [[45, 0], [cur(0)]], { throws: [] }),
      P('Cleo', [[30, 20], [cur(0)]], { throws: [] }),
    ],
  });
  const m = lastMatch(env);
  assert.deepEqual(sideScores(m.legs[0], 2), [45, 0]);
});

// Real case 2026-12-17 (Board 6): the waiting side busts and the opponent checks out right away. The bust
// is shown as an isCurrent 0 with the "Überwurf" marker and never gets its own next turn, so it was dropped
// and two visits of the winner followed each other.
test('bust of the waiting side directly before the opponent\'s checkout is kept as a visit', async () => {
  const env = await load();
  const bustDarts = { throws: [60], sectors: ['T20'], busted: true };
  const miss = { throws: [0, 0, 0], sectors: ['Keine', 'Keine', 'Keine'] };
  const states = [
    S.start, S.annaDart3, S.benUp, S.benDart3, S.annaUp2,
    { active: 0, panels: [P('Anna', [[60, cur(0)]], miss), P('Ben', [[45, cur(0)]])] },
    { active: 1, panels: [P('Anna', [[60, cur(0)]], miss), P('Ben', [[45, cur(0)]], { throws: [] })] },
    { active: 1, panels: [P('Anna', [[60, cur(0)]], miss), P('Ben', [[45, cur(0)]], bustDarts)] },
    { active: 0, panels: [P('Anna', [[60, 0, cur(0)]], { throws: [] }), P('Ben', [[45, cur(0)]], bustDarts)] },
    { active: 0, winner: 0, panels: [P('Anna', [[60, 0, cur(41)]], { throws: [1, 20, 20] }), P('Ben', [[45, cur(0)]], bustDarts)] },
  ];
  for (const s of states) env.show(s);
  assertValid(env.events);
  const m = lastMatch(env);
  assert.deepEqual(m.legs[0].visits.map((x) => [x.side, x.score]), [[1, 60], [2, 45], [1, 0], [2, 0], [1, 41]]);
  assert.equal(m.legs[0].visits[3].bust, true);
});
