/**
 * Modals & Bottom Sheets (`src/ui/modals.js`):
 * - Title / New Game screen (2–4p, Resume Saved Game)
 * - Action Card Draft modal (interactive Hold K / Pass R with full card text & Peek Map)
 * - Pending Choice modal (Fells Toll, Rune Song Keep, Action Swap, Golden Bride Return)
 * - Territory Inspector sheet
 * - Player Victory Breakdown sheet
 * - Table & Discards viewer (Rune Song discard pile, table Homesteads, supplies)
 * - Rules & Victory Reference modal
 * - Game Over / High King Victory celebration modal
 */

import { CARD_TIMING, getCardDef } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';
import { COLOR_META } from '../engine/gameState.js';
import { icon } from './icons.js';

function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function timingLabel(timing) {
  if (timing === CARD_TIMING.SUMMER) return '☀ Summer';
  if (timing === CARD_TIMING.KNOT) return '⌘ Knot';
  return '☀/⌘ Both';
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
        renderPlayerModal(modalEl, view, uiState.modal.playerId, callbacks, uiState);
        return;
      case 'CONFIRM_LEAVE':
        renderConfirmLeaveModal(modalEl, uiState, callbacks);
        return;
    }
  }

  // Priority 1.5: Online Lobby (connected or connecting before game starts)
  if (uiState.mode === 'ONLINE' && !view) {
    renderLobbyModal(modalEl, uiState, callbacks);
    return;
  }

  if (!view) {
    renderMenuModal(modalEl, uiState, callbacks);
    return;
  }

  // Priority 2: Game Over
  if (view.phase === 'GAME_OVER' && !uiState.dismissedVictory) {
    renderGameOverModal(modalEl, view, uiState, callbacks);
    return;
  }

  // Priority 3: Human's Action Card Draft (unless peeking at map)
  if (
    view.pending?.kind === 'DRAFT' &&
    view.legal?.isMyTurn &&
    !uiState.peekMapDuringDraft
  ) {
    renderDraftModal(modalEl, view, uiState, callbacks);
    return;
  }

  // Priority 4: Human's Pending Choice (except ZERO_SETTLERS_RECOVERY which uses the map!)
  if (
    view.pending?.kind === 'CHOICE' &&
    view.pending.playerId === view.viewerId &&
    view.pendingChoice &&
    view.pendingChoice.kind !== 'ZERO_SETTLERS_RECOVERY'
  ) {
    renderChoiceModal(modalEl, view, callbacks);
    return;
  }

  modalEl.innerHTML = '';
}

