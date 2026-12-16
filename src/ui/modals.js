/**
 * Modals & Bottom Sheets (`src/ui/modals.js`):
 * - Title / New Game screen (2–4p, Resume Saved Game)
 * - Action Card Draft modal (interactive Hold K / Pass R with full card text & Peek Map)
 * - Pending Choice modal (Mountains Toll, Epic Tale Keep, Action Swap, Maeve Return)
 * - Territory Inspector sheet
 * - Player Victory Breakdown sheet
 * - Table & Discards viewer (Epic Tale discard pile, table Advantages, supplies)
 * - Rules & Victory Reference modal
 * - Game Over / High King Victory celebration modal
 */

import { CARD_TIMING, getCardDef } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';
import { COLOR_META } from '../engine/gameState.js';

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function timingLabel(timing) {
  if (timing === CARD_TIMING.SEASON) return '☀ Season';
  if (timing === CARD_TIMING.TRISKEL) return '☸ Triskel';
  return '☀/☸ Both';
}

export function renderModalHost(modalEl, view, uiState, callbacks) {
  // Priority 1: Explicit user-opened modal (Title/Menu, Rules, Table, Territory/Player Inspector)
  if (uiState.modal) {
    switch (uiState.modal.type) {
      case 'MENU':
        renderMenuModal(modalEl, uiState, callbacks);
        return;
      case 'RULES':
        renderRulesModal(modalEl, callbacks);
        return;
      case 'TABLE':
        renderTableModal(modalEl, view, callbacks);
        return;
      case 'TERRITORY':
        renderTerritoryModal(modalEl, view, uiState.modal.territoryId, callbacks);
        return;
      case 'PLAYER':
        renderPlayerModal(modalEl, view, uiState.modal.playerId, callbacks);
        return;
    }
  }

  if (!view) {
    renderMenuModal(modalEl, uiState, callbacks);
    return;
  }

  // Priority 2: Game Over
  if (view.phase === 'GAME_OVER' && !uiState.dismissedVictory) {
    renderGameOverModal(modalEl, view, callbacks);
    return;
  }

  // Priority 3: Human's Action Card Draft (unless peeking at map)
  if (
    view.pending?.kind === 'DRAFT' &&
    view.pending.playerId === view.viewerId &&
    !uiState.peekMapDuringDraft
  ) {
    renderDraftModal(modalEl, view, uiState, callbacks);
    return;
  }

  // Priority 4: Human's Pending Choice (except ZERO_CLANS_RECOVERY which uses the map!)
  if (
    view.pending?.kind === 'CHOICE' &&
    view.pending.playerId === view.viewerId &&
    view.pendingChoice &&
    view.pendingChoice.kind !== 'ZERO_CLANS_RECOVERY'
  ) {
    renderChoiceModal(modalEl, view, callbacks);
    return;
  }

  modalEl.innerHTML = '';
}

