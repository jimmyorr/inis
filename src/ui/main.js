/**
 * Main UI Controller (`src/ui/main.js`).
 *
 * Strictly renders EXCLUSIVELY from the redacted `PlayerView` emitted by `LocalSession`.
 * Zero direct references to authoritative `GameState` or hidden opponent data.
 */

import { LocalSession } from '../controller/localSession.js';
import { OnlineSession } from '../controller/onlineSession.js';
import {
  loadLastOnlineRoom,
  loadRoomToken,
  loadSavedPlayerName,
} from '../mp/client.js';
import { normalizeRoomCode } from '../mp/protocol.js';
import { BoardController } from './boardSvg.js';
import { renderEmoteHost, renderHud, renderLogDrawer } from './hud.js';
import { renderHandDock } from './hand.js';
import {
  computeBoardHighlights,
  isImmediateSummerCard,
  renderPrompt,
} from './prompts.js';
import { renderHelpOverlay, renderModalHost } from './modals.js';
import { getCardHelpTopic, getHelpTopic, installGlobalLongPress } from './help.js';
import { installHoverTooltips } from './tooltip.js';
import {
  applyPendingUpdate,
  canPromptInstall,
  initPwa,
  setWakeLockActive,
  shouldShowIosInstallHint,
  triggerInstallPrompt,
} from './pwa.js';

const BASE_DOCUMENT_TITLE = 'Finnish';

const hudEl = document.getElementById('hud-top');
const boardViewportEl = document.getElementById('board-viewport');
const boardSvgEl = document.getElementById('board-svg');
const promptHostEl = document.getElementById('prompt-host');
const toastHostEl = document.getElementById('toast-host');
const handDockEl = document.getElementById('hand-dock');
const modalHostEl = document.getElementById('modal-host');
const helpHostEl = document.getElementById('help-host');
const tooltipHostEl = document.getElementById('tooltip-host');
const logDrawerEl = document.getElementById('log-drawer');
const logContentEl = document.getElementById('log-content');
const netBannerEl = document.getElementById('net-banner');
const updateBannerEl = document.getElementById('update-banner');
const emoteHostEl = document.getElementById('emote-host');
const boardStageEl = boardViewportEl?.closest('.board-stage') || null;

let currentView = null;
let hoverTooltips = null;

const savedName = loadSavedPlayerName();

const uiState = {
  mode: 'SOLO', // 'SOLO' | 'ONLINE'
  menuTab: 'SOLO', // 'SOLO' | 'ONLINE'
  botSpeed: '1x',
  logOpen: false,
  selectedCardId: null,
  setupTerritoryId: null,
  targeting: null,
  retreatMode: false,
  retreatToId: null,
  draftSelected: [],
  peekMapDuringDraft: false,
  dismissedVictory: false,
  modal: { type: 'MENU' },
  helpOverlay: null,
  menuPlayerCount: 3,
  menuHumanName: savedName || 'You',
  menuOnlineName: savedName || '',
  menuRoomCode: '',
  menuSeed: '',
  hasActiveGame: false,
  onlineRoom: null,
  onlineCode: null,
  onlineStatus: 'closed',
  onlineBusy: null,
  emoteMenuOpen: false,
  emoteBubbles: {},
  canInstallApp: false,
  showIosInstallHint: shouldShowIosInstallHint(),
  pwaUpdateReady: false,
};

const EMOTE_SHOW_MS = 2600;

function renderHelpOnly() {
  if (uiState.helpOverlay) hoverTooltips?.hide();
  renderHelpOverlay(helpHostEl, currentView, uiState.helpOverlay, () => {
    uiState.helpOverlay = null;
    renderHelpOnly();
  });
}

function showToast(message, isError = false, durationMs = null) {
  const el = document.createElement('div');
  el.className = `toast${isError ? ' is-error' : ''}`;
  el.textContent = message;
  toastHostEl.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, durationMs ?? (isError ? 3400 : 2200));
}

// ---------------------------------------------------------------------------
// Online: connection banner, presence changes, reactions
// ---------------------------------------------------------------------------

let netBannerTimer = 0;

/** Shows a banner over the map while an online game's connection is down, with a countdown. */
function renderNetBanner() {
  if (!netBannerEl) return;
  const status = uiState.onlineStatus;
  const show =
    uiState.mode === 'ONLINE' && Boolean(currentView) && (status === 'reconnecting' || status === 'offline' || status === 'connecting');
  clearTimeout(netBannerTimer);
  netBannerTimer = 0;
  if (!show) {
    netBannerEl.hidden = true;
    netBannerEl.innerHTML = '';
    boardStageEl?.classList.remove('has-net-banner');
    return;
  }
  let text;
  let retryBtn = true;
  if (status === 'offline') {
    text = "You're offline. The game will catch up as soon as you're back online.";
    retryBtn = false;
  } else {
    const info = onlineSession.getStatusInfo() || {};
    const secs = info.nextRetryAt ? Math.max(0, Math.ceil((info.nextRetryAt - Date.now()) / 1000)) : 0;
    text = secs > 0 ? `Connection lost. Trying again in ${secs}s…` : 'Connection lost. Reconnecting…';
    if (secs > 0) netBannerTimer = setTimeout(renderNetBanner, 500);
  }
  netBannerEl.className = `net-banner${status === 'offline' ? ' is-offline' : ''}`;
  netBannerEl.innerHTML = `
    <span class="net-banner-text">${status === 'offline' ? '' : '<span class="spinner" aria-hidden="true"></span>'}<span></span></span>
    ${retryBtn ? '<button type="button" class="btn btn-ghost btn-compact" data-net-retry>Retry now</button>' : ''}`;
  netBannerEl.querySelector('.net-banner-text > span:last-child').textContent = text;
  netBannerEl.querySelector('[data-net-retry]')?.addEventListener('click', () => onlineSession.retryNow());
  netBannerEl.hidden = false;
  boardStageEl?.classList.add('has-net-banner');
}

