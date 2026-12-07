// Dart tracker: remembers the dart scores seen live in the DOM, per visit.
// Key: "<legIndex>:<sideIndex>:<visitIndex>" (0-based).
// Runs in the content script and in Node (dual-load); snapshot()/restore() are JSON-serialisable.
// IIFE: classic scripts share the global let/const scope, only the exports escape.
(function () {
'use strict';

const MAX_DARTS = 3;

function createDartTracker() {
  let seqs = new Map();

  const isPrefix = (a, b) => a.length <= b.length && a.every((v, i) => v === b[i]);

  function observe(key, scores) {
    if (!Array.isArray(scores) || scores.length === 0 || scores.length > MAX_DARTS) return;
    const next = scores.slice();
    const cur = seqs.get(key);
    // A shorter observation that is a prefix of the remembered one does not overwrite it.
    if (cur && isPrefix(next, cur) && next.length < cur.length) return;
    seqs.set(key, next);
  }

  function get(key) {
    const cur = seqs.get(key);
    return cur && cur.length >= 1 && cur.length <= MAX_DARTS ? cur.slice() : null;
  }

  function resetAll() {
    seqs = new Map();
  }

  function snapshot() {
    const out = {};
    for (const [k, v] of seqs) out[k] = v.slice();
    return out;
  }

  function restore(obj) {
    seqs = new Map();
    if (!obj || typeof obj !== 'object') return;
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (Array.isArray(v) && v.length >= 1 && v.length <= MAX_DARTS && v.every(Number.isFinite)) {
        seqs.set(k, v.slice());
      }
    }
  }

  return { observe, get, resetAll, snapshot, restore };
}

const api = { createDartTracker };
if (typeof module !== 'undefined') module.exports = api;
else globalThis.OdmpBridge = Object.assign(globalThis.OdmpBridge || {}, api);
})();