function renderMenuModal(modalEl, uiState, callbacks) {
  const pc = uiState.menuPlayerCount || 3;
  const hasSave = callbacks.hasSavedGame();
  const hasActive = Boolean(uiState.hasActiveGame);

  modalEl.innerHTML = `
    <div class="modal-backdrop" data-testid="menu-modal">
      <div class="modal-panel">
        <div class="modal-body">
          <div class="title-hero">
            <svg class="title-emblem" viewBox="0 0 64 64" fill="none" aria-hidden="true">
              <circle cx="32" cy="32" r="29" stroke="#d9ac52" stroke-width="2" stroke-dasharray="4 3"/>
              <path d="M32 32 C32 20, 44 16, 46 25 C48 33, 38 35, 32 32 Z" stroke="#f2ca74" stroke-width="2.2" fill="rgba(217,172,82,0.16)"/>
              <path d="M32 32 C42 38, 40 50, 31 48 C23 46, 26 36, 32 32 Z" stroke="#f2ca74" stroke-width="2.2" fill="rgba(217,172,82,0.16)"/>
              <path d="M32 32 C22 38, 14 29, 20 22 C26 15, 32 24, 32 32 Z" stroke="#f2ca74" stroke-width="2.2" fill="rgba(217,172,82,0.16)"/>
              <circle cx="32" cy="32" r="3.2" fill="#f2ca74"/>
            </svg>
            <h1 class="title-heading">INIS</h1>
            <p class="title-sub">Base Game · 2–4 Players · Solo vs. AI Chieftains</p>
          </div>

          <div class="form-field">
            <label>Player Count</label>
            <div class="segmented">
              ${[2, 3, 4]
                .map(
                  (n) =>
                    `<button type="button" class="${pc === n ? 'is-selected' : ''}" data-pc="${n}">${n} Players</button>`
                )
                .join('')}
            </div>
          </div>

          <div class="form-field">
            <label for="input-player-name">Your Chieftain Name</label>
            <input id="input-player-name" type="text" maxlength="16" value="${esc(uiState.menuHumanName || 'You')}" />
          </div>

          <div class="form-field">
            <label for="input-seed">Seed (optional, for deterministic replay)</label>
            <input id="input-seed" type="text" placeholder="Random seed" value="${esc(uiState.menuSeed || '')}" />
          </div>
        </div>
        <div class="modal-footer">
          ${hasActive ? `<button type="button" class="btn btn-ghost" data-close-modal>Return to Game</button>` : ''}
          ${!hasActive && hasSave ? `<button type="button" class="btn btn-teal" data-resume-save>Resume Saved Game</button>` : ''}
          <button type="button" class="btn btn-primary" data-start-game>Start New Game</button>
        </div>
      </div>
    </div>`;

  modalEl.querySelectorAll('[data-pc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onUpdateMenu({ menuPlayerCount: Number(btn.getAttribute('data-pc')) });
    });
  });

  modalEl.querySelector('[data-close-modal]')?.addEventListener('click', callbacks.onCloseModal);
  modalEl.querySelector('[data-resume-save]')?.addEventListener('click', callbacks.onResumeSave);
  modalEl.querySelector('[data-start-game]')?.addEventListener('click', () => {
    const nameInput = modalEl.querySelector('#input-player-name')?.value?.trim() || 'You';
    const seedStr = modalEl.querySelector('#input-seed')?.value?.trim() || '';
    const parsedSeed = seedStr ? Number(seedStr) || hashString(seedStr) : Math.floor(Date.now() % 1000000);
    callbacks.onStartNewGame({
      playerCount: pc,
      humanName: nameInput,
      seed: parsedSeed,
    });
  });
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function renderDraftModal(modalEl, view, uiState, callbacks) {
  const d = view.draft;
  const pack = d.myPack || [];
  const keepCount = d.keepCount;
  const passCount = pack.length - keepCount;
  const selected = (uiState.draftSelected || []).filter((c) => pack.includes(c));
  const subLabel = d.subDraftCount > 1 ? ` · Set ${d.subDraft + 1} of ${d.subDraftCount}` : '';

  const cardsHtml = pack
    .map((cid) => {
      const def = getCardDef(cid);
      const isSel = selected.includes(cid);
      return `<button type="button" class="card-full type-${def.type} ${isSel ? 'is-selected' : ''}" data-draft-card="${esc(cid)}">
        <div class="card-chip-top">
          <span class="card-chip-name">${esc(def.name)}</span>
          <span class="timing-pill">${timingLabel(def.timing)}</span>
        </div>
        <div class="card-full-text">${esc(def.text)}</div>
      </button>`;
    })
    .join('');

  modalEl.innerHTML = `
    <div class="modal-backdrop" data-testid="draft-modal">
      <div class="modal-panel wide">
        <div class="modal-header">
          <h2 class="modal-title">Action Card Draft${esc(subLabel)}</h2>
          <button type="button" class="btn btn-ghost" style="min-height:38px;padding:4px 10px" data-peek-map>Peek Map</button>
        </div>
        <div class="modal-body">
          <p class="prompt-body">
            Step ${d.step + 1} of ${d.totalSteps}: Select <strong>${keepCount}</strong> card${keepCount > 1 ? 's' : ''} to <strong>Hold</strong>
            (passing ${passCount} ${view.direction === 1 ? 'clockwise ↻' : 'counterclockwise ↺'}).
            <span style="color:var(--gold-bright);font-weight:700">Selected: ${selected.length} / ${keepCount}</span>
          </p>
          <div class="card-grid">${cardsHtml}</div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-primary" data-confirm-draft ${selected.length === keepCount ? '' : 'disabled'}>
            Keep ${keepCount} &amp; Pass ${passCount}
          </button>
        </div>
      </div>
    </div>`;

  modalEl.querySelector('[data-peek-map]')?.addEventListener('click', callbacks.onPeekMap);
  modalEl.querySelectorAll('[data-draft-card]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onToggleDraftCard(btn.getAttribute('data-draft-card'), keepCount);
    });
  });
  modalEl.querySelector('[data-confirm-draft]')?.addEventListener('click', () => {
    if (selected.length === keepCount) {
      callbacks.onConfirmDraft(selected);
    }
  });
}