/** Toasts when other players drop out or come back, and when spectators arrive. */
function announcePresenceChanges(prev, next) {
  if (!prev || !next || prev.code !== next.code) return;
  if (!next.started) return;
  for (const seat of next.seats || []) {
    if (seat.index === next.mySeat) continue;
    const before = prev.seats?.[seat.index];
    if (!before || before.name !== seat.name) continue;
    const wasHuman = before.kind === 'human';
    const isHuman = seat.kind === 'human';
    if (wasHuman && isHuman && before.connected && !seat.connected) {
      showToast(`${seat.name} lost connection.`, false, 3200);
    } else if (wasHuman && isHuman && !before.connected && seat.connected) {
      showToast(`${seat.name} is back.`);
    } else if (wasHuman && !isHuman && seat.coveredByBot) {
      showToast(`The AI is now playing for ${seat.name}.`, false, 3200);
    } else if (!wasHuman && before.coveredByBot && isHuman) {
      showToast(`${seat.name} took their seat back from the AI.`, false, 3200);
    }
  }
  const prevWatchers = new Set(prev.spectators || []);
  const newcomers = (next.spectators || []).filter((n) => !prevWatchers.has(n));
  if (newcomers.length > 0 && newcomers.length <= 2) {
    showToast(`${newcomers.join(' and ')} ${newcomers.length === 1 ? 'is' : 'are'} watching.`);
  }
  if (prev.hostSeat !== next.hostSeat && next.isHost && next.mySeat !== 0) {
    showToast('The host is away, so you can use the host controls until they return.', false, 4200);
  }
}

function renderEmoteOnly() {
  renderEmoteHost(emoteHostEl, currentView, uiState, {
    onToggleEmoteMenu() {
      uiState.emoteMenuOpen = !uiState.emoteMenuOpen;
      renderEmoteOnly();
    },
    onSendEmote(emote) {
      uiState.emoteMenuOpen = false;
      renderEmoteOnly();
      if (!onlineSession.sendEmote(emote)) showToast('Not connected right now.', true);
    },
  });
}

function showEmoteBubble(seat, emote) {
  const playerId = `p${seat}`;
  const at = Date.now();
  uiState.emoteBubbles = { ...uiState.emoteBubbles, [playerId]: { emote, at } };
  renderHudOnly();
  setTimeout(() => {
    if (uiState.emoteBubbles[playerId]?.at === at) {
      const next = { ...uiState.emoteBubbles };
      delete next[playerId];
      uiState.emoteBubbles = next;
      renderHudOnly();
    }
  }, EMOTE_SHOW_MS);
}

function syncRoomUrlParam(code) {
  try {
    const url = new URL(window.location.href);
    if (code) {
      url.searchParams.set('room', code);
    } else {
      url.searchParams.delete('room');
    }
    window.history.replaceState(null, '', url.toString());
  } catch {
    // Ignore history API restrictions
  }
}

function buildInviteUrl(code) {
  const url = new URL(window.location.href);
  url.searchParams.set('room', code);
  return url.toString();
}

async function copyInviteLink() {
  const code = uiState.onlineRoom?.code || uiState.onlineCode;
  if (!code) return;
  const link = buildInviteUrl(code);
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(link);
      showToast(`Invite link copied for room ${code}!`);
      return;
    }
  } catch {
    // Fallback below
  }
  showToast(`Room code: ${code}`);
}

function updateDocumentTitle() {
  if (uiState.mode === 'ONLINE' && currentView && currentView.legal?.isMyTurn) {
    document.title = '● Your turn — Finnish';
  } else {
    document.title = BASE_DOCUMENT_TITLE;
  }
}

function pendingKey(v) {
  if (!v) return '';
  // Draft picks are simultaneous: others picking (which moves pending.playerId) must not wipe my selection
  const actor = v.pending?.kind === 'DRAFT' ? `draft-${Boolean(v.legal?.isMyTurn)}` : v.pending?.playerId;
  return `${v.gameId}:${v.phase}:${v.pending?.kind}:${actor}:${v.draft?.subDraft}:${v.draft?.step}`;
}

