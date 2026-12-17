'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateMatch, normalizeName, localIso, isTimestamp } = require('../extension/lib/odmp-validate.js');

const D = (score) => ({ score });

// Leg won by the starter: 180, 180, 141 (checkout with the third dart); opponent 100, 100.
function leg(n, side, other) {
  return {
    leg: n, set: null, starter_side: side, winner_side: side, ended_by: 'checkout',
    visits: [
      { side, score: 180, remaining: 321, bust: false, darts_thrown: 3, darts: [D(60), D(60), D(60)] },
      { side: other, score: 100, remaining: 401, bust: false, darts_thrown: 3, darts: [D(60), D(20), D(20)] },
      { side, score: 180, remaining: 141, bust: false, darts_thrown: 3, darts: [D(60), D(60), D(60)] },
      { side: other, score: 100, remaining: 301, bust: false, darts_thrown: 3, darts: [D(60), D(20), D(20)] },
      { side, score: 141, remaining: 0, bust: false, darts_thrown: 3, darts: [D(60), D(57), D(24)] },
    ],
  };
}

function fixture() {
  return {
    match_id: '6f1d2c9a-3b7e-4a4c-9e21-7d0b8f3a6c55',
    revision: 37,
    played_at: '2026-11-12T20:31:07+01:00',
    ended_at: '2026-11-12T21:12:40+01:00',
    event: 'Example League – Matchday 4 – Group A',
    match_number: '12',
    fixture_id: 'fx-2026-04-12',
    ranked: true,
    detail_level: 'throws',
    game: {
      start_score: 501, in: 'straight', out: 'double', bull: '25_50',
      format: 'best_of', legs_to_win: 3, max_legs: null, sets_to_win: null, max_rounds: null,
    },
    sides: [
      { side: 1, players: [{ name: 'Jane Doe' }] },
      { side: 2, players: [{ name: 'John Doe' }] },
    ],
    result: { outcome: 'won', winner_side: 1, legs: [3, 2], sets: null, set_scores: null, set_winners: null },
    legs: [leg(1, 1, 2), leg(2, 2, 1), leg(3, 1, 2), leg(4, 2, 1), leg(5, 1, 2)],
  };
}

test('valid match → []', () => {
  assert.deepEqual(validateMatch(fixture()), []);
});

test('type argument: outcome fits the message kind', () => {
  assert.deepEqual(validateMatch(fixture(), 'match.completed'), []);
  assert.match(validateMatch(fixture(), 'match.updated')[0], /outcome/);
});

test('result without legs detail (result) is valid', () => {
  const m = fixture();
  m.detail_level = 'result';
  delete m.legs;
  assert.deepEqual(validateMatch(m), []);
});

test('remaining ≠ previous remainder − score', () => {
  const m = fixture();
  m.legs[0].visits[1].remaining = 400;
  assert.match(validateMatch(m)[0], /remaining/);
});

test('last visit does not reach 0 despite ended_by checkout', () => {
  const m = fixture();
  const v = m.legs[4].visits[4];
  v.score = 100; v.remaining = 41; v.darts = [D(60), D(20), D(20)];
  assert.match(validateMatch(m)[0], /ended_by/);
});

test('result.legs ≠ leg wins (without sets)', () => {
  const m = fixture();
  m.result.legs = [4, 1];
  assert.match(validateMatch(m)[0], /result\.legs/);
});

test('Dart-Summe ≠ score', () => {
  const m = fixture();
  m.legs[0].visits[0].darts[2] = D(57);
  assert.match(validateMatch(m)[0], /darts/);
});

test('winner_side set for in_progress', () => {
  const m = fixture();
  m.result.outcome = 'in_progress';
  delete m.ended_at;
  assert.match(validateMatch(m)[0], /winner_side/);
});

test('ended_at missing for won', () => {
  const m = fixture();
  delete m.ended_at;
  assert.match(validateMatch(m)[0], /ended_at/);
});

test('Visit score 181', () => {
  const m = fixture();
  m.legs[0].visits[0].score = 181;
  assert.match(validateMatch(m)[0], /legs\[0\]\.visits\[0\]\.score/);
});

test('Dart score 61', () => {
  const m = fixture();
  m.legs[0].visits[1].darts[0] = D(61);
  assert.match(validateMatch(m).join('\n'), /darts\[0\]\.score/);
});

test('uppercase letters in match_id', () => {
  const m = fixture();
  m.match_id = m.match_id.toUpperCase();
  assert.match(validateMatch(m)[0], /match_id/);
});

test('revision must be an integer ≥ 1, if it is missing nothing is flagged', () => {
  const m = fixture();
  m.revision = 0;
  assert.match(validateMatch(m)[0], /revision/);
  m.revision = 1.5;
  assert.match(validateMatch(m)[0], /revision/);
  delete m.revision;
  assert.deepEqual(validateMatch(m), []);
});

test('two players with the same normalised name', () => {
  const m = fixture();
  m.sides[1].players[0].name = '  jane   DOE ';
  assert.match(validateMatch(m)[0], /name/);
});

test('same name with different external_id is allowed', () => {
  const m = fixture();
  m.sides[0].players[0].external_id = 'a';
  m.sides[1].players[0] = { name: 'Jane Doe', external_id: 'b' };
  assert.deepEqual(validateMatch(m), []);
});

test('name consisting only of spaces, and too long', () => {
  const m = fixture();
  m.sides[0].players[0].name = '   ';
  assert.match(validateMatch(m)[0], /name/);
  m.sides[0].players[0].name = 'x'.repeat(81);
  assert.match(validateMatch(m)[0], /name/);
});

