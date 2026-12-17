// Version of this code (= "version" in manifest.json, update together on every bump).
// Hard-wired instead of getManifest(): this shows in the popup which code
// is really running, even if Chrome still runs old code after an update.
const CONTENT_VERSION = '1.1.2';

// Content script: reads the page DOM, rebuilds the complete ODMP match from the history
// on every relevant change and reports it to the background ({type:'ODMP_EVENT', kind, match}).
// Only the background (outbox) assigns the revision. The lib files (manifest order) live
// under globalThis.OdmpBridge.
// IIFE: classic scripts share the global let/const scope with the lib files.
(function () {
'use strict';

const {
  buildMatch, eventKind, createDartTracker, resolveSession, isCorrectionOf, parseMode, localIso, normalizeName,
} = globalThis.OdmpBridge;

const POLL_INTERVAL = 500;
// Duel (2) or trial (3) panels.
const MAX_PLAYERS = 3;
const KEY_SESSION = 'odmpSession';
const KEY_TRACKER = 'odmpTracker';
const KEY_WARNING = 'odmpWarning';

// Building starts only after session and tracker are restored (otherwise a new match_id after a reload).
let ready = false;
let session = null;          // { matchId, playedAt, playersKey, visitCount, lastMatch }
let tracker = createDartTracker();
let trackerHash = null;      // last stored tracker state (JSON)
let lastSig = '';            // signature of the last built DOM state (gating)
let lastWarning = null;      // last stored odmpWarning (null = none)
const RESTART_CONFIRM_POLLS = 6; // 3 s of empty history before it counts as a rematch
let emptyPolls = 0;          // consecutive polls with an empty history (rematch candidate)
let firstDartAt = null;      // time the first dart of a not yet built match was seen (played_at, PROTOCOL 7)

function getText(el) {
  if (!el) return '';
  return el.textContent.trim();
}

// The page generates CSS-module class names as "styles_<component>__<hash>".
// The hash changes with every deployment, the component name before it
// stays stable. So instead of exact classes we match by prefix.
// Two different components never share the same name followed by "__"
// (e.g. "verticalLeg__" does not match "verticalLegScores__").
function byPrefix(root, prefix) {
  return root.querySelector(`[class*="${prefix}"]`);
}

function allByPrefix(root, prefix) {
  return root.querySelectorAll(`[class*="${prefix}"]`);
}

function hasClassPrefix(el, prefix) {
  if (!el) return false;
  for (const c of el.classList) {
    if (c.startsWith(prefix)) return true;
  }
  return false;
}

// Direct text content only: visit divs contain a child with the visit number.
function getTextNodeOnly(el) {
  if (!el) return '';
  let text = '';
  el.childNodes.forEach(node => {
    if (node.nodeType === Node.TEXT_NODE) text += node.textContent;
  });
  return text.trim();
}

// Leg blocks of a panel, newest leg first; per block the visits chronologically with isCurrent.
function extractBlocks(panel) {
  // Vertikal (Board ausgeblendet): verticalLeg → scoreVertical
  // Horizontal (Board sichtbar):   horizontalLeg → scoreHorizontal
  // ASSUMPTION: isCurrent class and DOM order (newest leg / newest visit first)
  // are identical in both layouts.
  const isHorizontal = !!byPrefix(panel, 'styles_historyContainerHorizontal__');
  const legSel = isHorizontal ? '[class*="styles_horizontalLeg__"]' : '[class*="styles_verticalLeg__"]';
  const visitSel = isHorizontal ? '[class*="styles_scoreHorizontal__"]' : '[class*="styles_scoreVertical__"]';

  const blocks = [];
  panel.querySelectorAll(legSel).forEach(block => {
    const raw = [];
    block.querySelectorAll(visitSel).forEach(el => {
      const score = parseInt(getTextNodeOnly(el), 10);
      if (!isNaN(score)) raw.push({ score, isCurrent: hasClassPrefix(el, 'styles_isCurrent__') });
    });
    if (raw.length > 0) blocks.push(raw.reverse());
  });
  return blocks;
}

// Score sequence of a block without the isCurrent placeholder (0).
const fingerprint = (block) => block.filter(v => !(v.isCurrent && v.score === 0)).map(v => v.score).join(',');

const isDupPair = (blocks) => blocks.length >= 2 && fingerprint(blocks[0]) === fingerprint(blocks[1]);

// ASSUMPTION: on a leg transition the page may briefly render the just-finished leg twice in a panel:
// newest block = residual with isCurrent, followed by the same sequence completed.
// Per panel the residual (newest block) is then dropped, but only if
//  - the newest block carries an isCurrent visit and the panel shows no WinnerTile
//    (with a WinnerTile the block is the just-won, real leg), and
//  - no other panel in the newest block already has completed visits that are not themselves
//    such a duplicate (otherwise a new leg with the same score sequence is really running).
//    Open (review P2, deferred): if the other side only has the placeholder in the new leg, a genuine
//    new leg with the same score sequence is dropped until that side's first visit.
function dropResidualBlocks(players, winnerTilePanelIdx) {
  const residual = players.map((p, i) =>
    i !== winnerTilePanelIdx && isDupPair(p.blocks) && p.blocks[0].some(v => v.isCurrent));
  players.forEach((p, i) => {
    if (!residual[i]) return;
    const othersFresh = players.every((q, j) => j === i || isDupPair(q.blocks) ||
      !q.blocks[0] || !q.blocks[0].some(v => !v.isCurrent));
    if (othersFresh) p.dropResidual = true;
  });
  players.forEach(p => {
    if (p.dropResidual) p.blocks.splice(0, 1);
    delete p.dropResidual;
  });
}

// Completed legs (chronological, scores only) and the running leg (with isCurrent).
function splitLegs(blocks) {
  const completedLegs = [];
  let currentLeg = null;
  for (const chrono of blocks) {
    // ASSUMPTION: the running leg is the (newest) block with an isCurrent visit;
    // each panel carries its running visit or a placeholder (score 0) there.
    if (!currentLeg && chrono.some(v => v.isCurrent)) {
      // Leg-transition quirk: the new leg's block briefly shows a leading placeholder (score 0)
      // followed by stale visits of the previous leg. A placeholder is only ever the LAST item
      // of a genuine block, so everything after it is stale and is cut off.
      const ph = chrono.findIndex(v => v.isCurrent && v.score === 0);
      currentLeg = ph >= 0 && ph < chrono.length - 1 ? chrono.slice(0, ph + 1) : chrono;
    } else {
      // Older block: isCurrent placeholders with 0 are not visits.
      completedLegs.unshift(chrono.filter(v => !(v.isCurrent && v.score === 0)).map(v => v.score));
    }
  }
  return { completedLegs, currentLeg: currentLeg || [] };
}

function extractPlayer(panel) {
  // Doubles: one playerContainer wrapper per team member with its own nickname element.
  // Singles: nickname element directly in the panel. Empty names stay empty (buildMatch reports them).
  const containers = allByPrefix(panel, 'styles_playerContainer__');
  const names = containers.length > 0
    ? Array.from(containers).map(c => getText(byPrefix(c, 'styles_nickname__')))
    : [getText(byPrefix(panel, 'styles_nickname__'))];

  // Doubles: the page marks the teammate who is not up with "styles_secondary__" on the nickname;
  // the other one is the current thrower. Only trusted if exactly one name is unmarked.
  let activeName = null;
  if (containers.length > 1) {
    const open = Array.from(containers)
      .map(c => byPrefix(c, 'styles_nickname__'))
      .filter(n => n && !hasClassPrefix(n, 'styles_secondary__'));
    if (open.length === 1) activeName = getText(open[0]) || null;
  }

  // Won legs: generic label/value pair ("Legs" / number). Veto in restartConfirmed(), evidence for leg wins in the checkout and in forcedRestart().
  let wonLegs = 0;
  for (const labelEl of allByPrefix(panel, 'styles_label__')) {
    if (getText(labelEl) === 'Legs') {
      wonLegs = parseInt(getText(byPrefix(labelEl.parentElement, 'styles_value__')), 10) || 0;
      break;
    }
  }

  // Active throws of the running visit (1–3 darts).
  // ASSUMPTION: a dart score is a number in "throwActive dd span".
  // ASSUMPTION: only the active panel (or the WinnerTile panel) shows throws of the running
  // visit; stale throws in a freshly active panel are caught by the sum check in buildMatch.
  // The sector label ("S20", "T20", "D19") sits in the sibling <dt> of the score <dd>; the
  // label must fit the score (S/D/T × number, 25, Bull = 50), otherwise it is dropped.
  const activeThrows = [];
  const activeSectors = [];
  panel.querySelectorAll('[class*="styles_throwActive__"] dd span').forEach(el => {
    const v = parseInt(getText(el), 10);
    if (isNaN(v)) return;
    activeThrows.push(v);
    const dd = el.closest('dd');
    const dt = dd && dd.parentElement ? dd.parentElement.querySelector('dt') : null;
    activeSectors.push(dt ? sectorFor(getText(dt), v) : null);
  });
  const hasActiveThrows = panel.querySelector('[class*="styles_throwActive__"]') !== null;

  // Real recording (2026-12-09): the starter of the running leg carries a marker next to the nickname.
  // It flips together with the history of the new leg (the old leg's WinnerTile still shows the old marker).
  const isLegStarter = panel.querySelector('[data-label="leg-starter"]') !== null;
  // A bust shows "Überwurf" in the status area (German UI) of the busting panel until its next turn; the
  // history keeps the visit as 0 with the remainder unchanged.
  const busted = byPrefix(panel, 'styles_statusInfoBusted__') !== null;

  return {
    names, activeName, wonLegs, activeThrows, activeSectors, hasActiveThrows, isLegStarter, busted, blocks: extractBlocks(panel),
  };
}

// Raw DOM state (also stored by the snapshot recorder as "extracted").
function extractGameData() {
  const playerList = byPrefix(document, 'styles_playerTabDetailsContainer__');
  if (!playerList) return null;
  const panels = Array.from(playerList.querySelectorAll(':scope > li')).slice(0, MAX_PLAYERS);
  if (panels.length < 2) return null;

  // The WinnerTile sits in the leg winner's panel (replacing the counter there).
  const winnerTileEl = byPrefix(document, 'styles_winnerTile__');
  const winnerTilePanelIdx = winnerTileEl ? panels.findIndex(p => p.contains(winnerTileEl)) : -1;

  // "501 ∙ Best Of 5 legs ∙ D-Out"
  const modeEl = byPrefix(document, 'styles_topbarRole__');
  const mode = parseMode(modeEl ? modeEl.textContent : '');

  // isActive sits on the panel <li> of the throwing player; -1 if none is marked.
  const activePlayerIndex = panels.findIndex(p => hasClassPrefix(p, 'styles_isActive__'));

  const players = panels.map(extractPlayer);
  dropResidualBlocks(players, winnerTilePanelIdx);
  players.forEach(p => Object.assign(p, splitLegs(p.blocks)));

  // Panel that carries the leg-starter marker; -1 unless exactly one does (several markers = transition).
  const starters = players.map((p, i) => (p.isLegStarter ? i : -1)).filter(i => i >= 0);

  return {
    mode,
    players,
    winnerTileVisible: !!winnerTileEl,
    winnerTilePanelIdx,
    activePlayerIndex,
    legStarterIdx: starters.length === 1 ? starters[0] : -1,
  };
}

// Does lastMatch know leg `leg` as won by side `side` (0-based) with exactly these visits?
function decidedBy(leg, side, scores) {
  const l = session && session.lastMatch && Array.isArray(session.lastMatch.legs) ? session.lastMatch.legs[leg] : null;
  if (!l || l.winner_side !== side + 1) return false;
  const seen = l.visits.filter(v => v.side === side + 1).map(v => v.score);
  return seen.length === scores.length && seen.every((s, k) => s === scores[k]);
}

// ASSUMPTION: each panel shows one block per completed leg; aligned from the oldest leg.
const runningLeg = (players) => Math.max(0, ...players.map(p => p.completedLegs.length));

// Did lastMatch already record visit `k` of `side` (0-based) in leg `leg` as a bust?
function knownBust(leg, side, k) {
  const l = session && session.lastMatch && Array.isArray(session.lastMatch.legs) ? session.lastMatch.legs[leg] : null;
  if (!l || !Array.isArray(l.visits)) return false;
  const v = l.visits.filter(x => x.side === side + 1)[k];
  return !!v && v.bust === true && v.score === 0;
}

// Did lastMatch already record visit `k` of `side` (0-based) in leg `leg` as a bust?
function knownBust(leg, side, k) {
  const l = session && session.lastMatch && Array.isArray(session.lastMatch.legs) ? session.lastMatch.legs[leg] : null;
  if (!l || !Array.isArray(l.visits)) return false;
  const v = l.visits.filter(x => x.side === side + 1)[k];
  return !!v && v.bust === true && v.score === 0;
}

// Completed visits only: { legs: [[scores per side]], current: [scores per side], curLeg }.
function committedVisits(data) {
  const { players, winnerTileVisible, winnerTilePanelIdx, activePlayerIndex } = data;
  const curLeg = runningLeg(players);
  const legs = [];
  for (let l = 0; l < curLeg; l++) legs.push(players.map(p => p.completedLegs[l] || []));
  dropStaleZeros(legs, data.mode.startScore, (l) => tracker.getLegStarter(l, players.length));
  const liveCounted = players.map(() => false);
  const completedWins = players.map((_, i) =>
    legs.filter(perSide => perSide[i].reduce((t, x) => t + x, 0) === data.mode.startScore).length);
  const current = players.map((p, i) => {
    let rest = data.mode.startScore;
    const out = [];
    for (const v of p.currentLeg) {
      let take;
      if (!v.isCurrent) take = true;
      // A checkout in the WinnerTile counts as completed (winner = WinnerTile panel).
      else if (winnerTileVisible && i === winnerTilePanelIdx) take = v.score > 0;
      // A bust of a waiting side right before the opponent's checkout never gets a next turn of its own: the
      // page still shows it as isCurrent 0 with the "Überwurf" marker. Real case 2026-12-17: it was dropped and
      // the winner had two visits in a row. Kept while the WinnerTile is up and, evidenced by lastMatch,
      // after it (leg-transition residual).
      else if (v.score === 0 && i !== winnerTilePanelIdx &&
               ((winnerTileVisible && p.busted) || knownBust(curLeg, i, out.length))) take = true;
      // A bust of a waiting side right before the opponent's checkout never gets a next turn of its own: the
      // page still shows it as isCurrent 0 with the "Überwurf" marker. Real case 2026-12-17: it was dropped and
      // the winner had two visits in a row. Kept while the WinnerTile is up and, evidenced by lastMatch,
      // after it (leg-transition residual).
      else if (v.score === 0 && i !== winnerTilePanelIdx &&
               ((winnerTileVisible && p.busted) || knownBust(curLeg, i, out.length))) take = true;
      // After the WinnerTile (winner still active or none active: leg-transition residual,
      // match-end screen) the checkout stays counted, but only if lastMatch already knows this leg
      // as won by this side with exactly this visit (the WinnerTile was seen;
      // lastMatch is persisted, so this also holds after a reload). Without this evidence a bust
      // that briefly appears as a running score equal to the remainder (S20+S20 on 40) could win a leg.
      // Second evidence: the panel's legs label already counts this leg (more than the wins in
      // the completed legs). That holds if lastMatch was overwritten by an unfitting intermediate state
      // (residual quirk at match end).
      // ASSUMPTION: the page increments the legs label on a leg win (possibly delayed), not on a
      // bust, and takes it back on a correction.
      else if (v.score > 0 && v.score === rest &&
               (decidedBy(curLeg, i, [...out, v.score]) || p.wonLegs > completedWins[i])) take = true;
      // Running visit of the active side: only after the player change.
      else if (i === activePlayerIndex) take = false;
      // ASSUMPTION: isCurrent with 0 and no throwActive is a placeholder, not a (zero) visit.
      // Stale throws (e.g. the previous leg's checkout dart still shown) contradict a 0 score: placeholder as well.
      else take = !(v.score === 0 && (!p.hasActiveThrows || p.activeThrows.some(t => t > 0)));
      if (!take) continue;
      if (v.isCurrent) liveCounted[i] = true;
      out.push(v.score);
      rest -= v.score;
    }
    return out;
  });
  return { legs, current, curLeg, liveCounted };
}

// Leg-transition quirk (duels and trials): the new leg's placeholder (score 0) briefly lands as an extra
// trailing visit in the block of the leg just finished, for the side that starts the next leg. The throwing
// order makes this detectable: in rotation order from the leg's starter, a side thrown before or at the winner
// has as many visits as the winner, a side after the winner one fewer (duel: the loser has as many visits as the
// winner if it started the leg, else one fewer; the starter rotates every leg).
// A trailing 0 that exceeds that count is the placeholder and is removed.
// The starter comes from the page's leg-starter marker (starterOf(leg) → 0-based side or null). Counts alone
// cannot tell "loser started" from "winner started and the loser's last 0 is the placeholder" (real recording:
// 8:8 visits); without a marker the first leg's counts decide (fewest removals) and the starter rotates.
function dropStaleZeros(legs, startScore, starterOf) {
  let starter = -1;
  legs.forEach((perSide, l) => {
    const n = perSide.length;
    if (n < 2) return;
    const w = perSide.findIndex(sc => sc.reduce((t, x) => t + x, 0) === startScore);
    if (w < 0) return;
    const cw = perSide[w].length;
    const allowedFor = (s, i) => ((i - s + n) % n <= (w - s + n) % n ? cw : cw - 1);
    const excess = (s, i) => perSide[i].length - allowedFor(s, i);
    const known = starterOf(l);
    if (known !== null) starter = known;
    else if (starter < 0) {
      // First leg without a marker: the starter whose order needs the fewest removals (and no side too short/long).
      let best = -1;
      let bestCost = Infinity;
      for (let s = 0; s < n; s++) {
        let cost = 0;
        let fits = true;
        for (let i = 0; i < n; i++) {
          if (i === w) continue;
          const e = excess(s, i);
          const sc = perSide[i];
          if (e === 0) continue;
          if (e === 1 && sc[sc.length - 1] === 0) cost++; else fits = false;
        }
        if (fits && cost < bestCost) { best = s; bestCost = cost; }
      }
      starter = best;
    }
    if (starter >= 0) {
      for (let i = 0; i < n; i++) {
        const sc = perSide[i];
        if (i !== w && excess(starter, i) === 1 && sc[sc.length - 1] === 0) perSide[i] = sc.slice(0, -1);
      }
      starter = (starter + 1) % n;
    }
  });
}

// Sector label of a dart if it matches the dart's score, else null.
function sectorFor(label, score) {
  const m = /^([SDT])(\d{1,2})$/.exec(label);
  if (m) {
    const n = parseInt(m[2], 10);
    const mult = { S: 1, D: 2, T: 3 }[m[1]];
    return n >= 1 && n <= 20 && n * mult === score ? label : null;
  }
  if (label === '25') return score === 25 ? label : null;
  if (label === 'Bull') return score === 50 ? label : null;
  // Miss: the page labels it "Keine" (German UI), "None" in English.
  if (label === 'Keine' || label === 'None') return score === 0 ? 'None' : null;
  // Unknown wording (the recordings so far contain no bullseye): these scores belong to exactly one sector.
  if (score === 50) return 'Bull';
  if (score === 25) return '25';
  if (score === 0) return 'None';
  return null;
}

const dartKey = (leg, side, visit) => `${leg}:${side}:${visit}`;

// The panel that is not up still shows the darts of its latest visit. A correction in the modal changes them
// in place (the history score changes with them), so they are taken again, but only if they add up to that
// visit. A bust (visit 0, not counted until the panel's next turn) is picked up by its marker.
function observeWaiting(trk, data, c, i) {
  const p = data.players[i];
  const n = c.current[i].length;
  if (c.liveCounted[i]) {
    const sum = p.activeThrows.reduce((t, x) => t + x, 0);
    if (p.activeThrows.length > 0 && sum === c.current[i][n - 1]) {
      trk.observe(dartKey(c.curLeg, i, n - 1), p.activeThrows, p.activeSectors);
    }
  } else if (p.busted) {
    const key = dartKey(c.curLeg, i, n);
    if (p.activeThrows.length > 0) trk.observe(key, p.activeThrows, p.activeSectors);
    trk.observeBust(key);
  }
}

// Remember live darts of the running visit (active side or the WinnerTile winner's checkout), the
// darts of the waiting sides' latest visits and the starter of the running leg.
function observeDarts(trk, data, c) {
  // The marker belongs to the leg the history shows as running (it flips together with the history).
  // (poll() noted it in the current tracker already; a new match brings a fresh tracker that learns it here.)
  if (data.legStarterIdx >= 0) trk.observeLegStarter(c.curLeg, data.legStarterIdx);
  if (data.winnerTileVisible && data.winnerTilePanelIdx >= 0) {
    const w = data.winnerTilePanelIdx;
    const k = c.current[w].length - 1;
    if (k >= 0) {
      trk.observe(dartKey(c.curLeg, w, k), data.players[w].activeThrows, data.players[w].activeSectors);
      if (data.players[w].activeThrows.length > 0) trk.observeThrower(dartKey(c.curLeg, w, k), data.players[w].activeName);
    }
    return;
  }
  const a = data.activePlayerIndex;
  if (a < 0) return;
  data.players.forEach((_, i) => { if (i !== a) observeWaiting(trk, data, c, i); });
  // If the running visit already counts as the checkout, the throws belong to it, otherwise to the next.
  const k = c.current[a].length - (c.liveCounted[a] ? 1 : 0);
  trk.observe(dartKey(c.curLeg, a, k), data.players[a].activeThrows, data.players[a].activeSectors);
  if (data.players[a].busted) trk.observeBust(dartKey(c.curLeg, a, k));
  // Only with a dart on screen: the marker has settled on the new thrower by then.
  if (data.players[a].activeThrows.length > 0) trk.observeThrower(dartKey(c.curLeg, a, k), data.players[a].activeName);
}

// Real recording (2026-12-09): a bust appears in the history as score 0 with the remainder unchanged, the
// page shows "Überwurf" and only the darts up to the busting one. buildMatch recognises the bust from the
// marker and from the darts; a visit whose darts are unknown keeps the whole match at detail_level visits.
function observationLegs(c, trk) {
  const all = c.current.some(s => s.length > 0) ? [...c.legs, c.current] : c.legs;
  return all.map((perSide, l) => {
    const s = trk.getLegStarter(l, perSide.length);
    return {
      starter: s === null ? null : s + 1,
      perSide: perSide.map((scores, i) => ({
        scores,
        darts: scores.map((_, k) => trk.get(dartKey(l, i, k))),
        sectors: scores.map((_, k) => trk.getSectors(dartKey(l, i, k))),
        throwers: scores.map((_, k) => trk.getThrower(dartKey(l, i, k))),
        busts: scores.map((_, k) => trk.isBust(dartKey(l, i, k))),
      })),
    };
  });
}

function send(kind, match) {
  try {
    const p = chrome.runtime.sendMessage({ type: 'ODMP_EVENT', kind, match });
    if (p && typeof p.catch === 'function') p.catch(() => {});
  } catch (e) {
    // Extension reloaded: context invalid, nothing to do.
  }
}

function persistTracker() {
  const hash = JSON.stringify(tracker.snapshot());
  if (hash === trackerHash) return;
  trackerHash = hash;
  chrome.storage.local.set({ [KEY_TRACKER]: JSON.parse(hash) });
}

function setWarning(text) {
  if (text === lastWarning) return;
  if (text !== null) console.warn('[ODMP] Match not built:', text);
  lastWarning = text;
  chrome.storage.local.set({ [KEY_WARNING]: text });
}

const countVisits = (c) => [...c.legs, c.current].reduce((n, perSide) => n + perSide.reduce((m, s) => m + s.length, 0), 0);

// May an empty history count as a rematch? resolveSession would treat it as a restart right away
// after ≥ 2 visits; but a half-rendered DOM (reload, leg transition) looks exactly the same.
// ASSUMPTION: an unfinished DOM is finished after at most RESTART_CONFIRM_POLLS polls (3 s);
// a rematch starts at 0:0 and shows no throws in the first 3 s. Throws or legs > 0
// reset the count. Right after loading the count starts at 0 (never an immediate rematch).
// Open (review P5, deferred): if the page renders for longer than 3 s without history, that counts as a rematch.
function restartConfirmed(data, c) {
  const candidate = session && session.visitCount >= 2 && countVisits(c) === 0;
  if (!candidate) { emptyPolls = 0; return true; }
  const veto = data.players.some(p => p.wonLegs > 0 || p.activeThrows.length > 0);
  emptyPolls = veto ? 0 : emptyPolls + 1;
  return emptyPolls >= RESTART_CONFIRM_POLLS;
}

const FINISHED = ['won', 'drawn'];

// A rematch whose first visit is already there before the empty history was confirmed: the stored
// match is finished and the observed state no longer fits it (a correction only changes the
// last visit in the last leg, see isCorrectionOf). Then start a new match immediately instead of
// overwriting the finished match. Empty histories continue via restartConfirmed().
// Immediate only if the state looks like the start of a new match: no completed leg
// in the history and legs 0 in every panel. Any other unfitting state (partially rendered
// history after a reload, residual quirks at match end) keeps the match_id; the next
// complete render restores the finished match.
// ASSUMPTION: if the legs label briefly shows 0 (unreadable) after a finished match and at the same time only
// the running leg of a panel is rendered, this is wrongly detected as a rematch (residual risk).
function forcedRestart(data, c) {
  const m = session && session.lastMatch;
  if (!m || !m.result || !FINISHED.includes(m.result.outcome) || countVisits(c) === 0) return false;
  if (c.legs.length > 0 || data.players.some(p => p.wonLegs > 0)) return false;
  return !isCorrectionOf(m, [...c.legs, c.current]);
}

function build(data, c, restart) {
  const visitCount = countVisits(c);
  const sides = data.players.map(p => ({ names: p.names }));
  const playersKey = sides.map(s => s.names.map(normalizeName).join('&')).join('|');
  const now = localIso();
  const res = resolveSession(session, {
    playersKey, visitCount, now, startedAt: firstDartAt, restart, newId: () => crypto.randomUUID(),
  });
  const isNew = !session || res.session.matchId !== session.matchId;
  const trk = isNew ? createDartTracker() : tracker;
  observeDarts(trk, data, c);

  const built = buildMatch({
    matchId: res.session.matchId,
    playedAt: res.session.playedAt,
    now,
    startScore: data.mode.startScore,
    format: data.mode.format,
    legsToWin: data.mode.legsToWin,
    out: data.mode.out,
    sides,
    legs: observationLegs(c, trk),
    nextSide: data.activePlayerIndex >= 0 ? data.activePlayerIndex + 1 : null,
  });
  if (built.error) {
    // Send nothing, the session stays untouched (no abandoned because of a briefly empty name).
    if (!isNew) persistTracker();
    setWarning(built.error);
    return;
  }

  const match = built.match;
  const prev = res.session.lastMatch;
  // Do not re-date the same match end on every rebuild (otherwise a corrected flood, reload duplicate).
  if (prev && prev.ended_at && match.ended_at) match.ended_at = prev.ended_at;

  if (res.abandoned) send('completed', res.abandoned);
  if (isNew) tracker = trk;
  if (JSON.stringify(match) !== JSON.stringify(prev)) {
    send(eventKind(prev ? prev.result.outcome : null, match), match);
  }
  session = { ...res.session, lastMatch: match };
  firstDartAt = null;
  lastPayload = match;
  chrome.storage.local.set({ [KEY_SESSION]: session });
  persistTracker();
  setWarning(null);
}

function poll() {
  if (!ready) return;
  const data = extractGameData();
  if (!data) { emptyPolls = 0; return; }
  // The starter marker is noted first: committedVisits() needs it to tell a leg's placeholder 0 from a real visit.
  if (data.legStarterIdx >= 0) tracker.observeLegStarter(runningLeg(data.players), data.legStarterIdx);
  const c = committedVisits(data);
  // played_at is "before the first dart": note the time of the first dart while no visit is in the history yet.
  if (firstDartAt === null && countVisits(c) === 0 && data.players.some(p => p.activeThrows.length > 0)) firstDartAt = localIso();
  const restart = forcedRestart(data, c);
  if (restart) emptyPolls = 0;
  else if (!restartConfirmed(data, c)) { lastSig = ''; return; }
  // Building happens only on a player change, WinnerTile, changed completed visits, names or mode.
  const sig = JSON.stringify([
    data.players.map(p => p.names), data.activePlayerIndex, data.winnerTileVisible,
    data.winnerTilePanelIdx, data.mode, c.legs, c.current, data.legStarterIdx,
  ]);
  if (sig === lastSig) {
    observeDarts(tracker, data, c);
    persistTracker();
    return;
  }
  lastSig = sig;
  build(data, c, restart);
}

// ============================================================================
// Snapshot recorder (debug): records the HTML of the
// dart page on every UI change, together with the values computed by the extension. Switched
// on/off in the popup; export as a JSON file is also in the popup.
// Storage: chrome.storage.local, one key per snapshot ("snap_<time>_<nr>").
// ============================================================================
const SNAP_PREFIX = 'snap_';
const SNAP_MAX = 1500;          // oldest snapshots are discarded
const SNAP_MIN_INTERVAL = 1000; // ms minimum interval between two snapshots
const SNAP_DEBOUNCE = 300;      // ms of quiet after a DOM change
const SNAP_MAX_WAIT = 1000;     // ms: at the latest then it is saved even during continuous mutations (animations)

let lastPayload = null;         // last built ODMP match
let recording = false;
let snapObserver = null;
let snapTimer = null;
let lastSnapAt = 0;
let lastSnapHash = '';
let snapSeq = 0;
let snapKeys = [];

function hashString(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return h + ':' + str.length;
}

// Clone the body and strip ballast (scripts, styles, SVG contents) so a
// snapshot stays small. Classes/attributes are kept for selector analysis.
function captureBodyHtml() {
  const clone = document.body.cloneNode(true);
  clone.querySelectorAll('script, style, noscript, link').forEach(n => n.remove());
  clone.querySelectorAll('svg').forEach(n => { n.innerHTML = ''; });
  clone.querySelectorAll('img[src^="data:"]').forEach(n => n.setAttribute('src', 'data:'));
  return clone.outerHTML;
}

function describeEvent() {
  const winnerTile = !!byPrefix(document, 'styles_winnerTile__');
  const list = byPrefix(document, 'styles_playerTabDetailsContainer__');
  let active = -1;
  if (list) {
    const panels = Array.from(list.querySelectorAll(':scope > li'));
    active = panels.findIndex(p => hasClassPrefix(p, 'styles_isActive__'));
  }
  return { winnerTile, activePlayerIndex: active, hasPlayerList: !!list };
}

function takeSnapshot() {
  if (!recording || !document.body) return;
  const now = Date.now();
  if (now - lastSnapAt < SNAP_MIN_INTERVAL) {
    // too early → try again later so the last change is not lost
    scheduleSnapshot(SNAP_MIN_INTERVAL - (now - lastSnapAt) + 50);
    return;
  }

  let html;
  try { html = captureBodyHtml(); } catch (e) { return; }
  const hash = hashString(html);
  if (hash === lastSnapHash) return;
  lastSnapHash = hash;
  lastSnapAt = now;

  let extracted = null;
  try {
    const d = extractGameData();
    if (d) {
      // players[] (2 or 3 entries); player1/player2/player3 additionally as aliases.
      extracted = { ...d, player1: d.players[0], player2: d.players[1] };
      if (d.players[2]) extracted.player3 = d.players[2];
    }
  } catch (e) {
    extracted = { error: String(e) };
  }

  const snap = {
    t: now,
    iso: new Date(now).toISOString(),
    url: location.origin + location.pathname,
    event: describeEvent(),
    extracted,          // raw result of extractGameData()
    lastPayload,        // last built ODMP match
    html,
  };

  const key = `${SNAP_PREFIX}${now}_${String(snapSeq++).padStart(5, '0')}`;
  snapKeys.push(key);
  const toRemove = snapKeys.length > SNAP_MAX ? snapKeys.splice(0, snapKeys.length - SNAP_MAX) : [];
  chrome.storage.local.set({ [key]: snap }, () => {
    if (chrome.runtime.lastError) console.warn('[ODMP] Snapshot not saved:', chrome.runtime.lastError.message);
  });
  if (toRemove.length) chrome.storage.local.remove(toRemove);
}

// Debounce with max wait: animations (e.g. leg win) mutate the DOM continuously,
// a plain debounce would then never fire and miss exactly this phase.
let pendingSince = 0;
function scheduleSnapshot(delay) {
  const now = Date.now();
  if (!pendingSince) pendingSince = now;
  const wait = delay === undefined
    ? Math.max(0, Math.min(SNAP_DEBOUNCE, pendingSince + SNAP_MAX_WAIT - now))
    : delay;
  clearTimeout(snapTimer);
  snapTimer = setTimeout(() => { pendingSince = 0; takeSnapshot(); }, wait);
}

function startRecording() {
  if (recording) return;
  recording = true;
  chrome.storage.local.get(null, (all) => {
    snapKeys = Object.keys(all || {}).filter(k => k.startsWith(SNAP_PREFIX)).sort();
    snapSeq = snapKeys.length;
    lastSnapHash = '';
    snapObserver = new MutationObserver(() => scheduleSnapshot());
    snapObserver.observe(document.body, {
      subtree: true, childList: true, attributes: true, characterData: true,
    });
    scheduleSnapshot(0);
  });
}

function stopRecording() {
  recording = false;
  clearTimeout(snapTimer);
  if (snapObserver) { snapObserver.disconnect(); snapObserver = null; }
}

chrome.storage.local.get(['recordSnapshots'], (cfg) => {
  if (cfg && cfg.recordSnapshots) startRecording();
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.recordSnapshots) return;
  if (changes.recordSnapshots.newValue) startRecording(); else stopRecording();
});

// Restore session and tracker, only then build (no new match_id after a reload).
chrome.storage.local.get([KEY_SESSION, KEY_TRACKER, KEY_WARNING], (stored) => {
  const st = stored || {};
  if (st[KEY_SESSION] && typeof st[KEY_SESSION].matchId === 'string') session = st[KEY_SESSION];
  tracker.restore(st[KEY_TRACKER]);
  trackerHash = JSON.stringify(tracker.snapshot());
  lastWarning = st[KEY_WARNING] === undefined ? null : st[KEY_WARNING];
  ready = true;
  poll();
});

setInterval(poll, POLL_INTERVAL);
})();