function handleStateUpdate(view) {
  const prevPendingKey = pendingKey(currentView);
  const nextPendingKey = pendingKey(view);

  currentView = view;
  uiState.hasActiveGame = Boolean(view);

  if (prevPendingKey !== nextPendingKey) {
    // Reset transient per-step UI selections cleanly when game advances
    uiState.targeting = null;
    uiState.setupTerritoryId = null;
    uiState.retreatMode = false;
    uiState.retreatToId = null;
    uiState.draftSelected = [];
    uiState.peekMapDuringDraft = false;
    if (!view || view.phase !== 'GAME_OVER') {
      uiState.dismissedVictory = false;
    }
  }

  updateDocumentTitle();
  renderAll();
}

const localSession = new LocalSession({
  onStateUpdate(view) {
    if (uiState.mode !== 'SOLO') return;
    handleStateUpdate(view);
  },
  onError(msg) {
    if (uiState.mode !== 'SOLO') return;
    showToast(msg, true);
  },
});

const onlineSession = new OnlineSession({
  onStateUpdate(view) {
    if (uiState.mode !== 'ONLINE') return;
    handleStateUpdate(view);
  },
  onRoomUpdate(room, status) {
    if (uiState.mode !== 'ONLINE') return;
    const prevRoom = uiState.onlineRoom;
    const prevStatus = uiState.onlineStatus;
    announcePresenceChanges(prevRoom, room);
    if (prevStatus === 'reconnecting' || prevStatus === 'offline') {
      if (status === 'connected' && room && room !== prevRoom) showToast('Reconnected.');
    }
    // Only count the connection as back once the room has answered, not on socket open
    uiState.onlineRoom = room;
    uiState.onlineStatus =
      status === 'connected' && (prevStatus === 'reconnecting' || prevStatus === 'offline') && room === prevRoom
        ? prevStatus
        : status;
    if (room?.botSpeed) {
      uiState.botSpeed = room.botSpeed;
    }
    if (room?.code) {
      uiState.onlineCode = room.code;
      syncRoomUrlParam(room.code);
    }
    renderAll();
  },
  onError(msg) {
    if (uiState.mode !== 'ONLINE') return;
    showToast(msg, true);
  },
  onNotice({ message }) {
    if (uiState.mode !== 'ONLINE' || !message) return;
    showToast(message, false, 5200);
  },
  onEmote({ seat, emote }) {
    if (uiState.mode !== 'ONLINE' || !Number.isInteger(seat)) return;
    showEmoteBubble(seat, emote);
  },
  onNotFound(code) {
    if (uiState.mode !== 'ONLINE') return;
    showToast(`Room ${code} was not found or has expired.`, true);
    leaveOnlineRoom(false);
  },
});

let session = localSession;

function leaveOnlineRoom(showNotice = true) {
  onlineSession.leaveRoom();
  uiState.mode = 'SOLO';
  session = localSession;
  uiState.onlineRoom = null;
  uiState.onlineCode = null;
  uiState.onlineStatus = 'closed';
  uiState.onlineBusy = null;
  uiState.emoteMenuOpen = false;
  uiState.emoteBubbles = {};
  currentView = localSession.getView();
  uiState.hasActiveGame = Boolean(currentView);
  uiState.modal = { type: 'MENU' };
  uiState.menuTab = 'ONLINE';
  syncRoomUrlParam(null);
  updateDocumentTitle();
  if (showNotice) showToast('Left online room.');
  renderAll();
}

/** Switches the screen to online play. Runs only once the server has confirmed the room. */
function enterOnlineMode() {
  uiState.mode = 'ONLINE';
  session = onlineSession;
  currentView = null;
  uiState.hasActiveGame = false;
  uiState.onlineRoom = null;
  uiState.onlineStatus = 'connecting';
  uiState.emoteMenuOpen = false;
  uiState.emoteBubbles = {};
}

async function createAndEnterOnlineRoom({ playerCount, humanName }) {
  if (uiState.onlineBusy) return;
  uiState.onlineBusy = 'create';
  uiState.menuOnlineName = humanName;
  uiState.menuPlayerCount = playerCount;
  renderModalsOnly();
  try {
    const code = await onlineSession.createRoom({ playerCount, humanName, beforeOpen: enterOnlineMode });
    uiState.onlineCode = code;
    uiState.modal = null;
    uiState.onlineBusy = null;
    syncRoomUrlParam(code);
    renderAll();
  } catch (err) {
    // Whatever was on screen (a solo game or another room) is still running, so leave it alone
    uiState.onlineBusy = null;
    showToast(err?.message || 'Could not create online room.', true);
    renderModalsOnly();
  }
}

async function joinAndEnterOnlineRoom({ code, humanName, serverUrl = null, skipCheck = false, spectate = false }) {
  if (uiState.onlineBusy) return;
  const cleanCode = normalizeRoomCode(code || '');
  if (!cleanCode) {
    showToast('Enter a valid room code (e.g. ABCD).', true);
    return;
  }
  uiState.onlineBusy = 'join';
  uiState.menuRoomCode = cleanCode;
  if (humanName) uiState.menuOnlineName = humanName;
  renderModalsOnly();
  try {
    await onlineSession.joinRoom({
      code: cleanCode,
      humanName: humanName || 'Player',
      serverUrl,
      skipCheck,
      spectate,
      beforeOpen: enterOnlineMode,
    });
    uiState.onlineCode = cleanCode;
    uiState.modal = null;
    uiState.onlineBusy = null;
    syncRoomUrlParam(cleanCode);
    renderAll();
  } catch (err) {
    // Whatever was on screen (a solo game or another room) is still running, so leave it alone
    uiState.onlineBusy = null;
    showToast(err?.message || 'Could not join room.', true);
    renderModalsOnly();
  }
}

