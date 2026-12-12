// ODMP match builder: turns the content script's observation into an ODMP match
// (PROTOCOL Abschnitte 7.2–7.6, 8, 9 Regel 7). Reine Funktionen, Dual-Load.
// IIFE: classic scripts share the global let/const scope, only the exports escape.
(function () {
'use strict';

const dep = typeof module !== 'undefined' ? require('./odmp-validate') : globalThis.OdmpBridge;
const { normalizeName } = dep;

const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const FINISHED = ['won', 'drawn', 'abandoned'];
const isInt = (v) => Number.isInteger(v);
const sum = (a) => a.reduce((s, x) => s + x, 0);

// Position of side `side` in the throwing order starting at `starter` (0 = starter).
const pos = (side, starter, n) => (side - starter + n) % n;

// Do `counts` (visits per side) fit a leg that `starter` began?
function fits(counts, starter, nextSide, winnerSide) {
  const n = counts.length;
  if (winnerSide !== null) {
    // The leg ends with the winner's visit: sides up to and including the winner have c_w, the rest c_w − 1.
    const cw = counts[winnerSide - 1];
    if (cw < 1) return false;
    const pw = pos(winnerSide, starter, n);
    return counts.every((c, i) => c === (pos(i + 1, starter, n) <= pw ? cw : cw - 1));
  }
  const total = sum(counts);
  const full = Math.floor(total / n), rest = total % n;
  if (!counts.every((c, i) => c === (pos(i + 1, starter, n) < rest ? full + 1 : full))) return false;
  return nextSide === null || pos(nextSide, starter, n) === rest;
}

// Starter (1-based) of a leg. `hint` is the starter the page itself marked: it is taken if the visit
// counts allow it. Otherwise the counts decide; without a clear result it rotates from the previous leg.
function inferStarter(counts, nextSide, winnerSide, previousStarter, hint) {
  const n = counts.length;
  const alternate = previousStarter === null || previousStarter === undefined ? 1 : (previousStarter % n) + 1;
  const ns = nextSide === undefined ? null : nextSide;
  const ws = winnerSide === undefined ? null : winnerSide;
  const find = (next) => {
    const c = [];
    for (let s = 1; s <= n; s++) if (fits(counts, s, next, ws)) c.push(s);
    return c;
  };
  let candidates = find(ns);
  // nextSide can be one poll ahead of or behind the score: if it contradicts the counts, the counts alone apply.
  if (candidates.length === 0 && ns !== null) candidates = find(null);
  if (isInt(hint) && candidates.includes(hint)) return hint;
  if (candidates.length === 1) return candidates[0];
  return alternate;
}

const SECTOR_VALUE = /^(?:([SDT])(\d{1,2})|25|Bull|None)$/;
function sectorValue(x) {
  if (typeof x !== 'string') return null;
  const m = SECTOR_VALUE.exec(x);
  if (!m) return null;
  if (m[1]) return parseInt(m[2], 10) * { S: 1, D: 2, T: 3 }[m[1]];
  return x === '25' ? 25 : x === 'Bull' ? 50 : 0;
}
function sectorsFit(sec, darts) {
  return Array.isArray(sec) && Array.isArray(darts) && sec.length === darts.length &&
    sec.every((x, k) => sectorValue(x) === darts[k]);
}

const validScores = (darts) => Array.isArray(darts) && darts.length >= 1 && darts.length <= 3 &&
  darts.every((d) => isInt(d) && d >= 0 && d <= 60);

// Darts of a visit if they fit the visit, otherwise null.
// Fewer than 3 darts that already add up to a scoring visit: the darts not seen scored nothing (misses
// are shown late or not at all), so the visit is completed with zeros. A 0 visit is not completed this way:
// it could just as well be a bust whose busting dart was not seen.
function validDarts(darts, score, checkout) {
  if (!validScores(darts) || sum(darts) !== score) return null;
  if (darts.length === 3 || checkout) return darts;
  return score > 0 ? darts.concat(new Array(3 - darts.length).fill(0)) : null;
}

// Does a dart that leaves `rest` end the visit as a bust? null if the sector is needed to tell and unknown.
function busts(rest, out, sector) {
  if (rest < 0) return true;
  if (out !== 'straight' && rest === 1) return true;
  if (rest > 0 || out === 'straight') return false;
  if (typeof sector !== 'string') return null;
  const double = sector[0] === 'D' || sector === 'Bull';
  return out === 'double' ? !double : !(double || sector[0] === 'T');
}

// Darts of a 0 visit if they are a bust: the visit ends with the first dart that busts, which must be the
// last one listed. Darts of a bust do not add up to the score (each is listed with what it would have scored).
function bustDarts(darts, sectors, before, out) {
  if (!validScores(darts)) return null;
  let rest = before;
  for (let k = 0; k < darts.length; k++) {
    rest -= darts[k];
    const b = busts(rest, out, Array.isArray(sectors) ? sectors[k] : null);
    if (b === null) return null;
    if (b) return k === darts.length - 1 ? darts : null;
  }
  return null;
}

function buildSides(sides) {
  if (!Array.isArray(sides) || sides.length < 2 || sides.length > 3) return { error: 'Number of sides must be 2 or 3' };
  const seen = new Set();
  const out = [];
  for (let i = 0; i < sides.length; i++) {
    const names = sides[i] && Array.isArray(sides[i].names) ? sides[i].names : [];
    if (names.length < 1) return { error: `Side ${i + 1}: no player name` };
    const players = [];
    for (const raw of names) {
      const name = String(raw === null || raw === undefined ? '' : raw).trim();
      if (name === '') return { error: `Side ${i + 1}: empty player name` };
      if (Array.from(name).length > 80) return { error: `Side ${i + 1}: player name longer than 80 characters` };
      if (CONTROL_RE.test(name)) return { error: `Side ${i + 1}: player name contains control characters` };
      const key = normalizeName(name);
      if (seen.has(key)) return { error: `Duplicate player name: ${name}` };
      seen.add(key);
      players.push({ name });
    }
    out.push({ side: i + 1, players });
  }
  return { sides: out };
}

// An observed leg → { winner, starter, visits } (visits with _darts) or { error }.
function buildLeg(leg, idx, obs, n, previousStarter, isLast) {
  const perSide = leg && Array.isArray(leg.perSide) ? leg.perSide : [];
  if (perSide.length !== n) return { error: `Leg ${idx + 1}: ${n} sides expected` };
  const scores = perSide.map((p) => (p && Array.isArray(p.scores) ? p.scores : []));
  const darts = perSide.map((p) => (p && Array.isArray(p.darts) ? p.darts : []));
  const sectors = perSide.map((p) => (p && Array.isArray(p.sectors) ? p.sectors : []));
  const throwers = perSide.map((p) => (p && Array.isArray(p.throwers) ? p.throwers : []));
  const marked = perSide.map((p) => (p && Array.isArray(p.busts) ? p.busts : []));
  // Starter (1-based) the page marked for this leg, if any.
  const hint = leg && isInt(leg.starter) && leg.starter >= 1 && leg.starter <= n ? leg.starter : null;
  let winner = null;
  for (let i = 0; i < n; i++) {
    let rem = obs.startScore;
    for (let k = 0; k < scores[i].length; k++) {
      const s = scores[i][k];
      if (!isInt(s) || s < 0 || s > 180) return { error: `Leg ${idx + 1}, side ${i + 1}: score ${s} outside 0–180` };
      rem -= s;
      if (rem < 0) return { error: `Leg ${idx + 1}, side ${i + 1}: sum above ${obs.startScore}` };
      if (rem === 0 && k !== scores[i].length - 1) return { error: `Leg ${idx + 1}, side ${i + 1}: visits after the checkout` };
    }
    if (rem === 0) {
      if (winner !== null) return { error: `Leg ${idx + 1}: more than one checkout` };
      winner = i + 1;
    }
  }
  const counts = scores.map((s) => s.length);
  const starter = inferStarter(counts, isLast && winner === null ? obs.nextSide : null, winner, previousStarter, hint);

  // In rotation from the starter; the checkout always comes last (only it reaches 0).
  const visits = [];
  const rems = new Array(n).fill(obs.startScore);
  const rounds = Math.max(0, ...counts);
  let checkout = null;
  for (let r = 0; r < rounds; r++) {
    for (let p = 0; p < n; p++) {
      const i = (starter - 1 + p) % n;
      if (r >= counts[i]) continue;
      const score = scores[i][r];
      const before = rems[i];
      rems[i] -= score;
      const isCheckout = rems[i] === 0;
      const seen = darts[i][r];
      let d = validDarts(seen, score, isCheckout);
      let bust = false;
      if (score === 0) {
        // A bust is a 0 visit. The page says so itself ("Überwurf"); otherwise the darts show it.
        // Darts of a bust are only used if they really bust (otherwise they may lack the busting dart).
        const bd = bustDarts(seen, sectors[i][r], before, obs.out);
        const said = marked[i][r] === true;
        bust = bd !== null || said;
        // Marked but the darts do not show the busting dart: the darts are incomplete, drop them.
        d = bd !== null ? bd : (said ? null : d);
      }
      const v = { side: i + 1, score, remaining: rems[i], bust, darts_thrown: isCheckout && d ? d.length : 3 };
      Object.defineProperty(v, '_darts', { value: d, enumerable: false });
      Object.defineProperty(v, '_thrower', { value: throwers[i][r] === undefined ? null : throwers[i][r], enumerable: false });
      // Sectors only if complete and matching the darts one by one (e.g. T20 = 60).
      // Darts completed with misses get the sector None.
      let sec = d ? sectors[i][r] : null;
      if (Array.isArray(sec) && Array.isArray(seen) && d && d.length > seen.length && sec.length === seen.length) {
        sec = sec.concat(new Array(d.length - seen.length).fill('None'));
      }
      Object.defineProperty(v, '_sectors', { value: sectorsFit(sec, d) ? sec : null, enumerable: false });
      if (isCheckout) checkout = v; else visits.push(v);
    }
  }
  if (checkout) visits.push(checkout);
  return { winner, starter, visits };
}

function checkObs(obs) {
  if (!obs || typeof obs !== 'object') return 'observation missing';
  if (!isInt(obs.startScore) || obs.startScore < 2 || obs.startScore > 9999) return 'startScore 2–9999 expected';
  if (!['best_of', 'first_to'].includes(obs.format)) return 'format best_of or first_to expected';
  if (!isInt(obs.legsToWin) || obs.legsToWin < 1) return 'legsToWin ≥ 1 expected';
  if (!['straight', 'double', 'master'].includes(obs.out)) return 'out straight, double or master expected';
  if (!Array.isArray(obs.legs)) return 'legs expected';
  return null;
}

function buildMatch(obs) {
  const bad = checkObs(obs);
  if (bad) return { error: bad };
  const s = buildSides(obs.sides);
  if (s.error) return { error: s.error };
  const n = s.sides.length;

  const legs = [];
  const wins = new Array(n).fill(0);
  let previousStarter = null;
  let matchWinner = null;
  for (let i = 0; i < obs.legs.length && matchWinner === null; i++) {
    const isLast = i === obs.legs.length - 1;
    const b = buildLeg(obs.legs[i], i, obs, n, previousStarter, isLast);
    if (b.error) return { error: b.error };
    if (b.visits.length === 0 && !isLast) continue; // only the last leg may appear without visits
    if (b.winner === null && !isLast) return { error: `Leg ${i + 1}: no winner, but not the last leg` };
    previousStarter = b.starter;
    legs.push({ leg: legs.length + 1, set: null, starter_side: b.starter, winner_side: b.winner, ended_by: b.winner === null ? null : 'checkout', visits: b.visits });
    if (b.winner !== null) {
      wins[b.winner - 1]++;
      if (wins[b.winner - 1] >= obs.legsToWin) matchWinner = b.winner;
    }
  }

  // `player` on every visit of a side or on none (7.3): only if every visit's thrower is known and belongs to the side.
  const named = s.sides.map((side) => {
    const key = (x) => normalizeName(x);
    const members = new Map(side.players.map((p) => [key(p.name), p]));
    const all = legs.flatMap((l) => l.visits).filter((v) => v.side === side.side);
    return side.players.length > 1 && all.length > 0 && all.every((v) => members.has(key(v._thrower || ''))) ? members : null;
  });

  const visits = legs.flatMap((l) => l.visits);
  const throws = visits.length > 0 && visits.every((v) => v._darts);
  for (const l of legs) {
    l.visits = l.visits.map((v) => {
      const out = { side: v.side };
      const members = named[v.side - 1];
      if (members) out.player = { name: members.get(normalizeName(v._thrower)).name };
      Object.assign(out, { score: v.score, remaining: v.remaining, bust: v.bust, darts_thrown: v.darts_thrown });
      if (throws) out.darts = v._darts.map((d, k) => (v._sectors ? { score: d, sector: v._sectors[k] } : { score: d }));
      return out;
    });
  }

  const match = { match_id: obs.matchId, played_at: obs.playedAt };
  if (matchWinner !== null) match.ended_at = obs.now;
  Object.assign(match, {
    detail_level: throws ? 'throws' : 'visits',
    game: {
      start_score: obs.startScore, in: 'straight', out: obs.out, bull: '25_50',
      format: obs.format, legs_to_win: obs.legsToWin, max_legs: null, sets_to_win: null, max_rounds: null,
    },
    sides: s.sides,
    result: {
      outcome: matchWinner === null ? 'in_progress' : 'won', winner_side: matchWinner,
      legs: wins, sets: null, set_scores: null, set_winners: null,
    },
    legs,
  });
  return { match };
}

function abandonMatch(match, now) {
  const m = JSON.parse(JSON.stringify(match));
  m.result.outcome = 'abandoned';
  m.result.winner_side = null;
  m.ended_at = now;
  const last = Array.isArray(m.legs) && m.legs.length ? m.legs[m.legs.length - 1] : null;
  if (last && last.ended_by === null) {
    last.ended_by = 'abandoned';
    last.winner_side = null;
  }
  return m;
}

function eventKind(prevOutcome, match) {
  if (match.result.outcome === 'in_progress') return 'updated';
  return FINISHED.includes(prevOutcome) ? 'corrected' : 'completed';
}

const api = { buildMatch, inferStarter, abandonMatch, eventKind };
if (typeof module !== 'undefined') module.exports = api;
else globalThis.OdmpBridge = Object.assign(globalThis.OdmpBridge || {}, api);
})();