function renderChoiceModal(modalEl, view, callbacks) {
  const ch = view.pendingChoice;

  if (ch.kind === 'MOUNTAINS_TOLL') {
    const actionsHtml = (ch.actionCardIds || [])
      .map((cid) => {
        const def = getCardDef(cid);
        return `<button type="button" class="card-full type-${def.type}" data-choice-discard="${esc(cid)}">
          <div class="card-chip-top"><span class="card-chip-name">Discard ${esc(def.name)}</span></div>
          <div class="card-full-text">${esc(def.text)}</div>
        </button>`;
      })
      .join('');

    modalEl.innerHTML = `
      <div class="modal-backdrop" data-testid="choice-modal">
        <div class="modal-panel">
          <div class="modal-header">
            <h2 class="modal-title">Mountains Entry Penalty</h2>
          </div>
          <div class="modal-body">
            <p class="prompt-body">Moving into the Mountains requires either removing 1 moving clan OR discarding 1 Action card:</p>
            <button type="button" class="btn btn-danger" data-choice-clan>Remove 1 Moving Clan</button>
            <div class="card-grid">${actionsHtml}</div>
          </div>
        </div>
      </div>`;

    modalEl.querySelector('[data-choice-clan]')?.addEventListener('click', () => {
      callbacks.onSubmitAction({ type: 'RESOLVE_CHOICE', payload: { choice: 'REMOVE_CLAN' } });
    });
    modalEl.querySelectorAll('[data-choice-discard]').forEach((btn) => {
      btn.addEventListener('click', () => {
        callbacks.onSubmitAction({
          type: 'RESOLVE_CHOICE',
          payload: { choice: 'DISCARD_ACTION', cardId: btn.getAttribute('data-choice-discard') },
        });
      });
    });
    return;
  }

  if (ch.kind === 'CHOOSE_EPIC_KEEP') {
    const cardsHtml = (ch.cards || [])
      .map((cid) => {
        const def = getCardDef(cid);
        return `<button type="button" class="card-full type-EpicTale" data-keep-card="${esc(cid)}">
          <div class="card-chip-top">
            <span class="card-chip-name">${esc(def.name)}</span>
            <span class="timing-pill">${timingLabel(def.timing)}</span>
          </div>
          <div class="card-full-text">${esc(def.text)}</div>
        </button>`;
      })
      .join('');

    modalEl.innerHTML = `
      <div class="modal-backdrop" data-testid="choice-modal">
        <div class="modal-panel wide">
          <div class="modal-header">
            <h2 class="modal-title">${esc(ch.sourceName || 'Epic Tale')} — Choose 1 to Keep</h2>
          </div>
          <div class="modal-body">
            <p class="prompt-body">Tap the Epic Tale card you want to add to your hand (the others will be discarded face-up):</p>
            <div class="card-grid">${cardsHtml}</div>
          </div>
        </div>
      </div>`;

    modalEl.querySelectorAll('[data-keep-card]').forEach((btn) => {
      btn.addEventListener('click', () => {
        callbacks.onSubmitAction({
          type: 'RESOLVE_CHOICE',
          payload: { cardId: btn.getAttribute('data-keep-card') },
        });
      });
    });
    return;
  }

  if (ch.kind === 'CHOOSE_ACTION_SWAP' || ch.kind === 'CHOOSE_MAEVE_RETURN') {
    const targetName = ch.targetPlayerId
      ? view.players.find((p) => p.id === ch.targetPlayerId)?.name
      : ch.recipientIds?.[0]
      ? view.players.find((p) => p.id === ch.recipientIds[0])?.name
      : null;

    const title =
      ch.mode === 'SET_ASIDE'
        ? `${ch.sourceName || 'Swap'} — Set Aside 1 Action Card`
        : `Return 1 Action Card to ${targetName || 'Opponent'}`;

    const cardsHtml = (ch.actionCardIds || [])
      .map((cid) => {
        const def = getCardDef(cid);
        return `<button type="button" class="card-full type-Action" data-give-card="${esc(cid)}">
          <div class="card-chip-top"><span class="card-chip-name">${esc(def.name)}</span></div>
          <div class="card-full-text">${esc(def.text)}</div>
        </button>`;
      })
      .join('');

    modalEl.innerHTML = `
      <div class="modal-backdrop" data-testid="choice-modal">
        <div class="modal-panel wide">
          <div class="modal-header">
            <h2 class="modal-title">${esc(title)}</h2>
          </div>
          <div class="modal-body">
            <p class="prompt-body">Tap an Action card from your hand:</p>
            <div class="card-grid">${cardsHtml}</div>
          </div>
        </div>
      </div>`;

    modalEl.querySelectorAll('[data-give-card]').forEach((btn) => {
      btn.addEventListener('click', () => {
        callbacks.onSubmitAction({
          type: 'RESOLVE_CHOICE',
          payload: { cardId: btn.getAttribute('data-give-card') },
        });
      });
    });
  }
}