const board = new BoardController(boardViewportEl, boardSvgEl, {
  getBottomInset() {
    const card = promptHostEl?.firstElementChild;
    if (!card) return 0;
    const vp = boardViewportEl.getBoundingClientRect();
    const r = card.getBoundingClientRect();
    return r.height > 0 ? Math.max(0, vp.bottom - r.top) : 0;
  },
  onTerritoryTap(territoryId) {
    handleTerritoryTap(territoryId);
  },
  onTerritoryLongPress(territoryId) {
    if (!currentView || !currentView.territories[territoryId]) return;
    uiState.helpOverlay = { kind: 'TERRITORY', territoryId };
    renderHelpOnly();
  },
  onExploreHexTap(hex) {
    handleExploreHexTap(hex);
  },
});

// Universal long-press for HUD badges, cards, draft cards, feud buttons, & player pills
installGlobalLongPress({
  onHelpTopic(topic) {
    uiState.helpOverlay = { kind: 'TOPIC', content: getHelpTopic(topic, currentView) };
    renderHelpOnly();
  },
  onHelpCard(cardId) {
    const content = getCardHelpTopic(cardId);
    if (!content) return;
    uiState.helpOverlay = { kind: 'CARD', content };
    renderHelpOnly();
  },
  onInspectPlayer(playerId) {
    if (!currentView) return;
    uiState.modal = { type: 'PLAYER', playerId };
    renderModalsOnly();
  },
});

hoverTooltips = installHoverTooltips(tooltipHostEl, {
  getView: () => currentView,
  getUiState: () => uiState,
  isBlocked: () => Boolean(uiState.helpOverlay),
});

// Wire zoom buttons & log close
document.getElementById('btn-zoom-in')?.addEventListener('click', () => board.zoomIn());
document.getElementById('btn-zoom-out')?.addEventListener('click', () => board.zoomOut());
document.getElementById('btn-zoom-fit')?.addEventListener('click', () => board.fitToBoard());

// Whenever the prompt card grows or shrinks, keep the island inside the uncovered part of the map
if (typeof ResizeObserver !== 'undefined' && promptHostEl) {
  const ro = new ResizeObserver(() => board.refitIfOverlayChanged());
  ro.observe(promptHostEl);
  ro.observe(boardViewportEl);
}
document.getElementById('btn-close-log')?.addEventListener('click', () => {
  uiState.logOpen = false;
  syncLogDrawerClass();
  renderHudOnly();
});

window.addEventListener('resize', () => {
  if (currentView) board.fitToBoard();
});

function syncLogDrawerClass() {
  if (uiState.logOpen) {
    logDrawerEl.classList.add('is-open');
    logDrawerEl.classList.remove('is-desktop-hidden');
  } else {
    logDrawerEl.classList.remove('is-open');
    if (window.innerWidth >= 960) {
      // On desktop default visible unless user closed it; keep toggled cleanly
      logDrawerEl.classList.add('is-desktop-hidden');
    }
  }
}

// Default log open on desktop, closed on mobile
uiState.logOpen = window.innerWidth >= 1024;
syncLogDrawerClass();

function handleTerritoryTap(territoryId) {
  if (!currentView) return;
  const kind = currentView.pending?.kind;
  const isMine = currentView.legal?.isMyTurn;

  // Setup or Zero-Settlers Recovery
  if (isMine && (kind === 'SETUP_HEARTH' || kind === 'SETUP_SETTLER' || (kind === 'CHOICE' && currentView.pendingChoice?.kind === 'ZERO_SETTLERS_RECOVERY'))) {
    const valid = computeBoardHighlights(currentView, uiState).validTerritoryIds;
    if (valid.includes(territoryId)) {
      uiState.setupTerritoryId = territoryId;
      renderAll();
    } else {
      showToast('Cannot select that territory here.', true);
    }
    return;
  }

  // Feud Retreat mode
  if (isMine && kind === 'FEUD_MANEUVER' && uiState.retreatMode) {
    const valid = currentView.legal.retreatTargets || [];
    if (valid.includes(territoryId)) {
      uiState.retreatToId = territoryId;
      renderAll();
    } else {
      showToast('You can only Retreat to an adjacent territory where you are Leader.', true);
    }
    return;
  }

  // Active Card Targeting mode
  if (isMine && kind === 'SUMMER_TURN' && uiState.targeting) {
    handleTargetingTerritoryTap(territoryId);
    return;
  }

  // Otherwise: touch-friendly Territory Inspector sheet!
  uiState.modal = { type: 'TERRITORY', territoryId };
  renderModalsOnly();
}

function handleExploreHexTap(hex) {
  if (!currentView || !uiState.targeting) return;
  const cid = uiState.targeting.cardId;
  if (cid === 'action.into_the_wild' || cid === 'song.the_world_egg') {
    uiState.targeting.exploreHex = hex;
    renderAll();
  }
}