function renderMenuModal(modalEl, uiState, callbacks) {
  const tab = uiState.menuTab === 'ONLINE' ? 'ONLINE' : 'SOLO';
  const pc = uiState.menuPlayerCount || 3;
  const hasSave = callbacks.hasSavedGame();
  const hasActive = Boolean(uiState.hasActiveGame);
  const inOnlineSession = uiState.mode === 'ONLINE' && Boolean(uiState.onlineRoom || uiState.onlineCode);
  const lastRoom = !inOnlineSession ? callbacks.getLastOnlineRoom?.() : null;
  const busy = Boolean(uiState.onlineBusy);

  const soloBodyHtml = `
    <div class="form-field">
      <label>Player count</label>
      <div class="segmented">
        ${[2, 3, 4]
          .map(
            (n) =>
              `<button type="button" class="${pc === n ? 'is-selected' : ''}" data-pc="${n}">${n} players</button>`
          )
          .join('')}
      </div>
    </div>

    <div class="form-field">
      <label for="input-player-name">Your name</label>
      <input id="input-player-name" type="text" maxlength="16" value="${esc(uiState.menuHumanName || 'You')}" />
    </div>

    <div class="form-field">
      <label for="input-seed">Seed (optional, for deterministic replay)</label>
      <input id="input-seed" type="text" placeholder="Random seed" value="${esc(uiState.menuSeed || '')}" />
    </div>`;

  const onlineBodyHtml = `
    ${
      lastRoom
        ? `<div class="online-banner" data-testid="rejoin-banner">
            <div>
              <div class="online-banner-title">Recent room <strong>${esc(lastRoom.code)}</strong></div>
              <div class="online-banner-sub">Reclaim your seat as ${esc(lastRoom.name || 'Player')}</div>
            </div>
            <button type="button" class="btn btn-teal" data-rejoin-room ${busy ? 'disabled' : ''}>Rejoin</button>
          </div>`
        : ''
    }

    <div class="form-field">
      <label for="input-online-name">Your name</label>
      <input id="input-online-name" type="text" maxlength="16" placeholder="Enter your name" value="${esc(uiState.menuOnlineName || '')}" />
    </div>

    <div class="online-card">
      <div class="online-card-title">Host a new room</div>
      <div class="segmented">
        ${[2, 3, 4]
          .map(
            (n) =>
              `<button type="button" class="${pc === n ? 'is-selected' : ''}" data-pc="${n}">${n} players</button>`
          )
          .join('')}
      </div>
      <button type="button" class="btn btn-primary" data-create-room ${busy ? 'disabled' : ''}>
        ${busy && uiState.onlineBusy === 'create' ? 'Creating room…' : 'Create online room'}
      </button>
    </div>

    <div class="online-card">
      <div class="online-card-title">Join with room code</div>
      <div class="join-row">
        <input id="input-room-code" class="code-input" type="text" maxlength="12" autocomplete="off" autocapitalize="characters" placeholder="ABCD" value="${esc(uiState.menuRoomCode || '')}" />
        <button type="button" class="btn btn-teal" data-join-room ${busy ? 'disabled' : ''}>
          ${busy && uiState.onlineBusy === 'join' ? 'Joining…' : 'Join room'}
        </button>
      </div>
      <button type="button" class="btn btn-ghost watch-btn" data-watch-room ${busy ? 'disabled' : ''}>Just watch (don't take a seat)</button>
    </div>`;

  const footerHtml =
    tab === 'SOLO'
      ? `
          ${inOnlineSession ? `<button type="button" class="btn btn-danger" data-leave-online>Leave room</button>` : ''}
          ${hasActive || inOnlineSession ? `<button type="button" class="btn btn-ghost" data-close-modal>Return to ${hasActive ? 'game' : 'lobby'}</button>` : ''}
          ${!hasActive && !inOnlineSession && hasSave ? `<button type="button" class="btn btn-teal" data-resume-save>Resume saved game</button>` : ''}
          <button type="button" class="btn btn-primary" data-start-game>Start new game</button>
        `
      : `
          ${inOnlineSession ? `<button type="button" class="btn btn-danger" data-leave-online>Leave room</button>` : ''}
          ${hasActive || inOnlineSession ? `<button type="button" class="btn btn-ghost" data-close-modal>Return to ${hasActive ? 'game' : 'lobby'}</button>` : ''}
        `;

  modalEl.innerHTML = `
    <div class="modal-backdrop" data-testid="menu-modal">
      <div class="modal-panel">
        <div class="modal-body">
          <div class="title-hero">
            <img class="title-emblem" src="./icons/icon-512.png" alt="Finnish foxfire emblem" width="88" height="88" />
            <h1 class="title-heading">FINNISH</h1>
          </div>

          <div class="mode-tabs" role="tablist">
            <button type="button" role="tab" aria-selected="${tab === 'SOLO'}" class="${tab === 'SOLO' ? 'is-selected' : ''}" data-menu-tab="SOLO">Solo vs. AI</button>
            <button type="button" role="tab" aria-selected="${tab === 'ONLINE'}" class="${tab === 'ONLINE' ? 'is-selected' : ''}" data-menu-tab="ONLINE">Online multiplayer</button>
          </div>

          ${tab === 'SOLO' ? soloBodyHtml : onlineBodyHtml}
          ${
            uiState.canInstallApp
              ? `<div class="pwa-install-bar" data-testid="pwa-install-bar">
                  <span>Play fullscreen &amp; offline as an app.</span>
                  <button type="button" class="btn btn-teal btn-compact" data-install-app>Install app</button>
                </div>`
              : uiState.showIosInstallHint
              ? `<p class="pwa-ios-hint" data-testid="pwa-ios-hint">To install as an app: tap <strong>Share</strong> &rarr; <strong>Add to Home Screen</strong></p>`
              : ''
          }
        </div>
        ${footerHtml.trim() ? `<div class="modal-footer">${footerHtml}</div>` : ''}
      </div>
    </div>`;

  modalEl.querySelectorAll('[data-menu-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextTab = btn.getAttribute('data-menu-tab');
      const patch = { menuTab: nextTab };
      const soloName = modalEl.querySelector('#input-player-name')?.value;
      const onlineName = modalEl.querySelector('#input-online-name')?.value;
      const codeVal = modalEl.querySelector('#input-room-code')?.value;
      if (soloName !== undefined) patch.menuHumanName = soloName;
      if (onlineName !== undefined) patch.menuOnlineName = onlineName;
      if (codeVal !== undefined) patch.menuRoomCode = codeVal;
      callbacks.onUpdateMenu(patch);
    });
  });

  modalEl.querySelectorAll('[data-pc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const patch = { menuPlayerCount: Number(btn.getAttribute('data-pc')) };
      const soloName = modalEl.querySelector('#input-player-name')?.value;
      const onlineName = modalEl.querySelector('#input-online-name')?.value;
      const codeVal = modalEl.querySelector('#input-room-code')?.value;
      if (soloName !== undefined) patch.menuHumanName = soloName;
      if (onlineName !== undefined) patch.menuOnlineName = onlineName;
      if (codeVal !== undefined) patch.menuRoomCode = codeVal;
      callbacks.onUpdateMenu(patch);
    });
  });

  modalEl.querySelector('[data-install-app]')?.addEventListener('click', () => callbacks.onInstallApp?.());
  modalEl.querySelector('[data-close-modal]')?.addEventListener('click', callbacks.onCloseModal);
  modalEl.querySelector('[data-leave-online]')?.addEventListener('click', () => callbacks.onLeaveOnlineRoom?.());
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

  modalEl.querySelector('[data-create-room]')?.addEventListener('click', () => {
    const nameInput = modalEl.querySelector('#input-online-name')?.value?.trim() || '';
    callbacks.onCreateOnlineRoom?.({
      playerCount: pc,
      humanName: nameInput || 'Player 1',
    });
  });

  const submitJoin = (spectate = false) => {
    const nameInput = modalEl.querySelector('#input-online-name')?.value?.trim() || '';
    const codeInput = modalEl.querySelector('#input-room-code')?.value?.trim() || '';
    callbacks.onJoinOnlineRoom?.({
      code: codeInput,
      humanName: nameInput || 'Player',
      spectate,
    });
  };
  modalEl.querySelector('[data-join-room]')?.addEventListener('click', () => submitJoin(false));
  modalEl.querySelector('[data-watch-room]')?.addEventListener('click', () => submitJoin(true));
  modalEl.querySelector('#input-room-code')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitJoin();
  });

  modalEl.querySelector('[data-rejoin-room]')?.addEventListener('click', () => {
    if (lastRoom) {
      callbacks.onRejoinOnlineRoom?.(lastRoom);
    }
  });
}