function renderTerritoryModal(modalEl, view, territoryId, callbacks) {
  const t = view.territories[territoryId];
  if (!t) {
    modalEl.innerHTML = '';
    return;
  }
  const def = getTerritoryDef(t.defId);
  const adv = def?.advantageCardId ? getCardDef(def.advantageCardId) : null;
  const chieftain = t.chieftainPlayerId
    ? view.players.find((p) => p.id === t.chieftainPlayerId)
    : null;

  const clanRows = view.players
    .map((p) => ({ p, cnt: (t.clans && t.clans[p.color]) || 0 }))
    .filter((x) => x.cnt > 0)
    .map(
      (x) => `<span class="fighter-chip">
        <span class="color-dot" style="background:${COLOR_META[x.p.color].hex}"></span>
        <strong>${esc(x.p.name)}</strong>: ${x.cnt} clan${x.cnt > 1 ? 's' : ''}
      </span>`
    )
    .join('');

  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close-backdrop>
      <div class="modal-panel">
        <div class="modal-header">
          <h2 class="modal-title">${esc(def?.name || t.id)} <span style="font-size:12px;color:var(--parchment-dim)">(${esc(def?.terrain || '')})</span></h2>
          <button type="button" class="icon-btn compact" data-close-modal>&times;</button>
        </div>
        <div class="modal-body">
          <p class="prompt-body">${esc(def?.summary || '')}</p>
          <div class="stat-grid">
            <div class="stat-box"><div class="stat-val">${t.hasCapital ? '★ Yes' : 'No'}</div><div class="stat-lbl">Capital</div></div>
            <div class="stat-box"><div class="stat-val">${t.totalCitadels}</div><div class="stat-lbl">Citadels</div></div>
            <div class="stat-box"><div class="stat-val">${t.sanctuaries}</div><div class="stat-lbl">Sanctuaries</div></div>
          </div>
          <div>
            <strong style="font-size:12px;color:var(--parchment-dim)">Chieftain:</strong>
            <span>${chieftain ? esc(chieftain.name) : 'None (empty or tied)'}</span>
            ${t.hasFestival ? ' · <span style="color:#ff9d76">✦ Festival Marker Active</span>' : ''}
          </div>
          <div class="clash-fighters">${clanRows || '<span style="color:var(--parchment-muted)">No clans present.</span>'}</div>
          ${
            adv
              ? `<div class="card-full type-Advantage">
                  <div class="card-chip-top">
                    <span class="card-chip-name">${esc(adv.name)} Advantage</span>
                    <span class="timing-pill">${timingLabel(adv.timing)}</span>
                  </div>
                  <div class="card-full-text">${esc(adv.text)}</div>
                </div>`
              : ''
          }
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-primary" data-close-modal>Close</button>
        </div>
      </div>
    </div>`;

  bindModalClose(modalEl, callbacks);
}

function renderPlayerModal(modalEl, view, playerId, callbacks) {
  const p = view.players.find((x) => x.id === playerId);
  if (!p) {
    modalEl.innerHTML = '';
    return;
  }
  const pr = p.progress;
  const meta = COLOR_META[p.color];

  const advs = (p.publicAdvantages || [])
    .map((cid) => {
      const def = getCardDef(cid);
      return `<div class="card-full type-Advantage">
        <div class="card-chip-top"><span class="card-chip-name">${esc(def.name)}</span><span class="timing-pill">${timingLabel(def.timing)}</span></div>
        <div class="card-full-text">${esc(def.text)}</div>
      </div>`;
    })
    .join('');

  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close-backdrop>
      <div class="modal-panel">
        <div class="modal-header">
          <h2 class="modal-title" style="display:flex;align-items:center;gap:8px">
            <span class="color-dot" style="width:14px;height:14px;background:${meta.hex}"></span>
            ${esc(p.name)} ${p.isBrenn ? '♛ Brenn' : ''} ${p.hasPretender ? '⚜ Pretender' : ''}
          </h2>
          <button type="button" class="icon-btn compact" data-close-modal>&times;</button>
        </div>
        <div class="modal-body">
          <div class="stat-grid">
            <div class="stat-box">
              <div class="stat-val" style="${pr.landMet ? 'color:var(--teal)' : ''}">${pr.land} / ${pr.threshold}</div>
              <div class="stat-lbl">Land (Territories)</div>
            </div>
            <div class="stat-box">
              <div class="stat-val" style="${pr.leadershipMet ? 'color:var(--teal)' : ''}">${pr.leadership} / ${pr.threshold}</div>
              <div class="stat-lbl">Leadership (Clans)</div>
            </div>
            <div class="stat-box">
              <div class="stat-val" style="${pr.religionMet ? 'color:var(--teal)' : ''}">${pr.religion} / ${pr.threshold}</div>
              <div class="stat-lbl">Religion (Sanctuaries)</div>
            </div>
          </div>
          <div class="stat-grid">
            <div class="stat-box"><div class="stat-val">${p.deeds}</div><div class="stat-lbl">Deeds (-${p.deeds} goal)</div></div>
            <div class="stat-box"><div class="stat-val">${p.clanReserve} / 12</div><div class="stat-lbl">Clans in Reserve</div></div>
            <div class="stat-box"><div class="stat-val">${p.actionCount}A · ${p.epicCount}E</div><div class="stat-lbl">Hidden Cards</div></div>
          </div>
          ${advs ? `<div><strong style="font-size:12px;color:var(--parchment-dim)">Held Advantage Cards:</strong><div class="card-grid" style="margin-top:6px">${advs}</div></div>` : ''}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-primary" data-close-modal>Close</button>
        </div>
      </div>
    </div>`;

  bindModalClose(modalEl, callbacks);
}