function handleTargetingTerritoryTap(territoryId) {
  const tg = uiState.targeting;
  const cid = tg.cardId;
  const highlights = computeBoardHighlights(currentView, uiState);
  const me = currentView.players.find((p) => p.id === currentView.viewerId);

  if (cid === 'action.new_settlers') {
    if (!highlights.validTerritoryIds.includes(territoryId)) {
      showToast('Must pick a territory where you are present.', true);
      return;
    }
    const list = [...(tg.territoryIds || [])];
    if (list.length === 0) {
      list.push(territoryId);
    } else if (list.length === 1) {
      list.push(territoryId);
    } else {
      list.shift();
      list.push(territoryId);
    }
    tg.territoryIds = list;
    renderAll();
    return;
  }

  if (cid === 'action.muster') {
    if (!highlights.validTerritoryIds.includes(territoryId)) {
      showToast('Pick a territory adjacent to your settlers.', true);
      return;
    }
    tg.territoryId = territoryId;
    tg.conquestMoves = {};
    const destT = currentView.territories[territoryId];
    for (const adjId of destT.adjacent) {
      const a = currentView.territories[adjId];
      const mine = (a?.settlers && a.settlers[me.color]) || 0;
      if (mine > 0) {
        tg.conquestMoves[adjId] = mine > 1 ? mine - 1 : mine;
      }
    }
    renderAll();
    return;
  }

  if (
    cid === 'action.slash_and_burn' ||
    cid === 'action.ski_runner' ||
    cid === 'action.trackers' ||
    cid === 'song.the_copper_boat' ||
    cid === 'song.hiisis_elk'
  ) {
    if (!tg.fromTerritoryId) {
      if (!highlights.validTerritoryIds.includes(territoryId)) {
        showToast('Select a valid source territory first.', true);
        return;
      }
      tg.fromTerritoryId = territoryId;
      tg.toTerritoryId = null;
      const mine = (currentView.territories[territoryId]?.settlers?.[me.color]) || 1;
      tg.amount = cid === 'song.the_copper_boat' ? Math.min(3, mine) : mine > 1 ? mine - 1 : 1;
      renderAll();
      return;
    }
    // Tapping the same source resets source selection
    if (territoryId === tg.fromTerritoryId) {
      tg.fromTerritoryId = null;
      tg.toTerritoryId = null;
      renderAll();
      return;
    }
    if (!highlights.validTerritoryIds.includes(territoryId)) {
      showToast('Select a highlighted destination territory.', true);
      return;
    }
    tg.toTerritoryId = territoryId;
    renderAll();
    return;
  }

  if (cid === 'homestead.open_fields') {
    if (!highlights.validTerritoryIds.includes(territoryId)) {
      showToast('Select a territory adjacent to the Open Fields.', true);
      return;
    }
    tg.toTerritoryId = territoryId;
    renderAll();
    return;
  }

  if (!highlights.validTerritoryIds.includes(territoryId)) {
    showToast('That territory is not a legal target for this card.', true);
    return;
  }
  tg.territoryId = territoryId;
  renderAll();
}

function startPlayCard(cardId) {
  if (!currentView) return;
  uiState.selectedCardId = null;

  if (isImmediateSummerCard(cardId)) {
    session.sendAction({ type: 'PLAY_CARD', payload: { cardId } });
    return;
  }

  const me = currentView.players.find((p) => p.id === currentView.viewerId);
  const tg = { cardId };

  // Pre-populate sensible defaults for cards with fixed source or pickers
  if (cardId === 'homestead.open_fields') {
    const fields = Object.values(currentView.territories).find((t) => t.defId === 'territory.open_fields');
    if (fields) {
      tg.fromTerritoryId = fields.id;
      const mine = fields.settlers?.[me.color] || 1;
      tg.amount = mine > 1 ? mine - 1 : 1;
    }
  } else if (cardId === 'action.into_the_wild' || cardId === 'song.the_world_egg') {
    const hexes = currentView.validExploreHexes || [];
    if (hexes.length > 0) tg.exploreHex = { q: hexes[0].q, r: hexes[0].r };
  } else if (cardId === 'action.sage') {
    const disc = (currentView.actionDiscard || []).filter((c) => c !== 'action.sage');
    if (disc.length > 0) tg.pickCardId = disc[disc.length - 1];
  } else if (cardId === 'action.forge_hand') {
    const others = me.hand.filter((c) => c !== cardId);
    if (others.length > 0) tg.discardCardId = others[0];
  } else if (cardId === 'homestead.foggy_lake') {
    const acts = me.hand.filter((c) => c.startsWith('action.'));
    tg.cardIds = acts.length > 0 ? [acts[0]] : [];
  } else if (cardId === 'action.trackers' || cardId === 'homestead.pine_heath') {
    const opp = currentView.players.find((p) => p.id !== me.id);
    if (opp) tg.targetPlayerId = opp.id;
  } else if (cardId === 'action.wedding_guests') {
    tg.mode = 'REPLACE';
  }

  uiState.targeting = tg;
  renderAll();
}