function renderLobbyModal(modalEl, uiState, callbacks) {
  const room = uiState.onlineRoom;
  const code = room?.code || uiState.onlineCode || '----';
  const status = uiState.onlineStatus || 'connecting';
  const statusLabels = {
    connecting: 'Connecting…',
    connected: 'Connected',
    reconnecting: 'Reconnecting…',
    offline: 'Offline',
    closed: 'Disconnected',
  };

  if (!room) {
    modalEl.innerHTML = `
      <div class="modal-backdrop" data-testid="lobby-modal">
        <div class="modal-panel">
          <div class="modal-header">
            <h2 class="modal-title">Online room ${esc(code)}</h2>
            <span class="badge room-badge is-${esc(status)}"><span class="conn-dot"></span>${esc(statusLabels[status] || status)}</span>
          </div>
          <div class="modal-body">
            <p class="prompt-body">Connecting to room <strong>${esc(code)}</strong>…</p>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-ghost" data-leave-online>Leave room</button>
          </div>
        </div>
      </div>`;
    modalEl.querySelector('[data-leave-online]')?.addEventListener('click', () => callbacks.onLeaveOnlineRoom?.());
    return;
  }

  const isHost = Boolean(room.isHost);
  const mySeat = room.mySeat;
  const mySeatObj = mySeat !== null && mySeat !== undefined ? room.seats[mySeat] : null;
  const openHumanCount = room.seats.filter((s) => s.kind === 'human' && !s.claimed).length;
  const hostSeat = Number.isInteger(room.hostSeat) ? room.hostSeat : 0;
  const spectators = Array.isArray(room.spectators) ? room.spectators : [];

  const seatsHtml = room.seats
    .map((s) => {
      const meta = COLOR_META[s.color] || { hex: '#ccc' };
      const isMe = mySeat === s.index;
      const tags = [];
      if (s.index === 0) tags.push('<span class="seat-tag is-host">Host</span>');
      else if (s.index === hostSeat) tags.push('<span class="seat-tag is-host" title="Standing in while the host is away">Acting host</span>');
      if (isMe) tags.push('<span class="seat-tag is-you">You</span>');
      if (s.kind === 'bot') {
        tags.push('<span class="seat-tag is-bot">AI bot</span>');
      } else if (!s.claimed) {
        tags.push('<span class="seat-tag is-open">Open</span>');
      } else if (s.connected) {
        tags.push('<span class="seat-tag is-online">Online</span>');
      } else {
        tags.push('<span class="seat-tag is-offline">Offline</span>');
      }

      const toggleBtn =
        isHost && s.index > 0
          ? `<button type="button" class="btn btn-ghost seat-toggle-btn" data-toggle-seat="${s.index}">
              ${s.kind === 'bot' ? 'Make human' : 'Make AI bot'}
            </button>`
          : '';
      const kickBtn =
        isHost && s.index > 0 && s.index !== mySeat && s.kind === 'human' && s.claimed
          ? `<button type="button" class="btn btn-ghost seat-toggle-btn" data-kick-seat="${s.index}">Remove</button>`
          : '';
      const sitBtn =
        !mySeatObj && s.kind === 'human' && !s.claimed
          ? `<button type="button" class="btn btn-teal seat-toggle-btn" data-take-seat="${s.index}">Take seat</button>`
          : '';

      const displayName =
        s.kind === 'human' && !s.claimed ? `Waiting for player ${s.index + 1}…` : s.name;

      return `<div class="seat-row ${isMe ? 'is-me' : ''} ${!s.claimed && s.kind === 'human' ? 'is-open' : ''}" data-seat-row="${s.index}">
        <div class="seat-info">
          <span class="color-dot" style="width:12px;height:12px;background:${meta.hex}"></span>
          <span class="seat-name">${esc(displayName)}</span>
          <span class="seat-tags">${tags.join('')}</span>
        </div>
        ${sitBtn}${kickBtn}${toggleBtn}
      </div>`;
    })
    .join('');

  const startLabel = room.canStart
    ? 'Start game'
    : `Waiting for ${openHumanCount} player${openHumanCount === 1 ? '' : 's'}…`;

  modalEl.innerHTML = `
    <div class="modal-backdrop" data-testid="lobby-modal">
      <div class="modal-panel">
        <div class="modal-header">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <h2 class="modal-title">Online lobby</h2>
            <span class="badge room-badge is-${esc(status)}"><span class="conn-dot"></span>${esc(statusLabels[status] || status)}</span>
          </div>
          <button type="button" class="btn btn-teal" style="min-height:36px;padding:4px 10px" data-copy-invite>Copy invite link</button>
        </div>

        <div class="modal-body">
          <div class="room-code-box">
            <div>
              <div class="room-code-label">Room code</div>
              <div class="room-code-value" data-testid="lobby-room-code">${esc(code)}</div>
            </div>
            <p class="room-code-hint">Share this code or tap <strong>Copy invite link</strong> so friends can join on any device.</p>
          </div>

          ${
            isHost
              ? `<div class="form-field">
                  <label>Player count</label>
                  <div class="segmented">
                    ${[2, 3, 4]
                      .map(
                        (n) =>
                          `<button type="button" class="${room.seats.length === n ? 'is-selected' : ''}" data-lobby-pc="${n}">${n} players</button>`
                      )
                      .join('')}
                  </div>
                </div>`
              : ''
          }

          <div class="seat-list" data-testid="lobby-seats">${seatsHtml}</div>
          ${spectatorLine(spectators)}

          ${
            mySeatObj
              ? `<div class="form-field">
                  <label for="input-lobby-name">Your name</label>
                  <div class="join-row">
                    <input id="input-lobby-name" type="text" maxlength="16" value="${esc(mySeatObj.name)}" />
                    <button type="button" class="btn btn-ghost" data-lobby-rename>Update</button>
                  </div>
                  ${mySeat > 0 ? `<button type="button" class="btn btn-ghost watch-btn" data-stand-up>Give up my seat and just watch</button>` : ''}
                </div>`
              : `<div class="help-tip-bar" data-testid="spectator-tip">You are <strong>watching</strong> this room. ${
                  openHumanCount > 0
                    ? 'Tap <strong>Take seat</strong> on an open seat to play instead.'
                    : 'You will see the game live with player hands hidden.'
                }</div>`
          }
        </div>

        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" data-leave-online>Leave room</button>
          ${
            isHost
              ? `<button type="button" class="btn btn-primary" data-start-online ${room.canStart ? '' : 'disabled'}>${esc(startLabel)}</button>`
              : `<span class="lobby-wait-note">${mySeatObj ? 'Waiting for host to start…' : 'Waiting for game to start…'}</span>`
          }
        </div>
      </div>
    </div>`;

  modalEl.querySelector('[data-copy-invite]')?.addEventListener('click', () => callbacks.onCopyInvite?.());
  modalEl.querySelector('[data-leave-online]')?.addEventListener('click', () => callbacks.onLeaveOnlineRoom?.());
  modalEl.querySelector('[data-start-online]')?.addEventListener('click', () => callbacks.onStartOnlineGame?.());

  modalEl.querySelectorAll('[data-lobby-pc]').forEach((btn) => {
    btn.addEventListener('click', () => {
      callbacks.onUpdateOnlineConfig?.({ playerCount: Number(btn.getAttribute('data-lobby-pc')) });
    });
  });

  modalEl.querySelectorAll('[data-take-seat]').forEach((btn) => {
    btn.addEventListener('click', () => callbacks.onTakeSeat?.(Number(btn.getAttribute('data-take-seat'))));
  });
  modalEl.querySelector('[data-stand-up]')?.addEventListener('click', () => callbacks.onStandUp?.());

  modalEl.querySelectorAll('[data-kick-seat]').forEach((btn) => {
    btn.addEventListener('click', () => callbacks.onKickSeat?.(Number(btn.getAttribute('data-kick-seat'))));
  });

  modalEl.querySelectorAll('[data-toggle-seat]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.getAttribute('data-toggle-seat'));
      const nextSeats = room.seats.map((s, i) => ({
        kind: i === idx ? (s.kind === 'bot' ? 'human' : 'bot') : s.kind,
        name: s.kind === 'bot' && i !== idx ? s.name : undefined,
      }));
      callbacks.onUpdateOnlineConfig?.({ seats: nextSeats });
    });
  });

  const submitRename = () => {
    const val = modalEl.querySelector('#input-lobby-name')?.value?.trim();
    if (val) callbacks.onRenameOnline?.(val);
  };
  modalEl.querySelector('[data-lobby-rename]')?.addEventListener('click', submitRename);
  modalEl.querySelector('#input-lobby-name')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitRename();
  });
}