test('Steuerzeichen in Strings', () => {
  const m = fixture();
  m.event = 'Liga\u0007';
  assert.match(validateMatch(m)[0], /event/);
});

test('timestamp without zone and ended_at before played_at', () => {
  const m = fixture();
  m.played_at = '2026-11-12T20:31:07';
  assert.match(validateMatch(m)[0], /played_at/);
  const n = fixture();
  n.ended_at = '2026-11-12T19:00:00+01:00';
  assert.match(validateMatch(n)[0], /ended_at/);
});

test('sets: sums, set_winners and sets', () => {
  const m = fixture();
  m.game.sets_to_win = 2;
  m.game.legs_to_win = 1;
  m.legs = [];
  const s1 = leg(1, 1, 2), s2 = leg(1, 2, 1), s3 = leg(1, 1, 2);
  s1.set = 1; s2.set = 2; s3.set = 3;
  m.legs = [s1, s2, s3];
  m.result = { outcome: 'won', winner_side: 1, legs: [2, 1], sets: [2, 1], set_scores: [[1, 0], [0, 1], [1, 0]], set_winners: [1, 2, 1] };
  assert.deepEqual(validateMatch(m), []);
  m.result.sets = [1, 2];
  assert.match(validateMatch(m)[0], /result\.sets/);
  m.result.sets = [2, 1];
  m.result.set_winners = [1, 2];
  assert.match(validateMatch(m)[0], /set_winners/);
  m.result.set_winners = [1, 2, 1];
  m.result.set_scores = [[1, 0], [0, 1], [1, 1]];
  assert.match(validateMatch(m)[0], /set_scores/);
});

test('bust, open visit and checkout with fewer than 3 darts', () => {
  const m = fixture();
  m.result = { outcome: 'in_progress', winner_side: null, legs: [0, 0], sets: null, set_scores: null, set_winners: null };
  delete m.ended_at;
  m.legs = [{
    leg: 1, set: null, starter_side: 1, winner_side: null, ended_by: null,
    visits: [
      { side: 1, score: 0, remaining: 501, bust: true, darts_thrown: 3, darts: [D(60), D(60), D(60)] },
      { side: 2, score: 60, remaining: 441, bust: false, darts_thrown: 3, darts: [D(20), D(20), D(20)] },
      { side: 1, score: 40, remaining: 461, bust: false, open: true, darts_thrown: 2, darts: [D(20), D(20)] },
    ],
  }];
  // Bust: dart sum may differ from score; remainder unchanged
  assert.deepEqual(validateMatch(m), []);
  m.legs[0].visits[2].remaining = 0;
  assert.ok(validateMatch(m).length > 0);
});

test('checkout with 2 darts is valid, dart sum must fit', () => {
  const m = fixture();
  const v = m.legs[0].visits[4];
  v.darts_thrown = 2; v.darts = [D(60), D(81)];
  assert.match(validateMatch(m)[0], /darts\[1\]\.score/); // 81 > 60
  v.score = 141; v.remaining = 0; v.darts = [D(60), D(60)];
  assert.match(validateMatch(m)[0], /darts/); // Summe 120 ≠ 141
  m.legs[0].visits[3].remaining = 301;
  v.score = 120; v.remaining = 21; // remainder not 0
  assert.ok(validateMatch(m).length > 0);
});

test('darts_thrown is 3, except on the checkout', () => {
  const m = fixture();
  m.legs[0].visits[0].darts_thrown = 2;
  assert.match(validateMatch(m)[0], /darts_thrown/);
});

test('player belongs to the side', () => {
  const m = fixture();
  m.legs[0].visits[0].player = { name: 'John Doe' };
  assert.match(validateMatch(m)[0], /player/);
  m.legs[0].visits[0].player = { name: ' jane  doe' };
  assert.deepEqual(validateMatch(m), []);
});

test('Leg-Nummerierung', () => {
  const m = fixture();
  m.legs[2].leg = 5;
  assert.match(validateMatch(m)[0], /leg/);
});

test('abandoned only in the last leg of a finished match', () => {
  const m = fixture();
  m.legs[0].ended_by = 'abandoned';
  m.legs[0].winner_side = null;
  assert.ok(validateMatch(m).some((e) => /ended_by/.test(e)));
});

test('normalizeName', () => {
  assert.equal(normalizeName(' John   Doe '), 'john doe');
  assert.equal(normalizeName('Jose\u0301'), normalizeName('Jos\u00e9'));
  assert.equal(normalizeName('A\t\nB'), 'a b');
});

test('isTimestamp', () => {
  assert.ok(isTimestamp('2026-11-12T22:12:40+01:00'));
  assert.ok(isTimestamp('2026-11-12T22:12:40.5Z'));
  assert.ok(!isTimestamp('2026-11-12T22:12:40'));
  assert.ok(!isTimestamp('2026-13-12T22:12:40Z'));
  assert.ok(!isTimestamp('2026-02-30T22:12:40Z'));
});

test('localIso: RFC 3339 with local offset', () => {
  const s = localIso(new Date(2026, 10, 12, 22, 12, 40));
  assert.ok(isTimestamp(s), s);
  assert.match(s, /[+-]\d\d:\d\d$|Z$/);
  assert.match(s, /^2026-11-12T22:12:40/);
  assert.ok(isTimestamp(localIso()));
});

test('order of play: a lost visit (same side twice in a row) is rejected', () => {
  const m = fixture();
  m.legs[0].visits.splice(3, 1); // opponent's second visit is missing
  assert.ok(validateMatch(m).some((e) => /order of play/.test(e)));
});

test('order of play: wrong starter_side is rejected', () => {
  const m = fixture();
  m.legs[0].starter_side = 2;
  assert.ok(validateMatch(m).some((e) => /order of play/.test(e)));
});