function confirmTargeting() {
  if (!uiState.targeting || !currentView) return;
  const tg = uiState.targeting;
  const payload = { cardId: tg.cardId };

  if (tg.cardId === 'action.into_the_wild' || tg.cardId === 'song.the_world_egg') {
    if (tg.exploreHex) payload.exploreHex = tg.exploreHex;
  } else if (tg.cardId === 'action.new_settlers') {
    payload.territoryIds = tg.territoryIds;
  } else if (tg.cardId === 'action.muster') {
    payload.toTerritoryId = tg.territoryId;
    payload.moves = Object.entries(tg.conquestMoves || {})
      .filter(([, amt]) => amt > 0)
      .map(([fromTerritoryId, amount]) => ({ fromTerritoryId, amount }));
  } else if (
    tg.cardId === 'action.slash_and_burn' ||
    tg.cardId === 'homestead.open_fields' ||
    tg.cardId === 'song.the_copper_boat' ||
    tg.cardId === 'action.ski_runner' ||
    tg.cardId === 'song.hiisis_elk'
  ) {
    payload.fromTerritoryId = tg.fromTerritoryId;
    payload.toTerritoryId = tg.toTerritoryId;
    if (tg.amount) payload.amount = tg.amount;
  } else if (tg.cardId === 'action.sage') {
    payload.pickCardId = tg.pickCardId;
  } else if (tg.cardId === 'action.forge_hand') {
    payload.discardCardId = tg.discardCardId;
  } else if (tg.cardId === 'homestead.foggy_lake') {
    payload.cardIds = tg.cardIds;
  } else if (tg.cardId === 'action.trackers') {
    payload.targetPlayerId = tg.targetPlayerId;
    if (tg.fromTerritoryId && tg.toTerritoryId) {
      payload.fromTerritoryId = tg.fromTerritoryId;
      payload.toTerritoryId = tg.toTerritoryId;
      if (tg.amount) payload.amount = tg.amount;
    }
  } else if (tg.cardId === 'homestead.pine_heath') {
    payload.targetPlayerId = tg.targetPlayerId;
  } else if (tg.cardId === 'action.wedding_guests') {
    payload.territoryId = tg.territoryId;
    payload.mode = tg.mode || 'REPLACE';
  } else if (tg.cardId === 'song.louhi_of_the_north') {
    payload.reverseOrder = Boolean(tg.reverseOrder);
    if (tg.territoryId) payload.territoryId = tg.territoryId;
    else payload.skipFeud = true;
  } else if (tg.territoryId) {
    payload.territoryId = tg.territoryId;
  }

  const ok = session.sendAction({ type: 'PLAY_CARD', payload });
  if (ok) {
    uiState.targeting = null;
  }
}

// ---------------------------------------------------------------------------
// Render Orchestration
// ---------------------------------------------------------------------------

function renderHudOnly() {
  renderHud(hudEl, currentView, uiState, {
    getBotSpeed: () => session.getBotSpeed(),
    onChangeSpeed(speed) {
      session.setBotSpeed(speed);
      uiState.botSpeed = speed;
      renderHudOnly();
    },
    onCopyInvite() {
      copyInviteLink();
    },
    onToggleLog() {
      uiState.logOpen = !uiState.logOpen;
      syncLogDrawerClass();
      renderHudOnly();
      if (currentView) board.fitToBoard();
    },
    onOpenTable() {
      uiState.modal = { type: 'TABLE' };
      renderModalsOnly();
    },
    onOpenRules() {
      uiState.modal = { type: 'RULES' };
      renderModalsOnly();
    },
    onOpenMenu() {
      uiState.menuTab = uiState.mode === 'ONLINE' ? 'ONLINE' : 'SOLO';
      uiState.modal = { type: 'MENU' };
      renderModalsOnly();
    },
    onInspectPlayer(playerId) {
      uiState.modal = { type: 'PLAYER', playerId };
      renderModalsOnly();
    },
  });
}