function spectatorLine(names) {
  if (!names || names.length === 0) return '';
  const shown = names.slice(0, 6).map((n) => esc(n)).join(', ');
  const more = names.length > 6 ? ` and ${names.length - 6} more` : '';
  return `<div class="spectator-line" data-testid="spectator-line">👁 Watching: ${shown}${more}</div>`;
}

function renderConfirmLeaveModal(modalEl, uiState, callbacks) {
  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close-backdrop data-testid="confirm-leave-modal">
      <div class="modal-panel">
        <div class="modal-header">
          <h2 class="modal-title">Leave this game?</h2>
        </div>
        <div class="modal-body">
          <p class="prompt-body">The AI will take over your seat right away so the others can keep playing.</p>
          <p class="prompt-body">To take your seat back, open the same invite link or tap <strong>Rejoin</strong> under Online multiplayer.</p>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" data-close-modal>Stay</button>
          <button type="button" class="btn btn-danger" data-confirm-leave>Leave game</button>
        </div>
      </div>
    </div>`;
  bindModalClose(modalEl, callbacks);
  modalEl.querySelector('[data-confirm-leave]')?.addEventListener('click', () => callbacks.onLeaveOnlineRoom?.(true));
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
          <h2 class="modal-title">Village card draft${esc(subLabel)}</h2>
          <button type="button" class="btn btn-ghost" style="min-height:38px;padding:4px 10px" data-peek-map>Peek map</button>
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
            Keep ${keepCount} &amp; pass ${passCount}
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

  if (ch.kind === 'FELLS_TOLL') {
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
            <h2 class="modal-title">Fells entry penalty</h2>
          </div>
          <div class="modal-body">
            <p class="prompt-body">Moving into the Fells requires either removing 1 moving settler OR discarding 1 Village card:</p>
            <button type="button" class="btn btn-danger" data-choice-settler>Remove 1 moving settler</button>
            <div class="card-grid">${actionsHtml}</div>
          </div>
        </div>
      </div>`;

    modalEl.querySelector('[data-choice-settler]')?.addEventListener('click', () => {
      callbacks.onSubmitAction({ type: 'RESOLVE_CHOICE', payload: { choice: 'REMOVE_SETTLER' } });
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

  if (ch.kind === 'CHOOSE_SONG_KEEP') {
    const cardsHtml = (ch.cards || [])
      .map((cid) => {
        const def = getCardDef(cid);
        return `<button type="button" class="card-full type-RuneSong" data-keep-card="${esc(cid)}">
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
            <h2 class="modal-title">${esc(ch.sourceName || 'Rune Song')} — choose 1 to keep</h2>
          </div>
          <div class="modal-body">
            <p class="prompt-body">Tap the Rune Song card you want to add to your hand (the others will be discarded face-up):</p>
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
        ? `${ch.sourceName || 'Swap'} — set aside 1 Village card`
        : `Return 1 Village card to ${targetName || 'opponent'}`;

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
            <p class="prompt-body">Tap a Village card from your hand:</p>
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
  const adv = def?.homesteadCardId ? getCardDef(def.homesteadCardId) : null;
  const leader = t.leaderPlayerId
    ? view.players.find((p) => p.id === t.leaderPlayerId)
    : null;

  const settlerRows = view.players
    .map((p) => ({ p, cnt: (t.settlers && t.settlers[p.color]) || 0 }))
    .filter((x) => x.cnt > 0)
    .map(
      (x) => `<span class="fighter-chip">
        <span class="color-dot" style="background:${COLOR_META[x.p.color].hex}"></span>
        <strong>${esc(x.p.name)}</strong>: ${x.cnt} settler${x.cnt > 1 ? 's' : ''}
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
            <div class="stat-box"><div class="stat-val">${t.hasHearth ? '★ Yes' : 'No'}</div><div class="stat-lbl">First Hearth</div></div>
            <div class="stat-box"><div class="stat-val">${t.totalHillforts}</div><div class="stat-lbl">Hillforts</div></div>
            <div class="stat-box"><div class="stat-val">${t.groves}</div><div class="stat-lbl">Sacred Groves</div></div>
          </div>
          <div>
            <strong style="font-size:12px;color:var(--parchment-dim)">Leader:</strong>
            <span>${leader ? esc(leader.name) : 'None (empty or tied)'}</span>
            ${t.hasJuhannus ? ' · <span style="color:#ff9d76">✦ Grove truce marker active</span>' : ''}
          </div>
          <div class="feud-fighters">${settlerRows || '<span style="color:var(--parchment-muted)">No settlers present.</span>'}</div>
          ${
            adv
              ? `<div class="card-full type-Homestead">
                  <div class="card-chip-top">
                    <span class="card-chip-name">${esc(adv.name)} Homestead</span>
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

function renderPlayerModal(modalEl, view, playerId, callbacks, uiState = null) {
  const p = view.players.find((x) => x.id === playerId);
  if (!p) {
    modalEl.innerHTML = '';
    return;
  }
  const pr = p.progress;
  const meta = COLOR_META[p.color];

  const advs = (p.publicHomesteads || [])
    .map((cid) => {
      const def = getCardDef(cid);
      return `<div class="card-full type-Homestead">
        <div class="card-chip-top"><span class="card-chip-name">${esc(def.name)}</span><span class="timing-pill">${timingLabel(def.timing)}</span></div>
        <div class="card-full-text">${esc(def.text)}</div>
      </div>`;
    })
    .join('');

  const room = uiState?.mode === 'ONLINE' ? uiState.onlineRoom : null;
  const seat = room?.seats?.find((s) => s.playerId === p.id) || null;
  const canBotify =
    Boolean(room?.isHost) && view.phase !== 'GAME_OVER' && seat && seat.index !== room.mySeat &&
    seat.kind === 'human' && !seat.connected;
  const botifyBtn = canBotify
    ? `<button type="button" class="btn btn-teal" data-botify-seat="${seat.index}">Let AI play this seat</button>`
    : '';
  const coveredNote = seat?.coveredByBot
    ? `<p style="font-size:12px;color:var(--parchment-dim)">The AI is playing this seat until ${esc(p.name)} reconnects.</p>`
    : '';

  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close-backdrop>
      <div class="modal-panel">
        <div class="modal-header">
          <h2 class="modal-title" style="display:flex;align-items:center;gap:8px">
            <span class="color-dot" style="width:14px;height:14px;background:${meta.hex}"></span>
            ${esc(p.name)}${p.isBot && !seat?.coveredByBot ? ' (🤖)' : ''} ${p.isElder ? '♛ Elder' : ''} ${p.hasSeeker ? '⚜ Foxfire Seeker' : ''}
          </h2>
          <button type="button" class="icon-btn compact" data-close-modal>&times;</button>
        </div>
        <div class="modal-body">
          <div class="stat-grid">
            <div class="stat-box">
              <div class="stat-val" style="${pr.reachMet ? 'color:var(--teal)' : ''}">${pr.reach} / ${pr.threshold}</div>
              <div class="stat-lbl">${icon('reach')} Reach (territories)</div>
            </div>
            <div class="stat-box">
              <div class="stat-val" style="${pr.ruleMet ? 'color:var(--teal)' : ''}">${pr.rule} / ${pr.threshold}</div>
              <div class="stat-lbl">${icon('rule')} Rule (settlers)</div>
            </div>
            <div class="stat-box">
              <div class="stat-val" style="${pr.reverenceMet ? 'color:var(--teal)' : ''}">${pr.reverence} / ${pr.threshold}</div>
              <div class="stat-lbl">${icon('grove')} Reverence (Sacred Groves)</div>
            </div>
          </div>
          <div class="stat-grid">
            <div class="stat-box"><div class="stat-val">${p.verses}</div><div class="stat-lbl">Verses (wild +1 each)</div></div>
            <div class="stat-box"><div class="stat-val">${p.settlerReserve} / 12</div><div class="stat-lbl">Settlers in reserve</div></div>
            <div class="stat-box"><div class="stat-val">${p.actionCount}V · ${p.songCount}S</div><div class="stat-lbl">Hidden cards</div></div>
          </div>
          ${advs ? `<div><strong style="font-size:12px;color:var(--parchment-dim)">Held Homestead cards:</strong><div class="card-grid" style="margin-top:6px">${advs}</div></div>` : ''}
          ${coveredNote}
        </div>
        <div class="modal-footer">
          ${botifyBtn}
          <button type="button" class="btn btn-primary" data-close-modal>Close</button>
        </div>
      </div>
    </div>`;

  modalEl.querySelector('[data-botify-seat]')?.addEventListener('click', (e) => {
    callbacks.onHandSeatToBot?.(Number(e.currentTarget.getAttribute('data-botify-seat')));
  });
  bindModalClose(modalEl, callbacks);
}

function renderTableModal(modalEl, view, callbacks) {
  const songDiscardHtml =
    view.songDiscard.length === 0
      ? '<p style="color:var(--parchment-muted);font-size:13px">No Rune Song cards discarded yet.</p>'
      : `<div class="card-grid">${[...view.songDiscard]
          .reverse()
          .map((cid) => {
            const def = getCardDef(cid);
            return `<div class="card-full type-RuneSong">
              <div class="card-chip-top"><span class="card-chip-name">${esc(def.name)}</span><span class="timing-pill">${timingLabel(def.timing)}</span></div>
              <div class="card-full-text">${esc(def.text)}</div>
            </div>`;
          })
          .join('')}</div>`;

  const tableAdvsHtml =
    view.availableHomesteads.length === 0
      ? '<p style="color:var(--parchment-muted);font-size:13px">All active territories have Leaders.</p>'
      : `<div class="card-grid">${view.availableHomesteads
          .map((cid) => {
            const def = getCardDef(cid);
            return `<div class="card-full type-Homestead">
              <div class="card-chip-top"><span class="card-chip-name">${esc(def.name)}</span><span class="timing-pill">${timingLabel(def.timing)}</span></div>
              <div class="card-full-text">${esc(def.text)}</div>
            </div>`;
          })
          .join('')}</div>`;

  modalEl.innerHTML = `
    <div class="modal-backdrop" data-close-backdrop>
      <div class="modal-panel wide">
        <div class="modal-header">
          <h2 class="modal-title">Table supplies &amp; discards</h2>
          <button type="button" class="icon-btn compact" data-close-modal>&times;</button>
        </div>
        <div class="modal-body">
          <div class="stat-grid">
            <div class="stat-box"><div class="stat-val">${view.hillfortsRemaining} / 10</div><div class="stat-lbl">Hillforts left</div></div>
            <div class="stat-box"><div class="stat-val">${view.grovesRemaining} / 10</div><div class="stat-lbl">Sacred Groves left</div></div>
            <div class="stat-box"><div class="stat-val">${view.versesRemaining} / 8</div><div class="stat-lbl">Verses left</div></div>
            <div class="stat-box"><div class="stat-val">${view.songDeckCount}</div><div class="stat-lbl">Rune Song deck</div></div>
            <div class="stat-box"><div class="stat-val">${view.actionDiscardCount}</div><div class="stat-lbl">Village discard</div></div>
            <div class="stat-box"><div class="stat-val">${view.unexploredCount}</div><div class="stat-lbl">Unexplored tiles</div></div>
          </div>
          <div class="rules-section">
            <h3>Face-up Rune Song discard (${view.songDiscard.length})</h3>
            ${songDiscardHtml}
          </div>
          <div class="rules-section">
            <h3>Unclaimed Homestead cards (${view.availableHomesteads.length})</h3>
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
          <h2 class="modal-title">Finnish — quick rules &amp; victory guide</h2>
          <button type="button" class="icon-btn compact" data-close-modal>&times;</button>
        </div>
        <div class="modal-body">
          <div class="help-tip-bar">
            💡 <strong>Tip:</strong> Long-press (hold) any territory, card, HUD badge, or feud button anywhere in the game for instant contextual rules help — even while drafting or targeting!
          </div>
          <div class="rules-section">
            <h3>Winning the Foxfire</h3>
            <p>During the Summer, if you satisfy at least 1 victory condition, spend your turn to claim a <strong>Foxfire Seeker token (⚜)</strong>. Victory is checked ONLY at step 2 of the next Winter phase among Foxfire Seeker holders:</p>
            <ul>
              <li><strong>${icon('reach')} Reach:</strong> Present (1+ settlers) in <strong>6</strong> different territories.</li>
              <li><strong>${icon('rule')} Rule:</strong> Leader (strictly most settlers) over <strong>6</strong> total opposing settlers.</li>
              <li><strong>${icon('grove')} Reverence:</strong> Present in territories with <strong>6</strong> total Sacred Groves.</li>
              <li><strong>Verses (★):</strong> Each Verse is a wild +1 toward <em>one</em> condition, counted only once.</li>
              <li>On the map: ${icon('hearth')} First Hearth, ${icon('hillfort')} Hillforts, ${icon('grove')} Sacred Groves.</li>
              <li><strong>Tiebreaker:</strong> Most satisfied conditions → Elder wins → otherwise game continues.</li>
            </ul>
          </div>
          <div class="rules-section">
            <h3>Winter phase (6 steps)</h3>
            <ul>
              <li>1. <strong>Assign Elder:</strong> Leader of the First Hearth becomes Elder (tie/empty = unchanged).</li>
              <li>2. <strong>Check victory:</strong> Check Foxfire Seeker holders, then return all Foxfire Seeker tokens.</li>
              <li>3. <strong>Take Homesteads:</strong> Each territory's Leader takes its Homestead card.</li>
              <li>4. <strong>Cranes:</strong> Fly CW (North) or CCW (South) at random. If the direction changed, River of Tuonela triggers.</li>
              <li>5. <strong>Deal Village cards:</strong> 1 set aside facedown; 4 each (3–4p) or two 3-card sets (2p).</li>
              <li>6. <strong>Draft:</strong> 3–4p: Hold 1/2/3. 2p: Two 3-card drafts (Hold 1 → 2 each).</li>
            </ul>
          </div>
          <div class="rules-section">
            <h3>Feuds &amp; key terrain</h3>
            <ul>
              <li><strong>Placing vs. moving:</strong> Only <em>moving</em> settlers into opposing settlers triggers a Feud.</li>
              <li><strong>Hillfort shelter:</strong> Defenders (not aggressor) may shelter 1 settler per Hillfort. Feud ends immediately when ≤ 1 player has exposed settlers.</li>
              <li><strong>Strike:</strong> Target loses 1 exposed settler OR discards 1 Village card.</li>
              <li><strong>Retreat:</strong> Move exposed settlers to an adjacent territory where you are strictly Leader.</li>
              <li><strong>Fells:</strong> Moving in costs 1 moving settler or 1 Village card before feud.</li>
              <li><strong>Mire:</strong> No Hillfort or First Hearth may ever be built here.</li>
              <li><strong>Grove truce:</strong> First feud aggressor in the Grove truce territory loses 1 settler before shelter.</li>
            </ul>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-primary" data-close-modal>Got it</button>
        </div>
      </div>
    </div>`;

  bindModalClose(modalEl, callbacks);
}

function renderGameOverModal(modalEl, view, uiState, callbacks) {
  const winner = view.players.find((p) => p.id === view.winnerId);
  const isOnline = uiState?.mode === 'ONLINE' && Boolean(uiState.onlineRoom);
  const room = isOnline ? uiState.onlineRoom : null;
  const isSeated = isOnline && room.mySeat !== null && room.seats?.[room.mySeat]?.kind === 'human';
  const isHost = isOnline && Boolean(room.isHost);
  const votes = room?.rematchVotes || [];
  const voters = room?.rematchVoters || [];
  const iVoted = isSeated && votes.includes(room.mySeat);
  const nameOfSeat = (i) => room?.seats?.[i]?.name || `Player ${i + 1}`;
  const waitingOn = voters.filter((i) => !votes.includes(i));
  let rematchStatus = '';
  if (isOnline && votes.length > 0) {
    rematchStatus = `<div class="rematch-status" data-testid="rematch-status">
      <strong>Rematch: ${votes.length} of ${voters.length} ready.</strong>
      ${waitingOn.length > 0 ? `Waiting for ${waitingOn.map((i) => esc(nameOfSeat(i))).join(', ')}.` : 'Starting…'}
    </div>`;
  } else if (isOnline && !isSeated) {
    rematchStatus = `<div class="rematch-status">The players can start a rematch from here. You'll keep watching.</div>`;
  }

  const standings = view.players
    .map((p) => {
      const pr = p.progress;
      return `<div class="fighter-chip" style="width:100%;justify-content:space-between;padding:8px 10px">
        <span style="display:flex;align-items:center;gap:6px">
          <span class="color-dot" style="background:${COLOR_META[p.color].hex}"></span>
          <strong>${esc(p.name)}${p.isBot ? ' (🤖)' : ''}</strong> ${p.id === view.winnerId ? '👑' : ''} ${p.isElder ? '(Elder)' : ''}
        </span>
        <span class="standing-stats">${icon('reach')} ${pr.reach} · ${icon('rule')} ${pr.rule} · ${icon('grove')} ${pr.reverence} · ★ ${pr.verses} (goal ${pr.threshold})</span>
      </div>`;
    })
    .join('');

  const footerBtns = isOnline
    ? `
        <button type="button" class="btn btn-ghost" data-inspect-final>Inspect board</button>
        <button type="button" class="btn btn-ghost" data-leave-online>Leave room</button>
        ${isHost ? `<button type="button" class="btn btn-teal" data-return-lobby>Lobby</button>` : ''}
        ${isHost && votes.length > 0 && waitingOn.length > 0 ? `<button type="button" class="btn btn-ghost" data-force-rematch>Start now</button>` : ''}
        ${
          isSeated
            ? iVoted
              ? `<button type="button" class="btn btn-ghost" data-rematch-cancel>Not ready</button>`
              : `<button type="button" class="btn btn-primary" data-rematch>${votes.length > 0 ? 'Rematch: I\'m in' : 'Rematch'}</button>`
            : ''
        }
      `
    : `
        <button type="button" class="btn btn-ghost" data-inspect-final>Inspect board</button>
        <button type="button" class="btn btn-primary" data-play-again>New game</button>
      `;

  modalEl.innerHTML = `
    <div class="modal-backdrop" data-testid="victory-modal">
      <div class="modal-panel">
        <div class="modal-header">
          <h2 class="modal-title">👑 The Foxfire goes to ${esc(winner ? winner.name : 'Unknown')}!</h2>
        </div>
        <div class="modal-body">
          <p class="prompt-body" style="font-size:15px;color:var(--gold-bright)">${esc(view.winReason || 'Victory achieved!')}</p>
          <p class="prompt-body">Completed in round ${view.round}.</p>
          <div style="display:flex;flex-direction:column;gap:6px">${standings}</div>
          ${rematchStatus}
        </div>
        <div class="modal-footer">${footerBtns}</div>
      </div>
    </div>`;

  modalEl.querySelector('[data-inspect-final]')?.addEventListener('click', callbacks.onDismissVictory);
  modalEl.querySelector('[data-play-again]')?.addEventListener('click', callbacks.onOpenMenu);
  modalEl.querySelector('[data-rematch]')?.addEventListener('click', () => callbacks.onRematchOnline?.(true));
  modalEl.querySelector('[data-rematch-cancel]')?.addEventListener('click', () => callbacks.onRematchOnline?.(false));
  modalEl.querySelector('[data-force-rematch]')?.addEventListener('click', () => callbacks.onForceRematch?.());
  modalEl.querySelector('[data-return-lobby]')?.addEventListener('click', () => callbacks.onReturnToLobby?.());
  modalEl.querySelector('[data-leave-online]')?.addEventListener('click', () => callbacks.onLeaveOnlineRoom?.());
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
          <button type="button" class="btn btn-primary" data-close-modal>Got it</button>
        </div>
      </div>
    </div>`;

  bindModalClose(helpEl, { onCloseModal: onClose });
}

