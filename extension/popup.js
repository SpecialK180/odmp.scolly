// ---- Version ----------------------------------------------------------------
document.getElementById('versionNr').textContent = chrome.runtime.getManifest().version;

// ---- ODMP: configuration and status -----------------------------------------
const UNAVAILABLE = 'Status unavailable';

// Response from the background or null (no receiver, lastError, error response).
function ask(msg, cb) {
  try {
    chrome.runtime.sendMessage(msg, (res) => {
      if (chrome.runtime.lastError || res === undefined || res === null) return cb(null);
      cb(res);
    });
  } catch (e) {
    cb(null);
  }
}

chrome.storage.local.get(['odmpConfig'], (stored) => {
  const cfg = (stored && stored.odmpConfig) || {};
  document.getElementById('baseUrl').value = cfg.baseUrl || '';
  document.getElementById('token').value = cfg.token || '';
  document.getElementById('device').value = cfg.device || '';
});

let clearTimer = null;
function showResult(lines, isError) {
  if (clearTimer) { clearTimeout(clearTimer); clearTimer = null; }
  const el = document.getElementById('saveResult');
  el.textContent = lines.join('\n');
  el.className = isError ? 'error' : '';
}

document.getElementById('save').addEventListener('click', () => {
  const cfg = {
    baseUrl: document.getElementById('baseUrl').value.trim(),
    token: document.getElementById('token').value.trim(),
    device: document.getElementById('device').value.trim(),
  };
  ask({ type: 'ODMP_CONFIG', cfg }, (res) => {
    if (!res) return showResult([UNAVAILABLE], true);
    if (res.ok) {
      showResult(['Settings saved!'], false);
      clearTimer = setTimeout(() => { clearTimer = null; showResult([], false); }, 2000);
      refreshStatus();
    } else {
      showResult(Array.isArray(res.errors) && res.errors.length ? res.errors.map(String) : ['Saving failed'], true);
    }
  });
});

function statusLine(parent, text, bad) {
  const div = document.createElement('div');
  div.textContent = text;
  if (bad) div.className = 'bad';
  parent.appendChild(div);
}

function renderStatus(st) {
  const box = document.getElementById('odmpStatus');
  const resume = document.getElementById('resume');
  box.textContent = '';
  if (!st || typeof st.configured !== 'boolean') {
    statusLine(box, UNAVAILABLE, true);
    resume.style.display = 'none';
    return;
  }
  statusLine(box, `Configured: ${st.configured ? 'yes' : 'no'}`);
  statusLine(box, `Queue: ${st.queued}`);
  if (st.paused) statusLine(box, `Paused: ${st.paused.code} – ${st.paused.message}`, true);
  if (st.lastReject) statusLine(box, `Last reject: ${st.lastReject.code} – ${st.lastReject.message}`);
  statusLine(box, 'Capabilities: ' + (st.capsFetchedAt ? new Date(st.capsFetchedAt).toLocaleString() : 'not loaded yet'));
  if (st.warning) statusLine(box, `Warning: ${st.warning}`);
  resume.style.display = st.paused ? '' : 'none';
}

function refreshStatus() {
  ask({ type: 'ODMP_STATUS' }, renderStatus);
}

document.getElementById('resume').addEventListener('click', () => {
  ask({ type: 'ODMP_RESUME' }, refreshStatus);
});

refreshStatus();
setInterval(refreshStatus, 1500);

// ---- Snapshot recorder ----------------------------------------------------
const SNAP_PREFIX = 'snap_';

function snapshotKeys(all) {
  return Object.keys(all).filter(k => k.startsWith(SNAP_PREFIX)).sort();
}

function refreshCount() {
  chrome.storage.local.get(null, (all) => {
    document.getElementById('snapCount').textContent = `${snapshotKeys(all).length} snapshots`;
  });
}

chrome.storage.local.get(['recordSnapshots'], (cfg) => {
  document.getElementById('record').checked = !!cfg.recordSnapshots;
});
document.getElementById('record').addEventListener('change', (e) => {
  chrome.storage.local.set({ recordSnapshots: e.target.checked });
});

document.getElementById('export').addEventListener('click', () => {
  chrome.storage.local.get(null, (all) => {
    const snapshots = snapshotKeys(all).map(k => all[k]);
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), snapshots })], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `odmp-snapshots-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  });
});

document.getElementById('clear').addEventListener('click', () => {
  chrome.storage.local.get(null, (all) => {
    chrome.storage.local.remove(snapshotKeys(all), refreshCount);
  });
});

refreshCount();
setInterval(refreshCount, 1500);
