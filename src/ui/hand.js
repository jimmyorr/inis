/**
 * Bottom Hand Drawer (`src/ui/hand.js`).
 *
 * Touch-friendly, no hover-only info:
 * - Sorted by Action (green), Homestead (yellow), Rune Song (red).
 * - Clear Summer vs. Knot visual badges.
 * - Tapping a card raises it and displays full readable text + explicit "Play" button
 *   (prevents accidental mis-taps on mobile screens).
 */

import { CARD_TIMING, CARD_TYPE, getCardDef } from '../data/cards.js';

const TYPE_SORT = {
  [CARD_TYPE.ACTION]: 0,
  [CARD_TYPE.HOMESTEAD]: 1,
  [CARD_TYPE.RUNE_SONG]: 2,
};

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function timingBadge(timing, compact = false) {
  if (timing === CARD_TIMING.SUMMER) {
    return compact
      ? '<span class="timing-pill" aria-label="Summer">☀</span>'
      : `<span class="timing-pill" data-tip-timing="${esc(timing)}">☀ Summer</span>`;
  }
  if (timing === CARD_TIMING.KNOT) {
    return compact
      ? '<span class="timing-pill knot" aria-label="Knot">⌘</span>'
      : `<span class="timing-pill knot" data-tip-timing="${esc(timing)}">⌘ Knot</span>`;
  }
  return compact
    ? '<span class="timing-pill" aria-label="Summer or Knot">☀⌘</span>'
    : `<span class="timing-pill" data-tip-timing="${esc(timing)}">☀/⌘ Both</span>`;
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
          <strong>Spectating room ${esc(uiState.onlineRoom?.code || '')}</strong>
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

  const isMySummerTurn = view.legal?.isMyTurn && view.legal?.pendingKind === 'SUMMER_TURN';
  const playableSet = new Set(view.legal?.playableSummerCards || []);
  const canPlayHeath = Boolean(view.legal?.canPlayHeath);
  const selectedId = uiState.selectedCardId && me.hand.includes(uiState.selectedCardId)
    ? uiState.selectedCardId
    : null;

  // Raised Card Inspector bar when a card is tapped
  let inspectorHtml = '';
  if (selectedId) {
    const def = getCardDef(selectedId);
    const canPlaySummer = isMySummerTurn && playableSet.has(selectedId);
    const isHeathFree = isMySummerTurn && selectedId === 'homestead.pine_heath' && canPlayHeath;
    let playDisabledReason = '';
    if (isMySummerTurn && !canPlaySummer && !isHeathFree) {
      if (def.timing === CARD_TIMING.KNOT) {
        playDisabledReason = 'Knot card — triggers automatically when its condition occurs.';
      } else if (selectedId === 'action.sage') {
        playDisabledReason = 'Salvage cannot be played as your last Village card.';
      } else if (selectedId === 'song.maiden_of_pohjola') {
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
            canPlaySummer
              ? `<button type="button" class="btn btn-primary" data-play-card="${esc(selectedId)}">Play ${esc(def.name)}</button>`
              : ''
          }
          ${
            isHeathFree
              ? `<button type="button" class="btn btn-teal" data-play-card="homestead.pine_heath">Use Pine Heath (free)</button>`
              : ''
          }
          <button type="button" class="btn btn-ghost" data-close-inspector>Close</button>
        </div>
      </div>`;
  }

  // Pass / Claim Seeker live only in the turn prompt above the hand (no duplicate buttons here)
  const quickBtns = '';

  // Nobody has cards during setup, so leave that space to the map
  const isSetup = view.phase === 'SETUP_HEARTH' || view.phase === 'SETUP_SETTLERS';
  const cardsHtml =
    sortedHand.length === 0
      ? `<div class="hand-empty">No cards in hand yet.</div>`
      : sortedHand
          .map((cid) => {
            const def = getCardDef(cid);
            const isPlayable = isMySummerTurn && (playableSet.has(cid) || (cid === 'homestead.pine_heath' && canPlayHeath));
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
        <strong>Your hand (${sortedHand.length})</strong>
        <span data-help="reserve" style="cursor:help">Reserve: ${me.settlerReserve} settlers</span>
        <span data-help="verses" style="cursor:help">Verses: ${me.verses}</span>
      </div>
      <div class="hand-quick-actions">${quickBtns}</div>
    </div>
    ${isSetup && sortedHand.length === 0 ? '' : `<div class="hand-strip" data-testid="hand-strip">${cardsHtml}</div>`}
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