function renderModalsOnly() {
  renderModalHost(modalHostEl, currentView, uiState, {
    hasSavedGame: () => localSession.hasSavedGame(),
    getLastOnlineRoom: () => loadLastOnlineRoom(),
    onUpdateMenu(patch) {
      Object.assign(uiState, patch);
      renderModalsOnly();
    },
    onCloseModal() {
      uiState.modal = null;
      renderModalsOnly();
    },
    onResumeSave() {
      if (uiState.mode === 'ONLINE') {
        onlineSession.leaveRoom();
        uiState.mode = 'SOLO';
        session = localSession;
        uiState.onlineRoom = null;
        uiState.onlineCode = null;
        uiState.onlineStatus = 'closed';
        syncRoomUrlParam(null);
      }
      if (localSession.resumeSavedGame()) {
        uiState.modal = null;
        renderAll();
      } else {
        showToast('Could not load saved game.', true);
      }
    },
    onStartNewGame(opts) {
      if (uiState.mode === 'ONLINE') {
        onlineSession.leaveRoom();
        uiState.mode = 'SOLO';
        session = localSession;
        uiState.onlineRoom = null;
        uiState.onlineCode = null;
        uiState.onlineStatus = 'closed';
        syncRoomUrlParam(null);
      }
      uiState.modal = null;
      uiState.selectedCardId = null;
      uiState.targeting = null;
      uiState.dismissedVictory = false;
      uiState.menuHumanName = opts.humanName;
      uiState.menuPlayerCount = opts.playerCount;
      localSession.newGame(opts);
    },
    onCreateOnlineRoom(opts) {
      createAndEnterOnlineRoom(opts);
    },
    onJoinOnlineRoom(opts) {
      joinAndEnterOnlineRoom(opts);
    },
    onRejoinOnlineRoom(lastRoom) {
      joinAndEnterOnlineRoom({
        code: lastRoom.code,
        humanName: lastRoom.name || uiState.menuOnlineName || 'Player',
        serverUrl: lastRoom.serverUrl || null,
      });
    },
    onLeaveOnlineRoom(confirmed = false) {
      const room = uiState.onlineRoom;
      const inGame =
        Boolean(room?.started) && room.mySeat !== null && room.seats?.[room.mySeat]?.kind === 'human' &&
        currentView && currentView.phase !== 'GAME_OVER';
      if (inGame && !confirmed) {
        uiState.modal = { type: 'CONFIRM_LEAVE' };
        renderModalsOnly();
        return;
      }
      leaveOnlineRoom(true);
    },
    onTakeSeat(seat) {
      onlineSession.takeSeat(seat);
    },
    onStandUp() {
      onlineSession.standUp();
      showToast('You gave up your seat and are now watching.');
    },
    onCopyInvite() {
      copyInviteLink();
    },
    onUpdateOnlineConfig(patch) {
      onlineSession.updateConfig(patch);
    },
    onRenameOnline(name) {
      uiState.menuOnlineName = name;
      onlineSession.rename(name);
      showToast(`Name updated to ${name}.`);
    },
    onKickSeat(seat) {
      onlineSession.kickSeat(seat);
    },
    onHandSeatToBot(seat) {
      onlineSession.handSeatToBot(seat);
      uiState.modal = null;
      renderModalsOnly();
    },
    onStartOnlineGame() {
      onlineSession.startGame();
    },
    onRematchOnline(ready = true) {
      onlineSession.rematch(ready);
    },
    onForceRematch() {
      onlineSession.forceRematch();
    },
    onReturnToLobby() {
      onlineSession.returnToLobby();
    },
    onPeekMap() {
      uiState.peekMapDuringDraft = true;
      renderAll();
    },
    onToggleDraftCard(cardId, keepCount) {
      const sel = [...uiState.draftSelected];
      const idx = sel.indexOf(cardId);
      if (idx >= 0) {
        sel.splice(idx, 1);
      } else if (sel.length < keepCount) {
        sel.push(cardId);
      } else if (keepCount === 1) {
        sel[0] = cardId;
      } else {
        showToast(`You can only hold ${keepCount} cards in this step.`);
        return;
      }
      uiState.draftSelected = sel;
      renderModalsOnly();
    },
    onConfirmDraft(cardIds) {
      uiState.draftSelected = [];
      session.sendAction({ type: 'DRAFT_PICK', payload: { cardIds } });
    },
    onSubmitAction(action) {
      session.sendAction(action);
    },
    onDismissVictory() {
      uiState.dismissedVictory = true;
      renderModalsOnly();
    },
    onOpenMenu() {
      uiState.menuTab = uiState.mode === 'ONLINE' ? 'ONLINE' : 'SOLO';
      uiState.modal = { type: 'MENU' };
      renderModalsOnly();
    },
    async onInstallApp() {
      const outcome = await triggerInstallPrompt();
      uiState.canInstallApp = canPromptInstall();
      if (outcome === 'accepted') {
        showToast('Installing Finnish…');
      }
      renderModalsOnly();
    },
  });
}

function renderUpdateBanner() {
  if (!updateBannerEl) return;
  if (!uiState.pwaUpdateReady) {
    if (!updateBannerEl.hidden) {
      updateBannerEl.hidden = true;
      updateBannerEl.innerHTML = '';
      boardStageEl?.classList.remove('has-update-banner');
    }
    return;
  }
  if (!updateBannerEl.hidden && updateBannerEl.querySelector('[data-pwa-reload]')) {
    return;
  }
  updateBannerEl.innerHTML = `
    <span>New version available.</span>
    <div style="display:flex;gap:6px;flex-shrink:0">
      <button type="button" class="btn btn-teal btn-compact" data-pwa-reload>Reload</button>
      <button type="button" class="btn btn-ghost btn-compact" data-pwa-dismiss aria-label="Dismiss update">&times;</button>
    </div>`;
  updateBannerEl.querySelector('[data-pwa-reload]')?.addEventListener('click', () => applyPendingUpdate());
  updateBannerEl.querySelector('[data-pwa-dismiss]')?.addEventListener('click', () => {
    uiState.pwaUpdateReady = false;
    renderUpdateBanner();
  });
  updateBannerEl.hidden = false;
  boardStageEl?.classList.add('has-update-banner');
}

