'use strict';
// Synthetic page-like DOM for the content.js tests.
// No real recording is available: the generator only imitates the selectors
// of the page (CSS-module prefixes "styles_<component>__").
// Whether the page renders exactly like this is open and only verifiable with a real recording.
//
// state = {
//   mode: '101 ∙ Best Of 3 legs ∙ D-Out',
//   layout: 'vertical' | 'horizontal',
//   active: 0-based panel index or -1,
//   winner: panel index with WinnerTile or -1,
//   panels: [{
//     names: ['Anna'] (singles) | ['Anna', 'Ben'] (doubles, playerContainer wrapper),
//     thrower: doubles only, index of the teammate who is up; the others' nicknames get styles_secondary__ (as on the page),
//     wonLegs: 0,
//     throws: [20, 20] | null   (null = no throwActive element),
//     sectors: ['S20', 'Keine']  optional sector labels for throws (default: dart number),
//     legStarter: true   this panel carries the leg-starter marker,
//     busted: true       the panel shows the bust status ("Überwurf"),
//     legs: [[60, 41], [26, cur(0)]]   chronological; number = visit, cur(n) = isCurrent visit
//   }]
// }

const cur = (score) => ({ score, current: true });

let seq = 0;
const h = () => (++seq).toString(36) + 'x';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');

function visitHtml(v, horizontal, number) {
  const isObj = typeof v === 'object' && v !== null;
  const score = isObj ? v.score : v;
  const cls = `styles_${horizontal ? 'scoreHorizontal' : 'scoreVertical'}__${h()}` +
    (isObj && v.current ? ` styles_isCurrent__${h()}` : '');
  return `<div class="${cls}">${score}<div class="styles_visitNumber__${h()}">${number}</div></div>`;
}

function historyHtml(legs, horizontal) {
  const legCls = horizontal ? 'horizontalLeg' : 'verticalLeg';
  // DOM order: newest leg first, within a leg newest visit first.
  const blocks = legs.slice().reverse().map((visits) => {
    const inner = visits.map((v, i) => visitHtml(v, horizontal, i + 1)).reverse().join('');
    return `<div class="styles_${legCls}__${h()}">${inner}</div>`;
  }).join('');
  const container = horizontal ? 'historyContainerHorizontal' : 'historyContainerVertical';
  return `<div class="styles_${container}__${h()}">${blocks}</div>`;
}

function panelHtml(p, i, state) {
  const horizontal = state.layout === 'horizontal';
  const names = p.names.length > 1
    ? p.names.map((n, k) => `<div class="styles_playerContainer__${h()}"><span class="styles_nickname__${h()}${p.thrower !== undefined && p.thrower !== k ? ` styles_secondary__${h()}` : ''}">${esc(n)}</span></div>`).join('')
    : `<span class="styles_nickname__${h()}">${esc(p.names[0])}</span>`;
  const counter = state.winner === i
    ? `<div class="styles_winnerTile__${h()}">Winner</div>`
    : `<div class="styles_counter__${h()}">${p.counter === undefined ? '' : p.counter}</div>`;
  const legsStat = `<div><span class="styles_label__${h()}">Legs</span><span class="styles_value__${h()}">${p.wonLegs || 0}</span></div>`;
  const throws = p.throws
    ? `<dl class="styles_throwActive__${h()}">${p.throws.map((t, k) => `<div><dd><span>${t}</span></dd><dt>${p.sectors ? `<span>${p.sectors[k]}</span>` : k + 1}</dt></div>`).join('')}</dl>`
    : '';
  // Real recording (2026-12-09): the starter of the running leg carries this marker next to the nickname;
  // a bust shows "Überwurf" in the status area of the panel (history keeps the visit as 0).
  const starter = p.legStarter
    ? `<div class="styles_legStarter__${h()}"><div class="styles_legStarter__${h()}" data-label="leg-starter" aria-label="leg-starter"></div></div>`
    : '';
  const busted = p.busted
    ? `<div class="styles_statusInfoContainer__${h()}"><div class="styles_statusInfoBusted__${h()} styles_isBusted__${h()}"><span>Überwurf</span></div></div>`
    : '';
  const cls = `styles_playerTab__${h()}` + (state.active === i ? ` styles_isActive__${h()}` : '');
  return `<li class="${cls}">${names}${starter}${counter}${busted}${legsStat}${throws}${historyHtml(p.legs || [], horizontal)}</li>`;
}

function renderDartPage(state) {
  const mode = state.mode || '501 ∙ Best Of 5 legs ∙ D-Out';
  const panels = state.panels.map((p, i) => panelHtml(p, i, state)).join('');
  return `<header><div class="styles_topbarRole__${h()}">${esc(mode)}</div></header>` +
    `<main><ul class="styles_playerTabDetailsContainer__${h()}">${panels}</ul></main>`;
}

module.exports = { renderDartPage, cur };