function renderTableModal(modalEl, view, callbacks) {
  const epicDiscardHtml =
    view.epicDiscard.length === 0
      ? '<p style="color:var(--parchment-muted);font-size:13px">No Epic Tale cards discarded yet.</p>'
      : `<div class="card-grid">${[...view.epicDiscard]
          .reverse()
          .map((cid) => {
            const def = getCardDef(cid);
            return `<div class="card-full type-EpicTale">
              <div class="card-chip-top"><span class="card-chip-name">${esc(def.name)}</span><span class="timing-pill">${timingLabel(def.timing)}</span></div>
              <div class="card-full-text">${esc(def.text)}</div>
            </div>`;
          })
          .join('')}</div>`;

  const tableAdvsHtml =
    view.availableAdvantages.length === 0
      ? '<p style="color:var(--parchment-muted);font-size:13px">All active territories have Chieftains.</p>'
      : `<div class="card-grid">${view.availableAdvantages
          .map((cid) => {
            const def = getCardDef(cid);
            return `<div class="card-full type-Advantage">
              <div class="card-chip-top"><span class="card-chip-name">${esc(def.name)}</span><span class="timing-pill">${timingLabel(def.timing)}</span></div>
              <div class="card-full-text">${esc(def.text)}</div>
            </div>`;
          })
          .join('')}</div>`;

  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close-backdrop>
      <div class="modal-panel wide">
        <div class="modal-header">
          <h2 class="modal-title">Table Supplies &amp; Discards</h2>
          <button type="button" class="icon-btn compact" data-close-modal>&times;</button>
        </div>
        <div class="modal-body">
          <div class="stat-grid">
            <div class="stat-box"><div class="stat-val">${view.citadelsRemaining} / 10</div><div class="stat-lbl">Citadels Left</div></div>
            <div class="stat-box"><div class="stat-val">${view.sanctuariesRemaining} / 10</div><div class="stat-lbl">Sanctuaries Left</div></div>
            <div class="stat-box"><div class="stat-val">${view.deedsRemaining} / 8</div><div class="stat-lbl">Deeds Left</div></div>
            <div class="stat-box"><div class="stat-val">${view.epicDeckCount}</div><div class="stat-lbl">Epic Deck</div></div>
            <div class="stat-box"><div class="stat-val">${view.actionDiscardCount}</div><div class="stat-lbl">Action Discard</div></div>
            <div class="stat-box"><div class="stat-val">${view.unexploredCount}</div><div class="stat-lbl">Unexplored Tiles</div></div>
          </div>
          <div class="rules-section">
            <h3>Face-Up Epic Tale Discard (${view.epicDiscard.length})</h3>
            ${epicDiscardHtml}
          </div>
          <div class="rules-section">
            <h3>Unclaimed Territory Advantages (${view.availableAdvantages.length})</h3>
            ${tableAdvsHtml}
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-primary" data-close-modal>Close</button>
        </div>
      </div>
    </div>`;

  bindModalClose(modalEl, callbacks);
}

function renderRulesModal(modalEl, callbacks) {
  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close-backdrop>
      <div class="modal-panel wide">
        <div class="modal-header">
          <h2 class="modal-title">Inis — Quick Rules &amp; Victory Guide</h2>
          <button type="button" class="icon-btn compact" data-close-modal>&times;</button>
        </div>
        <div class="modal-body">
          <div class="help-tip-bar">
            💡 <strong>Tip:</strong> Long-press (hold) any territory, card, HUD badge, or clash button anywhere in the game for instant contextual rules help — even while drafting or targeting!
          </div>
          <div class="rules-section">
            <h3>Winning the Crown (Ard-Rí)</h3>
            <p>During the Season, if you satisfy at least 1 Victory Condition, spend your turn to claim a <strong>Pretender Token (⚜)</strong>. Victory is checked ONLY at Step 2 of the next Assembly Phase among Pretender holders:</p>
            <ul>
              <li><strong>Land (T):</strong> Present (1+ clans) in <strong>6</strong> different territories.</li>
              <li><strong>Leadership (C):</strong> Chieftain (strictly most clans) over <strong>6</strong> total opposing clans.</li>
              <li><strong>Religion (S):</strong> Present in territories with <strong>6</strong> total Sanctuaries.</li>
              <li><strong>Deeds (★):</strong> Each Deed lowers the required threshold by 1 for <em>all three</em> conditions!</li>
              <li><strong>Tiebreaker:</strong> Most satisfied conditions → Brenn wins → otherwise game continues.</li>
            </ul>
          </div>
          <div class="rules-section">
            <h3>Assembly Phase (6 Steps)</h3>
            <ul>
              <li>1. <strong>Assign Brenn:</strong> Chieftain of the Capital becomes Brenn (tie/empty = unchanged).</li>
              <li>2. <strong>Check Victory:</strong> Check Pretender holders, then return all Pretender tokens.</li>
              <li>3. <strong>Take Advantages:</strong> Each territory's Chieftain takes its Advantage card.</li>
              <li>4. <strong>Flock of Crows:</strong> Flip for CW (Day) or CCW (Night — triggers Gates of Tír na nÓg).</li>
              <li>5. <strong>Deal Actions:</strong> 1 set aside facedown; 4 each (3–4p) or two 3-card sets (2p).</li>
              <li>6. <strong>Draft:</strong> 3–4p: Hold 1/2/3. 2p: Two 3-card drafts (Hold 2 / pass 1 each).</li>
            </ul>
          </div>
          <div class="rules-section">
            <h3>Clashes &amp; Key Terrain</h3>
            <ul>
              <li><strong>Placing vs. Moving:</strong> Only <em>moving</em> clans into opposing clans triggers a Clash.</li>
              <li><strong>Citadel Shelter:</strong> Defenders (not instigator) may shelter 1 clan per Citadel. Clash ends immediately when ≤ 1 player has exposed clans.</li>
              <li><strong>Attack:</strong> Target loses 1 exposed clan OR discards 1 Action card.</li>
              <li><strong>Withdraw:</strong> Move exposed clans to an adjacent territory where you are strictly Chieftain.</li>
              <li><strong>Mountains:</strong> Moving in costs 1 moving clan or 1 Action card before clash.</li>
              <li><strong>Swamp:</strong> No Citadel or Capital may ever be built here.</li>
              <li><strong>Festival:</strong> First clash instigator in the Festival territory loses 1 clan before shelter.</li>
            </ul>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-primary" data-close-modal>Got It</button>
        </div>
      </div>
    </div>`;

  bindModalClose(modalEl, callbacks);
}

