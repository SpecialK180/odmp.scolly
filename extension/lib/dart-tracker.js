// Dart tracker: remembers the dart scores seen live in the DOM, per visit, plus the leg starter per leg
// and the bust marker per visit.
// Key: "<legIndex>:<sideIndex>:<visitIndex>" (0-based).
// Runs in the content script and in Node (dual-load); snapshot()/restore() are JSON-serialisable.
// IIFE: classic scripts share the global let/const scope, only the exports escape.
(function () {
'use strict';

const MAX_DARTS = 3;
// Persisted sectors live next to the scores under "sec:<key>" (older stored states have none).
const SEC_PREFIX = 'sec:';
// Persisted throwers (doubles) live under "thr:<key>" (string = player name).
const THR_PREFIX = 'thr:';
// Leg starters ("ldr:<leg>" → side index) and bust markers ("bst:<key>" → true).
const LDR_PREFIX = 'ldr:';
const BST_PREFIX = 'bst:';
const SECTOR_RE = /^(?:[SDT](?:[1-9]|1\d|20)|25|Bull|None)$/;

function createDartTracker() {
  let seqs = new Map();
  let secs = new Map(); // key → sectors ('T20', 'S5', …) parallel to seqs, only if complete
  let thrs = new Map(); // key → name of the player who threw the visit (doubles)
  let ldrs = new Map(); // leg index → side index (0-based) the page marked as starter of that leg
  let busts = new Set(); // keys of visits the page showed as a bust

  const isPrefix = (a, b) => a.length <= b.length && a.every((v, i) => v === b[i]);

  const validSectors = (sectors, n) =>
    Array.isArray(sectors) && sectors.length === n && sectors.every((x) => typeof x === 'string' && SECTOR_RE.test(x));

  function observe(key, scores, sectors) {
    if (!Array.isArray(scores) || scores.length === 0 || scores.length > MAX_DARTS) return;
    const next = scores.slice();
    const cur = seqs.get(key);
    // A shorter observation that is a prefix of the remembered one does not overwrite it.
    if (cur && isPrefix(next, cur) && next.length < cur.length) return;
    seqs.set(key, next);
    if (validSectors(sectors, next.length)) secs.set(key, sectors.slice());
    else secs.delete(key);
  }

  // Sectors of the remembered darts, or null if unknown / incomplete.
  function getSectors(key) {
    const cur = seqs.get(key);
    const sec = secs.get(key);
    return cur && sec && sec.length === cur.length ? sec.slice() : null;
  }

  // The page marks the current thrower of the active team; the latest observation of a visit wins.
  function observeThrower(key, name) {
    if (typeof name === 'string' && name !== '') thrs.set(key, name);
  }

  function getThrower(key) {
    return thrs.has(key) ? thrs.get(key) : null;
  }

  // The page marks the starter of the running leg. The latest observation of a leg wins.
  function observeLegStarter(leg, side) {
    if (!Number.isInteger(leg) || leg < 0 || !Number.isInteger(side) || side < 0) return;
    ldrs.set(leg, side);
  }

  // Starter (0-based side) of a leg among n sides: the observed one, otherwise rotated from the
  // nearest observed leg (the starter rotates with every leg). null if nothing usable was observed.
  function getLegStarter(leg, n) {
    if (!Number.isInteger(leg) || leg < 0 || !Number.isInteger(n) || n < 1) return null;
    if (ldrs.has(leg) && ldrs.get(leg) < n) return ldrs.get(leg);
    let best = null;
    for (const [l, side] of ldrs) {
      if (side >= n) continue;
      if (best === null || Math.abs(l - leg) < Math.abs(best[0] - leg)) best = [l, side];
    }
    return best === null ? null : (((best[1] + leg - best[0]) % n) + n) % n;
  }

  function observeBust(key) {
    busts.add(key);
  }

  function isBust(key) {
    return busts.has(key);
  }

  function get(key) {
    const cur = seqs.get(key);
    return cur && cur.length >= 1 && cur.length <= MAX_DARTS ? cur.slice() : null;
  }

  function resetAll() {
    seqs = new Map();
    secs = new Map();
    thrs = new Map();
    ldrs = new Map();
    busts = new Set();
  }

  function snapshot() {
    const out = {};
    for (const [k, v] of seqs) out[k] = v.slice();
    for (const [k, v] of secs) out[SEC_PREFIX + k] = v.slice();
    for (const [k, v] of thrs) out[THR_PREFIX + k] = v;
    for (const [l, v] of ldrs) out[LDR_PREFIX + l] = v;
    for (const k of busts) out[BST_PREFIX + k] = true;
    return out;
  }

  function restore(obj) {
    seqs = new Map();
    secs = new Map();
    thrs = new Map();
    ldrs = new Map();
    busts = new Set();
    if (!obj || typeof obj !== 'object') return;
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (k.startsWith(THR_PREFIX)) {
        if (typeof v === 'string' && v !== '') thrs.set(k.slice(THR_PREFIX.length), v);
        continue;
      }
      if (k.startsWith(LDR_PREFIX)) {
        observeLegStarter(Number(k.slice(LDR_PREFIX.length)), v);
        continue;
      }
      if (k.startsWith(BST_PREFIX)) {
        if (v === true) busts.add(k.slice(BST_PREFIX.length));
        continue;
      }
      if (k.startsWith(SEC_PREFIX)) continue;
      if (Array.isArray(v) && v.length >= 1 && v.length <= MAX_DARTS && v.every(Number.isFinite)) {
        seqs.set(k, v.slice());
        const sec = obj[SEC_PREFIX + k];
        if (validSectors(sec, v.length)) secs.set(k, sec.slice());
      }
    }
  }

  return {
    observe, observeThrower, getThrower, observeLegStarter, getLegStarter, observeBust, isBust,
    get, getSectors, resetAll, snapshot, restore,
  };
}

const api = { createDartTracker };
if (typeof module !== 'undefined') module.exports = api;
else globalThis.OdmpBridge = Object.assign(globalThis.OdmpBridge || {}, api);
})();
