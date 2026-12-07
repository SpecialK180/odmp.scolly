// Validation of the popup settings (PROTOCOL section 13: TLS only, no HTTP fallback).
// Dual-load, IIFE: only the exports escape. Error messages never contain the token.
(function () {
'use strict';

const TOKEN_RE = /^[!-~¡-ÿ]+$/; // printable Latin-1 (no whitespace), otherwise fetch throws
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f]/;

function validateConfig(cfg) {
  const c = cfg !== null && typeof cfg === 'object' ? cfg : {};
  const str = (v) => (typeof v === 'string' ? v.trim() : '');
  const errors = [];

  const baseUrl = str(c.baseUrl).replace(/\/+$/, '');
  if (!/^https:\/\//i.test(baseUrl)) errors.push('The address must start with https://.');
  else if (baseUrl.length <= 'https://'.length) errors.push('The address contains no server name.');
  else if (/\s/.test(baseUrl)) errors.push('The address must not contain spaces.');

  const token = str(c.token);
  if (token === '') errors.push('The token must not be empty.');
  else if (!TOKEN_RE.test(token)) errors.push('The token may only contain printable characters (Latin-1) without spaces or control characters.');

  const device = str(c.device);
  const len = [...device].length;
  if (len < 1 || len > 40) errors.push('The device name must be 1 to 40 characters long.');
  else if (CONTROL_RE.test(device)) errors.push('The device name must not contain control characters.');

  if (errors.length) return { ok: false, errors };
  return { ok: true, cfg: { baseUrl, token, device } };
}

const api = { validateConfig };
if (typeof module !== 'undefined') module.exports = api;
else globalThis.OdmpBridge = Object.assign(globalThis.OdmpBridge || {}, api);
})();