function renderAll() {
  renderHudOnly();
  renderNetBanner();
  renderUpdateBanner();
  renderEmoteOnly();
  renderLogDrawer(logContentEl, currentView);
  setWakeLockActive(Boolean(currentView && currentView.phase !== 'GAME_OVER'));

  const highlights = computeBoardHighlights(currentView, uiState);
  board.render(currentView, highlights);

  renderPrompt(promptHostEl, currentView, uiState, {
    onSubmitAction(action) {
      session.sendAction(action);
    },
    onHandSeatToBot(seat) {
      onlineSession.handSeatToBot(seat);
    },
    onResumeDraft() {
      uiState.peekMapDuringDraft = false;
      renderAll();
    },
    onClaimSeeker() {
      session.sendAction({ type: 'CLAIM_SEEKER', payload: {} });
    },
    onPassTurn() {
      session.sendAction({ type: 'PASS', payload: {} });
    },
    onStartRetreatMode(defaultDest) {
      uiState.retreatMode = true;
      uiState.retreatToId = defaultDest || null;
      renderAll();
    },
    onExitRetreatMode() {
      uiState.retreatMode = false;
      uiState.retreatToId = null;
      renderAll();
    },
    onCancelTargeting() {
      uiState.targeting = null;
      renderAll();
    },
    onConfirmTargeting() {
      confirmTargeting();
    },
    onUpdateTargeting(patch) {
      if (uiState.targeting) {
        Object.assign(uiState.targeting, patch);
        renderAll();
      }
    },
    onAdjustConquest(fromId, delta) {
      if (!uiState.targeting || !currentView) return;
      const me = currentView.players.find((p) => p.id === currentView.viewerId);
      const max = currentView.territories[fromId]?.settlers?.[me.color] || 0;
      const cur = uiState.targeting.conquestMoves?.[fromId] ?? max;
      uiState.targeting.conquestMoves = {
        ...(uiState.targeting.conquestMoves || {}),
        [fromId]: Math.max(0, Math.min(max, cur + delta)),
      };
      renderAll();
    },
    onAdjustMoveAmount(delta) {
      if (!uiState.targeting || !currentView) return;
      const me = currentView.players.find((p) => p.id === currentView.viewerId);
      const fromT = currentView.territories[uiState.targeting.fromTerritoryId];
      const maxRaw = fromT?.settlers?.[me.color] || 1;
      const maxMove = uiState.targeting.cardId === 'song.the_copper_boat' ? Math.min(3, maxRaw) : maxRaw;
      const cur = uiState.targeting.amount || 1;
      uiState.targeting.amount = Math.max(1, Math.min(maxMove, cur + delta));
      renderAll();
    },
  });
  // The prompt card covers the bottom of the map: keep the island in the visible part
  board.refitIfOverlayChanged();

  renderHandDock(handDockEl, currentView, uiState, {
    onSelectCard(cid) {
      uiState.selectedCardId = cid;
      renderAll();
    },
    onStartPlayCard(cid) {
      startPlayCard(cid);
    },
    onClaimSeeker() {
      session.sendAction({ type: 'CLAIM_SEEKER', payload: {} });
    },
    onPassTurn() {
      session.sendAction({ type: 'PASS', payload: {} });
    },
  });

  renderModalsOnly();
  renderHelpOnly();
  hoverTooltips?.sync();
}

// Prevent accidental browser image/SVG drag ghosting for native-app feel
document.addEventListener('dragstart', (e) => {
  if (e.target?.closest?.('#app')) e.preventDefault();
});

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (uiState.helpOverlay) {
      uiState.helpOverlay = null;
      renderHelpOnly();
    } else if (uiState.modal && (uiState.hasActiveGame || uiState.mode === 'ONLINE')) {
      uiState.modal = null;
      renderModalsOnly();
    } else if (uiState.logOpen && window.innerWidth < 960) {
      uiState.logOpen = false;
      syncLogDrawerClass();
      renderHudOnly();
    }
  }
});

// Initialize PWA: offline Service Worker, update prompt, install CTA, Wake Lock
initPwa({
  onInstallChange(canInstall) {
    uiState.canInstallApp = canInstall;
    if (uiState.modal?.type === 'MENU' || !currentView) {
      renderModalsOnly();
    }
  },
  onUpdateReady() {
    uiState.pwaUpdateReady = true;
    renderUpdateBanner();
  },
  onInstalled() {
    uiState.canInstallApp = false;
    uiState.showIosInstallHint = false;
    showToast('Finnish installed — launch anytime from your home screen!');
    renderModalsOnly();
  },
});

// Handle shareable invite link (?room=XXXX) on startup
const initialRoomParam = normalizeRoomCode(
  new URLSearchParams(window.location.search).get('room') || ''
);
if (initialRoomParam) {
  uiState.menuTab = 'ONLINE';
  uiState.menuRoomCode = initialRoomParam;
  const existingToken = loadRoomToken(initialRoomParam);
  if (existingToken) {
    // Returning player with a seat token for this room: reclaim immediately
    renderAll();
    joinAndEnterOnlineRoom({
      code: initialRoomParam,
      humanName: uiState.menuOnlineName || 'Player',
      skipCheck: true,
    });
  } else {
    renderAll();
  }
} else {
  // Initial render (shows Title / New Game screen with Resume Saved Game if present)
  renderAll();
}