function renderGameOverModal(modalEl, view, callbacks) {
  const winner = view.players.find((p) => p.id === view.winnerId);
  const standings = view.players
    .map((p) => {
      const pr = p.progress;
      return `<div class="fighter-chip" style="width:100%;justify-content:space-between;padding:8px 10px">
        <span style="display:flex;align-items:center;gap:6px">
          <span class="color-dot" style="background:${COLOR_META[p.color].hex}"></span>
          <strong>${esc(p.name)}</strong> ${p.id === view.winnerId ? '👑' : ''} ${p.isBrenn ? '(Brenn)' : ''}
        </span>
        <span>T:${pr.land} · C:${pr.leadership} · S:${pr.religion} · ★${pr.deeds} (Goal ${pr.threshold})</span>
      </div>`;
    })
    .join('');

  modalEl.innerHTML = `
    <div class="modal-backdrop" data-testid="victory-modal">
      <div class="modal-panel">
        <div class="modal-header">
          <h2 class="modal-title">👑 ${esc(winner ? winner.name : 'Unknown')} is Crowned Ard-Rí!</h2>
        </div>
        <div class="modal-body">
          <p class="prompt-body" style="font-size:15px;color:var(--gold-bright)">${esc(view.winReason || 'Victory achieved!')}</p>
          <p class="prompt-body">Completed in Round ${view.round}.</p>
          <div style="display:flex;flex-direction:column;gap:6px">${standings}</div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" data-inspect-final>Inspect Board</button>
          <button type="button" class="btn btn-primary" data-play-again>New Game</button>
        </div>
      </div>
    </div>`;

  modalEl.querySelector('[data-inspect-final]')?.addEventListener('click', callbacks.onDismissVictory);
  modalEl.querySelector('[data-play-again]')?.addEventListener('click', callbacks.onOpenMenu);
}

