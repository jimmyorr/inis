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
  const tab = uiState.menuTab === 'ONLINE' ? 'ONLINE' : 'SOLO';
  const pc = uiState.menuPlayerCount || 3;
  const hasSave = callbacks.hasSavedGame();
  const hasActive = Boolean(uiState.hasActiveGame);
  const inOnlineSession = uiState.mode === 'ONLINE' && Boolean(uiState.onlineRoom || uiState.onlineCode);
  const lastRoom = !inOnlineSession ? callbacks.getLastOnlineRoom?.() : null;
  const busy = Boolean(uiState.onlineBusy);

  const soloBodyHtml = `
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
      <label for="input-online-name">Your Chieftain Name</label>
      <input id="input-online-name" type="text" maxlength="16" placeholder="Enter your name" value="${esc(uiState.menuOnlineName || '')}" />
    </div>

    <div class="online-card">
      <div class="online-card-title">Host a New Room</div>
      <div class="segmented">
        ${[2, 3, 4]
          .map(
            (n) =>
              `<button type="button" class="${pc === n ? 'is-selected' : ''}" data-pc="${n}">${n} Players</button>`
          )
          .join('')}
      </div>
      <button type="button" class="btn btn-primary" data-create-room ${busy ? 'disabled' : ''}>
        ${busy && uiState.onlineBusy === 'create' ? 'Creating Room…' : 'Create Online Room'}
      </button>
    </div>

    <div class="online-card">
      <div class="online-card-title">Join with Room Code</div>
      <div class="join-row">
        <input id="input-room-code" class="code-input" type="text" maxlength="12" autocomplete="off" autocapitalize="characters" placeholder="ABCD" value="${esc(uiState.menuRoomCode || '')}" />
        <button type="button" class="btn btn-teal" data-join-room ${busy ? 'disabled' : ''}>
          ${busy && uiState.onlineBusy === 'join' ? 'Joining…' : 'Join Room'}
        </button>
      </div>
      <button type="button" class="btn btn-ghost watch-btn" data-watch-room ${busy ? 'disabled' : ''}>Just watch (don't take a seat)</button>
    </div>`;

  const footerHtml =
    tab === 'SOLO'
      ? `
          ${inOnlineSession ? `<button type="button" class="btn btn-danger" data-leave-online>Leave Room</button>` : ''}
          ${hasActive || inOnlineSession ? `<button type="button" class="btn btn-ghost" data-close-modal>Return to ${hasActive ? 'Game' : 'Lobby'}</button>` : ''}
          ${!hasActive && !inOnlineSession && hasSave ? `<button type="button" class="btn btn-teal" data-resume-save>Resume Saved Game</button>` : ''}
          <button type="button" class="btn btn-primary" data-start-game>Start New Game</button>
        `
      : `
          ${inOnlineSession ? `<button type="button" class="btn btn-danger" data-leave-online>Leave Room</button>` : ''}
          ${hasActive || inOnlineSession ? `<button type="button" class="btn btn-ghost" data-close-modal>Return to ${hasActive ? 'Game' : 'Lobby'}</button>` : ''}
        `;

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
            <p class="title-sub">Base Game · 2–4 Players · Solo &amp; Online Multiplayer</p>
          </div>

          <div class="mode-tabs" role="tablist">
            <button type="button" role="tab" aria-selected="${tab === 'SOLO'}" class="${tab === 'SOLO' ? 'is-selected' : ''}" data-menu-tab="SOLO">Solo vs. AI</button>
            <button type="button" role="tab" aria-selected="${tab === 'ONLINE'}" class="${tab === 'ONLINE' ? 'is-selected' : ''}" data-menu-tab="ONLINE">Online Multiplayer</button>
          </div>

          ${tab === 'SOLO' ? soloBodyHtml : onlineBodyHtml}
          ${
            uiState.canInstallApp
              ? `<div class="pwa-install-bar" data-testid="pwa-install-bar">
                  <span>Play fullscreen &amp; offline as an app.</span>
                  <button type="button" class="btn btn-teal btn-compact" data-install-app>Install App</button>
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
            <h2 class="modal-title">Online Room ${esc(code)}</h2>
            <span class="badge room-badge is-${esc(status)}"><span class="conn-dot"></span>${esc(statusLabels[status] || status)}</span>
          </div>
          <div class="modal-body">
            <p class="prompt-body">Connecting to room <strong>${esc(code)}</strong>…</p>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-ghost" data-leave-online>Leave Room</button>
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
        tags.push('<span class="seat-tag is-bot">AI Bot</span>');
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
              ${s.kind === 'bot' ? 'Make Human' : 'Make AI Bot'}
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
        s.kind === 'human' && !s.claimed ? `Waiting for Player ${s.index + 1}…` : s.name;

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
    ? 'Start Game'
    : `Waiting for ${openHumanCount} Player${openHumanCount === 1 ? '' : 's'}…`;

  modalEl.innerHTML = `
    <div class="modal-backdrop" data-testid="lobby-modal">
      <div class="modal-panel">
        <div class="modal-header">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <h2 class="modal-title">Online Lobby</h2>
            <span class="badge room-badge is-${esc(status)}"><span class="conn-dot"></span>${esc(statusLabels[status] || status)}</span>
          </div>
          <button type="button" class="btn btn-teal" style="min-height:36px;padding:4px 10px" data-copy-invite>Copy Invite Link</button>
        </div>

        <div class="modal-body">
          <div class="room-code-box">
            <div>
              <div class="room-code-label">Room Code</div>
              <div class="room-code-value" data-testid="lobby-room-code">${esc(code)}</div>
            </div>
            <p class="room-code-hint">Share this code or tap <strong>Copy Invite Link</strong> so friends can join on any device.</p>
          </div>

          ${
            isHost
              ? `<div class="form-field">
                  <label>Player Count</label>
                  <div class="segmented">
                    ${[2, 3, 4]
                      .map(
                        (n) =>
                          `<button type="button" class="${room.seats.length === n ? 'is-selected' : ''}" data-lobby-pc="${n}">${n} Players</button>`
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
                  <label for="input-lobby-name">Your Chieftain Name</label>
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
          <button type="button" class="btn btn-ghost" data-leave-online>Leave Room</button>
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
          <p class="prompt-body">To take your seat back, open the same invite link or tap <strong>Rejoin</strong> under Online Multiplayer.</p>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-ghost" data-close-modal>Stay</button>
          <button type="button" class="btn btn-danger" data-confirm-leave>Leave Game</button>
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

function renderPlayerModal(modalEl, view, playerId, callbacks, uiState = null) {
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
            <div class="stat-box"><div class="stat-val">${p.deeds}</div><div class="stat-lbl">Deeds (wild +1 each)</div></div>
            <div class="stat-box"><div class="stat-val">${p.clanReserve} / 12</div><div class="stat-lbl">Clans in Reserve</div></div>
            <div class="stat-box"><div class="stat-val">${p.actionCount}A · ${p.epicCount}E</div><div class="stat-lbl">Hidden Cards</div></div>
          </div>
          ${advs ? `<div><strong style="font-size:12px;color:var(--parchment-dim)">Held Advantage Cards:</strong><div class="card-grid" style="margin-top:6px">${advs}</div></div>` : ''}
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
              <li><strong>Deeds (★):</strong> Each Deed is a wild +1 toward <em>one</em> condition, counted only once.</li>
              <li><strong>Tiebreaker:</strong> Most satisfied conditions → Brenn wins → otherwise game continues.</li>
            </ul>
          </div>
          <div class="rules-section">
            <h3>Assembly Phase (6 Steps)</h3>
            <ul>
              <li>1. <strong>Assign Brenn:</strong> Chieftain of the Capital becomes Brenn (tie/empty = unchanged).</li>
              <li>2. <strong>Check Victory:</strong> Check Pretender holders, then return all Pretender tokens.</li>
              <li>3. <strong>Take Advantages:</strong> Each territory's Chieftain takes its Advantage card.</li>
              <li>4. <strong>Flock of Crows:</strong> Flip for CW (Day) or CCW (Night). If the direction changed, Gates of Tír na nÓg triggers.</li>
              <li>5. <strong>Deal Actions:</strong> 1 set aside facedown; 4 each (3–4p) or two 3-card sets (2p).</li>
              <li>6. <strong>Draft:</strong> 3–4p: Hold 1/2/3. 2p: Two 3-card drafts (Hold 1 → 2 each).</li>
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
          <strong>${esc(p.name)}</strong> ${p.id === view.winnerId ? '👑' : ''} ${p.isBrenn ? '(Brenn)' : ''}
        </span>
        <span>T:${pr.land} · C:${pr.leadership} · S:${pr.religion} · ★${pr.deeds} (Goal ${pr.threshold})</span>
      </div>`;
    })
    .join('');

  const footerBtns = isOnline
    ? `
        <button type="button" class="btn btn-ghost" data-inspect-final>Inspect Board</button>
        <button type="button" class="btn btn-ghost" data-leave-online>Leave Room</button>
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
        <button type="button" class="btn btn-ghost" data-inspect-final>Inspect Board</button>
        <button type="button" class="btn btn-primary" data-play-again>New Game</button>
      `;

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
          <button type="button" class="btn btn-primary" data-close-modal>Got It</button>
        </div>
      </div>
    </div>`;

  bindModalClose(helpEl, { onCloseModal: onClose });
}

