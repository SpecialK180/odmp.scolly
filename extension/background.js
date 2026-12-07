// Version of this code (= "version" in manifest.json, update together on every bump).
// Hard-wired instead of getManifest(): a stale service worker reports through
// getManifest() the new manifest version although it still runs old code.
// That is why source.version in the ODMP envelope comes from here as well.
const BACKGROUND_VERSION = '1.0.1';

// Glue only: the logic lives in lib/odmp-sender.js and the pure modules before it.
importScripts(
  'lib/odmp-validate.js',
  'lib/odmp-match.js',
  'lib/odmp-outbox.js',
  'lib/odmp-caps.js',
  'lib/config.js',
  'lib/odmp-sender.js',
);

const odmpSender = OdmpBridge.createSender({
  storage: chrome.storage.local,
  fetch: (url, init) => fetch(url, init),
  now: () => Date.now(),
  iso: () => OdmpBridge.localIso(),
  version: BACKGROUND_VERSION,
});

// Error messages never contain the token (the sender does not expose it).
const logError = (what) => (err) => console.warn('[ODMP] ' + what + ':', err && err.message);

function pump() {
  odmpSender.pump().catch(logError('Sending failed'));
}

chrome.runtime.onMessage.addListener((msg, _from, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return undefined;
  switch (msg.type) {
    case 'ODMP_EVENT':
      odmpSender.handleEvent({ kind: msg.kind, match: msg.match }).then(pump, logError('Event discarded'));
      return undefined;
    case 'ODMP_STATUS':
      odmpSender.getStatus().then(sendResponse, (err) => sendResponse({ error: err && err.message }));
      return true;
    case 'ODMP_RESUME':
      odmpSender.resume().then(() => { pump(); sendResponse({ ok: true }); },
        (err) => sendResponse({ ok: false, errors: [err && err.message] }));
      return true;
    case 'ODMP_CONFIG':
      odmpSender.setConfig(msg.cfg).then((r) => { sendResponse(r); if (r.ok) pump(); },
        (err) => sendResponse({ ok: false, errors: [err && err.message] }));
      return true;
    default:
      return undefined;
  }
});

chrome.alarms.create('odmp-pump', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'odmp-pump') pump();
});

pump();