function bindModalClose(modalEl, callbacks) {
  modalEl.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', callbacks.onCloseModal);
  });
  modalEl.querySelector('[data-close-backdrop]')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) callbacks.onCloseModal();
  });
}

/**
 * Renders the non-destructive Long-Press Contextual Help Overlay in `#help-host`.
 * Can display a rules help topic, full Card Help sheet, or Territory Inspector right on top of
 * Draft / Choice / Targeting without interrupting the player's current flow!
 */
export function renderHelpOverlay(helpEl, view, helpState, onClose) {
  if (!helpState) {
    helpEl.innerHTML = '';
    return;
  }

  if (helpState.kind === 'TERRITORY') {
    renderTerritoryModal(helpEl, view, helpState.territoryId, { onCloseModal: onClose });
    const backdrop = helpEl.querySelector('.modal-backdrop');
    if (backdrop) backdrop.setAttribute('data-testid', 'help-overlay');
    return;
  }

  const content = helpState.content;
  if (!content) {
    helpEl.innerHTML = '';
    return;
  }

  const paragraphsHtml = (content.paragraphs || [])
    .map((p) => `<p class="prompt-body">${esc(p)}</p>`)
    .join('');

  const bulletsHtml =
    content.bullets && content.bullets.length > 0
      ? `<ul class="help-bullets">${content.bullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>`
      : '';

  helpEl.innerHTML = `
    <div class="modal-backdrop" data-close-backdrop data-testid="help-overlay">
      <div class="modal-panel help-panel">
        <div class="modal-header">
          <h2 class="modal-title">${esc(content.title)}</h2>
          <button type="button" class="icon-btn compact" data-close-modal aria-label="Close help">&times;</button>
        </div>
        <div class="modal-body">
          ${content.subtitle ? `<div class="help-subtitle">${esc(content.subtitle)}</div>` : ''}
          ${paragraphsHtml}
          ${bulletsHtml}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-primary" data-close-modal>Got It</button>
        </div>
      </div>
    </div>`;

  bindModalClose(helpEl, { onCloseModal: onClose });
}

