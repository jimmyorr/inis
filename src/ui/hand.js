/**
 * Bottom Hand Drawer (`src/ui/hand.js`).
 *
 * Touch-friendly, no hover-only info:
 * - Sorted by Action (green), Advantage (yellow), Epic Tale (red).
 * - Clear Season vs. Triskel visual badges.
 * - Tapping a card raises it and displays full readable text + explicit "Play" button
 *   (prevents accidental mis-taps on mobile screens).
 */

import { CARD_TIMING, CARD_TYPE, getCardDef } from '../data/cards.js';

const TYPE_SORT = {
  [CARD_TYPE.ACTION]: 0,
  [CARD_TYPE.ADVANTAGE]: 1,
  [CARD_TYPE.EPIC_TALE]: 2,
};

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function timingBadge(timing, compact = false) {
  if (timing === CARD_TIMING.SEASON) {
    return compact
      ? '<span class="timing-pill" title="Summer card" aria-label="Summer">☀</span>'
      : '<span class="timing-pill">☀ Summer</span>';
  }
  if (timing === CARD_TIMING.TRISKEL) {
    return compact
      ? '<span class="timing-pill triskel" title="Knot reaction card" aria-label="Knot">⌘</span>'
      : '<span class="timing-pill triskel">⌘ Knot</span>';
  }
  return compact
    ? '<span class="timing-pill" title="Summer or Knot card" aria-label="Summer or Knot">☀⌘</span>'
    : '<span class="timing-pill">☀/⌘ Both</span>';
}

export function renderHandDock(dockEl, view, uiState, callbacks) {
  if (!view) {
    dockEl.innerHTML = '';
    return;
  }

  const me = view.players.find((p) => p.id === view.viewerId);
  if (!me) {
    dockEl.innerHTML = `
      <div class="hand-header">
        <div class="hand-meta">
          <strong>Spectating Room ${esc(uiState.onlineRoom?.code || '')}</strong>
          <span>Player hands are hidden.</span>
        </div>
      </div>`;
    return;
  }

  const sortedHand = [...(me.hand || [])].sort((a, b) => {
    const da = getCardDef(a);
    const db = getCardDef(b);
    return (
      (TYPE_SORT[da?.type] ?? 9) - (TYPE_SORT[db?.type] ?? 9) ||
      (da?.name || a).localeCompare(db?.name || b)
    );
  });

  const isMySeasonTurn = view.legal?.isMyTurn && view.legal?.pendingKind === 'SEASON_TURN';
  const playableSet = new Set(view.legal?.playableSeasonCards || []);
  const canPlayMoor = Boolean(view.legal?.canPlayMoor);
  const selectedId = uiState.selectedCardId && me.hand.includes(uiState.selectedCardId)
    ? uiState.selectedCardId
    : null;

  // Raised Card Inspector bar when a card is tapped
  let inspectorHtml = '';
  if (selectedId) {
    const def = getCardDef(selectedId);
    const canPlaySeason = isMySeasonTurn && playableSet.has(selectedId);
    const isMoorFree = isMySeasonTurn && selectedId === 'advantage.pine_heath' && canPlayMoor;
    let playDisabledReason = '';
    if (isMySeasonTurn && !canPlaySeason && !isMoorFree) {
      if (def.timing === CARD_TIMING.TRISKEL) {
        playDisabledReason = 'Knot card — triggers automatically when its condition occurs.';
      } else if (selectedId === 'action.sage') {
        playDisabledReason = 'Sage cannot be played as your last Village card.';
      } else if (selectedId === 'epic.maiden_of_pohjola') {
        playDisabledReason = 'Requires at least 1 settler on the board.';
      }
    }

    inspectorHtml = `
      <div class="card-inspector" data-testid="card-inspector">
        <div class="card-inspector-top">
          <span class="card-inspector-title">${esc(def.name)} <span style="font-size:11px;font-family:var(--font-sans);color:var(--parchment-dim)">(${esc(def.type)})</span></span>
          ${timingBadge(def.timing)}
        </div>
        <p class="card-inspector-text">${esc(def.text)}</p>
        ${playDisabledReason ? `<p class="card-inspector-text" style="color:var(--gold);font-size:12px">${esc(playDisabledReason)}</p>` : ''}
        <div class="card-inspector-actions">
          ${
            canPlaySeason
              ? `<button type="button" class="btn btn-primary" data-play-card="${esc(selectedId)}">Play ${esc(def.name)}</button>`
              : ''
          }
          ${
            isMoorFree
              ? `<button type="button" class="btn btn-teal" data-play-card="advantage.pine_heath">Use Pine Heath (Free)</button>`
              : ''
          }
          <button type="button" class="btn btn-ghost" data-close-inspector>Close</button>
        </div>
      </div>`;
  }

  // Pass / Claim Pretender live only in the turn prompt above the hand (no duplicate buttons here)
  const quickBtns = '';

  const cardsHtml =
    sortedHand.length === 0
      ? `<div class="hand-empty">No cards in hand yet.</div>`
      : sortedHand
          .map((cid) => {
            const def = getCardDef(cid);
            const isPlayable = isMySeasonTurn && (playableSet.has(cid) || (cid === 'advantage.pine_heath' && canPlayMoor));
            const isSel = selectedId === cid;
            const cls = [
              'card-chip',
              `type-${def.type}`,
              isPlayable ? 'is-playable' : '',
              isSel ? 'is-selected' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return `<button type="button" class="${cls}" data-card-id="${esc(cid)}">
              <div class="card-chip-top">
                <span class="card-chip-name">${esc(def.name)}</span>
                ${timingBadge(def.timing, true)}
              </div>
              <div class="card-chip-snippet">${esc(def.text)}</div>
            </button>`;
          })
          .join('');

  dockEl.innerHTML = `
    ${inspectorHtml}
    <div class="hand-header">
      <div class="hand-meta">
        <strong>Your Hand (${sortedHand.length})</strong>
        <span data-help="reserve" style="cursor:help">Reserve: ${me.clanReserve} settlers</span>
        <span data-help="deeds" style="cursor:help">Verses: ${me.deeds}</span>
      </div>
      <div class="hand-quick-actions">${quickBtns}</div>
    </div>
    <div class="hand-strip" data-testid="hand-strip">${cardsHtml}</div>
  `;

  dockEl.querySelectorAll('[data-card-id]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cid = btn.getAttribute('data-card-id');
      callbacks.onSelectCard(selectedId === cid ? null : cid);
    });
  });

  dockEl.querySelector('[data-close-inspector]')?.addEventListener('click', () => {
    callbacks.onSelectCard(null);
  });

  dockEl.querySelector('[data-play-card]')?.addEventListener('click', (e) => {
    const cid = e.currentTarget.getAttribute('data-play-card');
    callbacks.onStartPlayCard(cid);
  });

}
