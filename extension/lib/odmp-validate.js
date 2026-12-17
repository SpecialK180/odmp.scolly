// ODMP consistency checker: PROTOCOL sections 5, 7 and 9 rule 7.
// Runs in the service worker, in the content script and in Node (dual-load).
// checkout_stats (7.7) is deliberately not checked.
// IIFE: classic scripts share the global let/const scope, only the exports escape.
(function () {
'use strict';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TS_RE = /^(\d{4})-(\d\d)-(\d\d)[Tt](\d\d):(\d\d):(\d\d)(?:\.\d+)?([Zz]|[+-]\d\d:\d\d)$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const SECTOR_RE = /^(?:[SDT](?:[1-9]|1\d|20)|25|Bull|None)$/;
const OUTCOMES = ['in_progress', 'won', 'drawn', 'abandoned'];
const FINISHED = ['won', 'drawn', 'abandoned'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = (v) => Number.isInteger(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER;
const cpLen = (s) => Array.from(s).length;

function normalizeName(name) {
  return String(name).normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

// Milliseconds since epoch, or null if not a valid RFC 3339 timestamp.
function parseTimestamp(s) {
  if (typeof s !== 'string') return null;
  const m = TS_RE.exec(s);
  if (!m) return null;
  const [, y, mo, d, h, mi, se, zone] = m;
  const Y = +y, M = +mo, Dd = +d, H = +h, Mi = +mi, S = +se;
  if (M < 1 || M > 12 || Dd < 1 || H > 23 || Mi > 59 || S > 60) return null;
  const dim = new Date(Date.UTC(Y, M, 0)).getUTCDate();
  if (Dd > dim) return null;
  let off = 0;
  if (zone !== 'Z' && zone !== 'z') {
    const oh = +zone.slice(1, 3), om = +zone.slice(4, 6);
    if (oh > 23 || om > 59) return null;
    off = (zone[0] === '-' ? -1 : 1) * (oh * 60 + om);
  }
  return Date.UTC(Y, M - 1, Dd, H, Mi, Math.min(S, 59)) - off * 60000;
}

const isTimestamp = (s) => parseTimestamp(s) !== null;

function localIso(d = new Date()) {
  const p = (n, w = 2) => String(Math.abs(n)).padStart(w, '0');
  const off = -d.getTimezoneOffset();
  const zone = off === 0 ? 'Z' : (off < 0 ? '-' : '+') + p(Math.trunc(Math.abs(off) / 60)) + ':' + p(Math.abs(off) % 60);
  return `${p(d.getFullYear(), 4)}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${zone}`;
}

// Identity of a player per 7.4 (within one match, without source.client).
function identity(p) {
  if (!isObj(p)) return null;
  if (p.id !== undefined && p.id !== null) return 'id:' + p.id;
  if (p.external_id !== undefined && p.external_id !== null) return 'ext:' + p.external_id;
  if (typeof p.name === 'string') return 'name:' + normalizeName(p.name);
  return null;
}

function checkControl(v, path, out) {
  if (typeof v === 'string') {
    if (CONTROL_RE.test(v)) out.push(`${path}: contains control characters`);
  } else if (Array.isArray(v)) {
    v.forEach((x, i) => checkControl(x, `${path}[${i}]`, out));
  } else if (isObj(v)) {
    for (const k of Object.keys(v)) {
      if (CONTROL_RE.test(k)) out.push(`${path}.${k}: member name contains control characters`);
      checkControl(v[k], `${path}.${k}`, out);
    }
  }
}

function checkOptString(v, path, min, max, out) {
  if (v === undefined) return;
  if (typeof v !== 'string' || cpLen(v) < min || cpLen(v) > max) out.push(`${path}: text of ${min}–${max} characters expected`);
}

function checkFormat(m, out) {
  if (typeof m.match_id !== 'string' || !UUID_RE.test(m.match_id)) out.push('match_id: lowercase UUID expected');
  if (m.revision !== undefined && (!isInt(m.revision) || m.revision < 1)) out.push('revision: integer ≥ 1 expected');
  if (!isTimestamp(m.played_at)) out.push('played_at: RFC 3339 timestamp with zone expected');
  if (m.ended_at !== undefined) {
    if (!isTimestamp(m.ended_at)) out.push('ended_at: RFC 3339 timestamp with zone expected');
    else if (isTimestamp(m.played_at) && parseTimestamp(m.ended_at) < parseTimestamp(m.played_at)) out.push('ended_at: is before played_at');
  }
  checkOptString(m.event, 'event', 1, 500, out);
  checkOptString(m.match_number, 'match_number', 1, 40, out);
  checkOptString(m.fixture_id, 'fixture_id', 1, 100, out);
  if (m.ranked !== undefined && typeof m.ranked !== 'boolean') out.push('ranked: boolean expected');
  if (!['result', 'visits', 'throws'].includes(m.detail_level)) out.push('detail_level: result, visits or throws expected');
}

function checkSides(m, out) {
  if (!Array.isArray(m.sides) || m.sides.length < 2) { out.push('sides: at least two sides expected'); return; }
  const seen = new Map();
  m.sides.forEach((s, i) => {
    const sp = `sides[${i}]`;
    if (!isObj(s)) { out.push(`${sp}: object expected`); return; }
    if (s.side !== i + 1) out.push(`${sp}.side: ${i + 1} expected`);
    if (s.start_score !== undefined && (!isInt(s.start_score) || s.start_score < 2 || s.start_score > 9999)) out.push(`${sp}.start_score: 2–9999 expected`);
    if (!Array.isArray(s.players) || s.players.length < 1) { out.push(`${sp}.players: at least one player expected`); return; }
    s.players.forEach((p, j) => {
      const pp = `${sp}.players[${j}]`;
      if (!isObj(p)) { out.push(`${pp}: object expected`); return; }
      if (typeof p.name !== 'string' || cpLen(p.name) < 1 || cpLen(p.name) > 80 || !/\S/.test(p.name)) {
        out.push(`${pp}.name: 1–80 characters including a non-space character expected`);
      }
      checkOptString(p.id, `${pp}.id`, 1, 80, out);
      checkOptString(p.external_id, `${pp}.external_id`, 1, 80, out);
      const key = identity(p);
      if (key !== null) {
        if (seen.has(key)) out.push(`${pp}.name: same identity as ${seen.get(key)}`);
        else seen.set(key, pp);
      }
    });
  });
}

function checkOutcome(m, type, out) {
  const r = m.result;
  if (!isObj(r)) { out.push('result: object expected'); return; }
  if (!OUTCOMES.includes(r.outcome)) { out.push('result.outcome: in_progress, won, drawn or abandoned expected'); return; }
  if (type === 'match.updated' && r.outcome !== 'in_progress') out.push('result.outcome: match.updated verlangt in_progress');
  if ((type === 'match.completed' || type === 'match.corrected') && r.outcome === 'in_progress') {
    out.push(`result.outcome: ${type} requires won, drawn or abandoned`);
  }
  const n = Array.isArray(m.sides) ? m.sides.length : 0;
  if (r.outcome === 'won') {
    if (!isInt(r.winner_side) || r.winner_side < 1 || r.winner_side > n) out.push('result.winner_side: winner side expected for won');
  } else if (r.winner_side !== null && r.winner_side !== undefined) {
    out.push(`result.winner_side: null expected for ${r.outcome}`);
  }
  const finished = FINISHED.includes(r.outcome);
  if (finished && m.ended_at === undefined) out.push('ended_at: missing in finished match');
  if (!finished && m.ended_at !== undefined) out.push('ended_at: must not be set for in_progress');
}

function checkScore(m, out) {
  const r = m.result;
  if (!isObj(r)) return;
  const n = Array.isArray(m.sides) ? m.sides.length : 0;
  const countsOk = (a) => Array.isArray(a) && a.length === n && a.every((x) => isInt(x) && x >= 0);
  if (!countsOk(r.legs)) out.push(`result.legs: ${n} numbers ≥ 0 expected`);
  const hasSets = r.set_scores != null || r.set_winners != null || r.sets != null;
  if (!hasSets) return;
  if (!Array.isArray(r.set_scores)) { out.push('result.set_scores: list expected'); return; }
  if (!r.set_scores.every(countsOk)) { out.push(`result.set_scores: je Satz ${n} numbers ≥ 0 expected`); return; }
  if (countsOk(r.legs)) {
    for (let k = 0; k < n; k++) {
      const sum = r.set_scores.reduce((a, s) => a + s[k], 0);
      if (sum !== r.legs[k]) out.push(`result.set_scores: sum for side ${k + 1} is ${sum}, result.legs has ${r.legs[k]}`);
    }
  }
  if (!Array.isArray(r.set_winners) || r.set_winners.length !== r.set_scores.length) {
    out.push('result.set_winners: one entry per set_scores entry expected');
    return;
  }
  if (!r.set_winners.every((w) => w === null || (isInt(w) && w >= 1 && w <= n))) {
    out.push('result.set_winners: side or null expected');
    return;
  }
  if (!countsOk(r.sets)) { out.push(`result.sets: ${n} numbers ≥ 0 expected`); return; }
  for (let k = 0; k < n; k++) {
    const wins = r.set_winners.filter((w) => w === k + 1).length;
    if (wins !== r.sets[k]) out.push(`result.sets: side ${k + 1} has ${wins} set wins in set_winners, result.sets has ${r.sets[k]}`);
  }
}

function checkDarts(v, vp, level, out) {
  const { darts } = v;
  if (darts === undefined) {
    if (level === 'throws') out.push(`${vp}.darts: required for throws`);
    return;
  }
  if (!Array.isArray(darts)) { out.push(`${vp}.darts: list expected`); return; }
  let sum = 0, scoresOk = true;
  darts.forEach((d, i) => {
    const dp = `${vp}.darts[${i}]`;
    if (!isObj(d) || !isInt(d.score) || d.score < 0 || d.score > 60) { out.push(`${dp}.score: 0–60 expected`); scoresOk = false; return; }
    sum += d.score;
    if (d.sector !== undefined && (typeof d.sector !== 'string' || !SECTOR_RE.test(d.sector))) out.push(`${dp}.sector: invalid sector`);
    if (d.coordinates !== undefined && !(Array.isArray(d.coordinates) && d.coordinates.length === 2 && d.coordinates.every((c) => typeof c === 'number'))) {
      out.push(`${dp}.coordinates: [x, y] expected`);
    }
  });
  if (v.bust === true) {
    if (darts.length < 1 || darts.length > 3) out.push(`${vp}.darts: 1–3 darts expected for a bust`);
  } else {
    if (darts.length !== v.darts_thrown) out.push(`${vp}.darts: ${v.darts_thrown} darts expected (darts_thrown), ${darts.length} present`);
    if (scoresOk && sum !== v.score) out.push(`${vp}.darts: Summe ${sum} ≠ score ${v.score}`);
  }
}

function checkVisit(v, vp, ctx, out) {
  const { m, leg, prev, isLastOfLeg, isLastLeg } = ctx;
  const n = m.sides.length;
  if (!isObj(v)) { out.push(`${vp}: object expected`); return null; }
  if (!isInt(v.side) || v.side < 1 || v.side > n) { out.push(`${vp}.side: side 1–${n} expected`); return null; }
  const side = m.sides[v.side - 1];
  if (v.player !== undefined) {
    const key = identity(v.player);
    const ok = key !== null && Array.isArray(side.players) && side.players.some((p) => identity(p) === key);
    if (!ok) out.push(`${vp}.player: does not belong to side ${v.side}`);
  }
  if (!isInt(v.score) || v.score < 0 || v.score > 180) { out.push(`${vp}.score: 0–180 expected`); return null; }
  if (!isInt(v.remaining) || v.remaining < 0) { out.push(`${vp}.remaining: integer ≥ 0 expected`); return null; }
  if (typeof v.bust !== 'boolean') out.push(`${vp}.bust: boolean expected`);
  if (!isInt(v.darts_thrown) || v.darts_thrown < 1 || v.darts_thrown > 3) out.push(`${vp}.darts_thrown: 1–3 expected`);

  const start = side.start_score !== undefined ? side.start_score : m.game && m.game.start_score;
  const before = prev[v.side] !== undefined ? prev[v.side] : start;
  if (isInt(before) && v.remaining !== before - v.score) {
    out.push(`${vp}.remaining: ${before - v.score} expected (${before} − ${v.score}), ${v.remaining} given`);
  }
  if (v.bust === true && v.score !== 0) out.push(`${vp}.score: 0 expected for bust`);
  if (v.remaining === 0 && !isLastOfLeg) out.push(`${vp}.remaining: only the last visit of a leg reaches 0`);
  if (v.bust === true && v.remaining === 0) out.push(`${vp}.remaining: a bust does not reach 0`);
  if (v.remaining !== 0 && v.darts_thrown !== 3 && v.open !== true) out.push(`${vp}.darts_thrown: 3 expected, except on the checkout`);
  if (v.open !== undefined && typeof v.open !== 'boolean') out.push(`${vp}.open: boolean expected`);
  if (v.open === true) {
    const openOk = isLastOfLeg && isLastLeg && m.result && m.result.outcome === 'in_progress';
    if (!openOk) out.push(`${vp}.open: only in the last visit of the running leg while in_progress`);
    if (v.bust !== false) out.push(`${vp}.bust: false expected for open`);
    if (v.remaining <= 0) out.push(`${vp}.remaining: above 0 expected for open`);
    if (Array.isArray(v.darts) && (v.darts.length < 1 || v.darts.length > 3 || v.darts.length !== v.darts_thrown)) {
      out.push(`${vp}.darts_thrown: must equal the number of darts for open`);
    }
  }
  checkDarts(v, vp, m.detail_level, out);
  prev[v.side] = v.remaining;
  return v;
}

function checkLegs(m, out) {
  if (!Array.isArray(m.sides) || m.sides.length < 2 || !isObj(m.result)) return;
  const level = m.detail_level;
  if (level === 'result') {
    if (m.legs !== undefined) out.push('legs: not allowed for detail_level result');
    return;
  }
  if (!Array.isArray(m.legs)) { out.push('legs: list expected for visits and throws'); return; }
  const n = m.sides.length;
  const finished = FINISHED.includes(m.result.outcome);
  const wins = new Array(n).fill(0);
  const setWins = new Map();
  const counters = new Map();
  let lastSet = 0;
  m.legs.forEach((leg, i) => {
    const lp = `legs[${i}]`;
    if (!isObj(leg)) { out.push(`${lp}: object expected`); return; }
    const isLastLeg = i === m.legs.length - 1;
    // Nummerierung
    const hasSet = leg.set !== null && leg.set !== undefined;
    if (hasSet) {
      if (!isInt(leg.set) || leg.set < 1) out.push(`${lp}.set: integer ≥ 1 or null expected`);
      else if (leg.set !== lastSet && leg.set !== lastSet + 1) out.push(`${lp}.set: ${lastSet} or ${lastSet + 1} expected, ${leg.set} given`);
      if (isInt(leg.set)) lastSet = Math.max(lastSet, leg.set);
    } else if (lastSet > 0) {
      out.push(`${lp}.set: use sets throughout or null throughout`);
    }
    const ck = hasSet ? leg.set : 0;
    const expected = (counters.get(ck) || 0) + 1;
    counters.set(ck, expected);
    if (leg.leg !== expected) out.push(`${lp}.leg: ${expected} expected, ${leg.leg} given`);
    if (!isInt(leg.starter_side) || leg.starter_side < 1 || leg.starter_side > n) out.push(`${lp}.starter_side: side 1–${n} expected`);
    const w = leg.winner_side;
    const wValid = isInt(w) && w >= 1 && w <= n;
    if (w !== null && w !== undefined && !wValid) out.push(`${lp}.winner_side: side 1–${n} or null expected`);
    if (wValid) {
      wins[w - 1]++;
      if (hasSet) {
        const a = setWins.get(leg.set) || new Array(n).fill(0);
        a[w - 1]++;
        setWins.set(leg.set, a);
      }
    } else if (hasSet && !setWins.has(leg.set)) {
      setWins.set(leg.set, new Array(n).fill(0));
    }
    // Visits
    const visits = leg.visits;
    if (!Array.isArray(visits)) { out.push(`${lp}.visits: list expected`); return; }
    const prev = {};
    let last = null;
    visits.forEach((v, j) => {
      last = checkVisit(v, `${lp}.visits[${j}]`, { m, leg, prev, isLastOfLeg: j === visits.length - 1, isLastLeg }, out);
    });
    // Order of play: the sides alternate from starter_side. A gap (a lost visit) shows up as two visits of the
    // same side in a row; such a match is not sent (real case 2026-12-17: a bust before the checkout was lost).
    if (isInt(leg.starter_side) && leg.starter_side >= 1 && leg.starter_side <= n) {
      const bad = visits.findIndex((v, j) => isObj(v) && v.side !== ((leg.starter_side - 1 + j) % n) + 1);
      if (bad >= 0) out.push(`${lp}.visits[${bad}].side: side ${((leg.starter_side - 1 + bad) % n) + 1} expected in the order of play (visit ${bad + 1}), ${visits[bad].side} given`);
    }
    const reached0 = last !== null && last.remaining === 0;
    // ended_by
    switch (leg.ended_by) {
      case 'checkout':
        if (!wValid) out.push(`${lp}.winner_side: side expected for ended_by checkout`);
        if (!reached0) out.push(`${lp}.ended_by: checkout, but the last visit does not reach 0`);
        else if (wValid && last.side !== w) out.push(`${lp}.ended_by: checkout visit does not belong to winner_side ${w}`);
        break;
      case 'round_limit':
        if (reached0) out.push(`${lp}.ended_by: round_limit, but the last visit reaches 0`);
        break;
      case 'abandoned':
        if (w !== null && w !== undefined) out.push(`${lp}.winner_side: null expected for ended_by abandoned`);
        if (!(isLastLeg && finished)) out.push(`${lp}.ended_by: abandoned only in the last leg of a finished match`);
        if (reached0) out.push(`${lp}.ended_by: abandoned, but the last visit reaches 0`);
        break;
      case null:
      case undefined:
        if (w !== null && w !== undefined) out.push(`${lp}.winner_side: null expected for ended_by null`);
        if (!(isLastLeg && !finished)) out.push(`${lp}.ended_by: null only in the last leg of a running match`);
        if (reached0) out.push(`${lp}.ended_by: null, but the last visit reaches 0`);
        break;
      default:
        out.push(`${lp}.ended_by: checkout, round_limit, abandoned or null expected`);
    }
  });

  const r = m.result;
  const hasSets = Array.isArray(r.set_scores);
  if (hasSets) {
    r.set_scores.forEach((s, k) => {
      const got = setWins.get(k + 1) || new Array(n).fill(0);
      if (Array.isArray(s) && s.some((x, t) => x !== got[t])) {
        out.push(`result.set_scores[${k}]: ${JSON.stringify(got)} expected from legs, ${JSON.stringify(s)} given`);
      }
    });
    if (setWins.size > r.set_scores.length) out.push('result.set_scores: fewer entries than sets in legs');
  } else if (Array.isArray(r.legs) && r.legs.some((x, k) => x !== wins[k])) {
    out.push(`result.legs: ${JSON.stringify(wins)} expected from legs, ${JSON.stringify(r.legs)} given`);
  }
  if (hasSets && Array.isArray(r.legs) && r.legs.some((x, k) => x !== wins[k])) {
    out.push(`result.legs: ${JSON.stringify(wins)} expected from legs, ${JSON.stringify(r.legs)} given`);
  }
}

// type (optional): 'match.updated' | 'match.completed' | 'match.corrected'
function validateMatch(match, type) {
  const out = [];
  if (!isObj(match)) return ['match: object expected'];
  checkControl(match, 'match', out);
  checkFormat(match, out);
  checkSides(match, out);
  checkOutcome(match, type, out);
  checkScore(match, out);
  checkLegs(match, out);
  return out;
}

const api = { validateMatch, normalizeName, localIso, isTimestamp };
if (typeof module !== 'undefined') module.exports = api;
else globalThis.OdmpBridge = Object.assign(globalThis.OdmpBridge || {}, api);
})();
