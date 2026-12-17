// ODMP sender: transport over the HTTPS binding (PROTOCOL 13) around the pure outbox reducer.
// Validate locally (validateMatch), fit to capabilities (section 11), enqueue, send via fetch,
// map the response to an answer and apply it (rules 2, 9, 10). All dependencies are injected
// (storage, fetch, now, iso) so Node tests run without Chrome. Dual-load, IIFE.
// The token lives only in odmpConfig and in the Authorization header: never in other stored values,
// status, error messages or console output.
// Concurrency: storage read-modify-write runs under a mutex (no network inside it);
// pump is single-flight (at most one request in flight), so an event may be enqueued while a
// request is running; applyAnswer recognises the replaced message by its revision.
(function () {
'use strict';

const CLIENT = 'odmp-dart-bridge';
const SYSTEM = 'dart-web';
const KINDS = ['updated', 'completed', 'corrected'];
const KEYS = ['odmpConfig', 'odmpOutbox', 'odmpCaps', 'odmpWarning'];
const STATUS_CODES = { 401: 'unauthorized', 403: 'forbidden', 413: 'too_large', 429: 'rate_limited' };
const PAUSE_CODES = ['unauthorized', 'forbidden'];
const CAPS_RETRY_MS = 60_000; // after a failed caps fetch, retry no earlier than this (only for stale caps)
const FETCH_TIMEOUT_MS = 20_000;
const MAX_ROUNDS = 50; // guard against endless loops per pump run
const REQUIRED = ['validateMatch', 'localIso', 'emptyState', 'enqueue', 'pickNext', 'applyAnswer', 'resume', 'refit',
  'fitToCapabilities', 'capsAreStale', 'validateConfig'];

const noop = () => {};
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => JSON.parse(JSON.stringify(v));

function loadLib() {
  const lib = typeof module !== 'undefined'
    ? Object.assign({}, require('./odmp-validate.js'), require('./odmp-outbox.js'), require('./odmp-caps.js'), require('./config.js'))
    : (globalThis.OdmpBridge || {});
  const missing = REQUIRED.filter((n) => typeof lib[n] !== 'function');
  if (missing.length) {
    throw new Error('odmp-sender: fehlende Bibliotheksfunktionen ' + missing.join(', ') +
      ' (load odmp-validate, odmp-outbox, odmp-caps and config before odmp-sender)');
  }
  return lib;
}

// Envelope per PROTOCOL 5, fixed member order.
function buildEnvelope({ type, payload, sentAt, version, device }) {
  return {
    protocol: 'odmp/1',
    type,
    sent_at: sentAt,
    source: { client: CLIENT, version, device, system: SYSTEM },
    payload,
  };
}

// Wait after rate_limited in seconds, always 1..3600: 0, garbage or a past date must
// not lead to rapid-fire sending, and a huge value must not hold the message until a manual resume.
const RETRY_MIN_S = 1;
const RETRY_MAX_S = 3600;
const IMF_FIXDATE_RE = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/;
const clampRetry = (secs) => Math.min(RETRY_MAX_S, Math.max(RETRY_MIN_S, secs));

// Retry-After header: only whole seconds (^\d+$) or IMF-fixdate (RFC 9110). Result clamped,
// null if unreadable (then retry_after from the body applies, or 1 s).
function parseRetryAfter(value, now) {
  if (value === null || value === undefined) return null;
  const t = String(value).trim();
  if (/^\d+$/.test(t)) return clampRetry(Number(t));
  if (IMF_FIXDATE_RE.test(t)) {
    const at = Date.parse(t);
    if (Number.isFinite(at)) return clampRetry(Math.ceil((at - now) / 1000));
  }
  return null;
}

// payload.retry_after: only a positive integer counts, otherwise 1 s; clamped.
function bodyRetryAfter(v) {
  return Number.isInteger(v) && v > 0 ? clampRetry(v) : RETRY_MIN_S;
}

async function readJson(res) {
  try {
    return JSON.parse(await res.text());
  } catch {
    return undefined;
  }
}

// Valid ack/reject envelope -> answer, otherwise null.
function answerFromBody(body) {
  if (!isObj(body) || !isObj(body.payload)) return null;
  const p = body.payload;
  if (body.type === 'ack' && typeof p.stale === 'boolean' && Number.isInteger(p.revision) && p.revision >= 0) {
    return { type: 'ack', stale: p.stale, revision: p.revision };
  }
  if (body.type === 'reject' && typeof p.code === 'string' && p.code !== '') {
    const a = { type: 'reject', code: p.code, message: typeof p.message === 'string' ? p.message : '' };
    if (p.code === 'rate_limited') a.retry_after = bodyRetryAfter(p.retry_after);
    return a;
  }
  return null;
}

// HTTP response -> answer (PROTOCOL 13). 401/403/413/429 count as that code even without a body.
async function toAnswer(res, now) {
  const status = res.status;
  const parsed = answerFromBody(await readJson(res));
  if (status === 200) return parsed || { type: 'no_answer' };
  const code = STATUS_CODES[status];
  if (code) {
    const a = { type: 'reject', code, message: parsed && parsed.type === 'reject' ? parsed.message : '' };
    if (code === 'rate_limited') {
      const header = res.headers && typeof res.headers.get === 'function' ? res.headers.get('Retry-After') : null;
      const fromHeader = parseRetryAfter(header, now);
      const fromBody = parsed && parsed.type === 'reject' ? parsed.retry_after : undefined;
      a.retry_after = fromHeader !== null ? fromHeader : bodyRetryAfter(fromBody);
    }
    return a;
  }
  if (status === 408 || status >= 500) return { type: 'no_answer' };
  // 13: setup fault only without a valid reject body, otherwise the body applies.
  if (parsed && parsed.type === 'reject') return parsed;
  return { type: 'setup_fault', status };
}

function timeoutSignal() {
  return typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
    ? AbortSignal.timeout(FETCH_TIMEOUT_MS) : undefined;
}

function withoutPending(state, matchId) {
  const s = clone(state);
  delete s.pending[matchId];
  return s;
}

function createSender(deps) {
  const lib = loadLib();
  const storage = deps.storage;
  const doFetch = deps.fetch; // call as a local function (no this-binding to deps)
  const now = deps.now || (() => Date.now());
  const iso = deps.iso || (() => lib.localIso());
  const version = deps.version;

  let lock = Promise.resolve();
  const locked = (fn) => {
    const p = lock.then(fn);
    lock = p.then(noop, noop);
    return p;
  };
  let pumping = null;
  let rerun = false;
  let capsTriedAt = null;

  async function load() {
    const got = await storage.get(KEYS);
    const c = lib.validateConfig(got.odmpConfig);
    return {
      cfg: c.ok ? c.cfg : null,
      outbox: isObj(got.odmpOutbox) ? got.odmpOutbox : lib.emptyState(),
      capsRec: isObj(got.odmpCaps) ? got.odmpCaps : null,
      warning: typeof got.odmpWarning === 'string' ? got.odmpWarning : null,
    };
  }

  const authHeaders = (cfg) => ({ Authorization: 'Bearer ' + cfg.token });

  function handleEvent(ev) {
    return locked(async () => {
      const kind = ev && ev.kind;
      const match = ev && ev.match;
      if (!KINDS.includes(kind)) {
        await storage.set({ odmpWarning: 'Match discarded: unknown event kind ' + String(kind).slice(0, 40) });
        return;
      }
      let toSend = match;
      let warning = null;
      let errors = lib.validateMatch(toSend, 'match.' + kind);
      // Visits that break the order of play mean a visit was lost. Never send incomplete throw data and never
      // invent the missing visit: fall back to the result only, so the receiver still gets the score.
      if (errors.length && errors.every((e) => e.includes('order of play')) && Array.isArray(match.legs)) {
        const reduced = JSON.parse(JSON.stringify(match));
        reduced.detail_level = 'result';
        delete reduced.legs;
        if (lib.validateMatch(reduced, 'match.' + kind).length === 0) {
          warning = 'Visits dropped, result only: ' + errors[0];
          toSend = reduced;
          errors = [];
        }
      }
      if (errors.length) {
        await storage.set({ odmpWarning: 'Match discarded: ' + errors[0] });
        return;
      }
      const cur = await load();
      const fit = lib.fitToCapabilities(toSend, cur.capsRec ? cur.capsRec.caps : null, kind);
      if (fit.unfittable) {
        await storage.set({ odmpWarning: 'Match not sendable: ' + fit.unfittable });
        return;
      }
      await storage.set({ odmpOutbox: lib.enqueue(cur.outbox, fit.kind || kind, fit.match), odmpWarning: warning });
    });
  }

  // After new caps: re-fit messages never sent under a revision (rule 2 allows that).
  function refitUnsent(outbox, caps) {
    let s = outbox;
    let warning = null;
    for (const [id, p] of Object.entries(outbox.pending)) {
      if (p.revision !== null) continue;
      const fit = lib.fitToCapabilities(p.match, caps, p.kind);
      if (fit.unfittable) {
        s = withoutPending(s, id);
        warning = warning || 'Match not sendable: ' + fit.unfittable;
      } else if (JSON.stringify(fit.match) !== JSON.stringify(p.match) || (fit.kind && fit.kind !== p.kind)) {
        s = lib.refit(s, id, fit.match);
        if (fit.kind) s.pending[id].kind = fit.kind;
        s.pending[id].notBefore = p.notBefore; // a running wait (rate_limited) stays
      }
    }
    return { outbox: s, warning };
  }

  // GET /v1/capabilities. Result: 'ok' | 'failed' (not fatal, old caps stay) | 'paused'.
  async function refreshCaps(cfg) {
    capsTriedAt = now();
    let res;
    try {
      res = await doFetch(cfg.baseUrl + '/v1/capabilities', {
        method: 'GET', headers: { ...authHeaders(cfg), Accept: 'application/json' }, signal: timeoutSignal(),
      });
    } catch {
      return 'failed';
    }
    const body = await readJson(res);
    const parsed = answerFromBody(body);
    let code = STATUS_CODES[res.status];
    if (res.status === 200 && parsed && parsed.type === 'reject') code = parsed.code;
    if (PAUSE_CODES.includes(code)) {
      const message = parsed && parsed.type === 'reject' ? parsed.message : '';
      await locked(async () => {
        const cur = await load();
        const s = clone(cur.outbox);
        s.paused = { code, message };
        s.lastReject = { code, message, at: iso(), matchId: null };
        await storage.set({ odmpOutbox: s });
      });
      return 'paused';
    }
    if (res.status !== 200 || !isObj(body) || parsed) return 'failed';
    await locked(async () => {
      const cur = await load();
      const r = refitUnsent(cur.outbox, body);
      const upd = { odmpCaps: { caps: body, fetchedAt: now() }, odmpOutbox: r.outbox };
      if (r.warning) upd.odmpWarning = r.warning;
      await storage.set(upd);
    });
    return 'ok';
  }

  // fit_again (rule 10): fit the waiting message to the new caps, same revision.
  function fitAgain(matchId, revision) {
    return locked(async () => {
      const cur = await load();
      const p = cur.outbox.pending[matchId];
      if (!p || p.revision !== revision) return;
      const fit = lib.fitToCapabilities(p.match, cur.capsRec ? cur.capsRec.caps : null, p.kind);
      if (fit.unfittable) {
        await storage.set({ odmpOutbox: withoutPending(cur.outbox, matchId), odmpWarning: 'Match not sendable: ' + fit.unfittable });
      } else {
        const o = lib.refit(cur.outbox, matchId, fit.match);
        if (fit.kind) o.pending[matchId].kind = fit.kind;
        await storage.set({ odmpOutbox: o });
      }
    });
  }

  // Send one message. true if sent (further ones may then be due).
  async function pumpOnce() {
    const first = await locked(load);
    if (!first.cfg || first.outbox.paused) return false;
    if (!lib.pickNext(first.outbox, now()).send) return false;
    const fetchedAt = first.capsRec ? first.capsRec.fetchedAt : null;
    if (lib.capsAreStale(fetchedAt, now()) && (capsTriedAt === null || now() - capsTriedAt >= CAPS_RETRY_MS)) {
      if (await refreshCaps(first.cfg) === 'paused') return false;
    }

    const picked = await locked(async () => {
      const cur = await load();
      if (!cur.cfg || cur.outbox.paused) return null;
      const r = lib.pickNext(cur.outbox, now());
      if (!r.send) return null;
      await storage.set({ odmpOutbox: r.state }); // persist the revision before the message leaves the house
      return { send: r.send, cfg: cur.cfg };
    });
    if (!picked) return false;
    const { send, cfg } = picked;

    const body = JSON.stringify(buildEnvelope({
      type: send.type, payload: send.payload, sentAt: iso(), version, device: cfg.device,
    }));
    let answer;
    try {
      const res = await doFetch(cfg.baseUrl + '/v1/messages', {
        method: 'POST',
        headers: { ...authHeaders(cfg), 'Content-Type': 'application/json; charset=utf-8' },
        body,
        signal: timeoutSignal(),
      });
      answer = await toAnswer(res, now());
    } catch {
      answer = { type: 'no_answer' };
    }

    const effects = await locked(async () => {
      const cur = await load();
      const out = lib.applyAnswer(cur.outbox, send.matchId, send.payload.revision, answer, now(), iso());
      await storage.set({ odmpOutbox: out.state });
      return out.effects;
    });
    for (const effect of effects) {
      if (effect === 'refresh_capabilities') {
        if (await refreshCaps(cfg) === 'paused') return false;
      } else if (effect === 'fit_again') {
        await fitAgain(send.matchId, send.payload.revision);
      }
    }
    return true;
  }

  function pump() {
    if (pumping) {
      rerun = true;
      return pumping;
    }
    pumping = (async () => {
      try {
        do {
          rerun = false;
          for (let i = 0; i < MAX_ROUNDS && await pumpOnce(); i++);
        } while (rerun);
      } finally {
        pumping = null;
      }
    })();
    return pumping;
  }

  async function getStatus() {
    const cur = await load();
    const fetchedAt = cur.capsRec && Number.isFinite(cur.capsRec.fetchedAt) ? cur.capsRec.fetchedAt : null;
    return {
      configured: cur.cfg !== null,
      paused: cur.outbox.paused || null,
      lastReject: cur.outbox.lastReject || null,
      queued: Object.keys(cur.outbox.pending).length,
      capsFetchedAt: fetchedAt,
      warning: cur.warning,
    };
  }

  function resume() {
    return locked(async () => {
      const cur = await load();
      await storage.set({ odmpOutbox: lib.resume(cur.outbox) });
    });
  }

  async function setConfig(input) {
    const r = lib.validateConfig(input);
    if (!r.ok) return { ok: false, errors: r.errors };
    return locked(async () => {
      const got = await storage.get(['odmpConfig', 'odmpOutbox']);
      const old = isObj(got.odmpConfig) ? got.odmpConfig : {};
      const upd = { odmpConfig: r.cfg };
      if (old.token !== r.cfg.token || old.baseUrl !== r.cfg.baseUrl) {
        upd.odmpCaps = null; // caps belong to receiver and account: read again
        capsTriedAt = null;
        if (isObj(got.odmpOutbox) && got.odmpOutbox.paused) upd.odmpOutbox = lib.resume(got.odmpOutbox);
      }
      await storage.set(upd);
      return { ok: true };
    });
  }

  return { handleEvent, pump, getStatus, resume, setConfig };
}

const api = { createSender, buildEnvelope, parseRetryAfter };
if (typeof module !== 'undefined') module.exports = api;
else globalThis.OdmpBridge = Object.assign(globalThis.OdmpBridge || {}, api);
})();
