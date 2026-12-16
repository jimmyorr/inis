/**
 * Main UI Controller (`src/ui/main.js`).
 *
 * Strictly renders EXCLUSIVELY from the redacted `PlayerView` emitted by `LocalSession`.
 * Zero direct references to authoritative `GameState` or hidden opponent data.
 */

import { LocalSession } from '../controller/localSession.js';
import { BoardController } from './boardSvg.js';
import { renderHud, renderLogDrawer } from './hud.js';
import { renderHandDock } from './hand.js';
import {
  computeBoardHighlights,
  isImmediateSeasonCard,
  renderPrompt,
} from './prompts.js';
import { renderHelpOverlay, renderModalHost } from './modals.js';
import { getCardHelpTopic, getHelpTopic, installGlobalLongPress } from './help.js';

const hudEl = document.getElementById('hud-top');
const boardViewportEl = document.getElementById('board-viewport');
const boardSvgEl = document.getElementById('board-svg');
const promptHostEl = document.getElementById('prompt-host');
const toastHostEl = document.getElementById('toast-host');
const handDockEl = document.getElementById('hand-dock');
const modalHostEl = document.getElementById('modal-host');
const helpHostEl = document.getElementById('help-host');
const logDrawerEl = document.getElementById('log-drawer');
const logContentEl = document.getElementById('log-content');

let currentView = null;

const uiState = {
  botSpeed: '1x',
  logOpen: false,
  selectedCardId: null,
  setupTerritoryId: null,
  targeting: null,
  withdrawMode: false,
  withdrawToId: null,
  draftSelected: [],
  peekMapDuringDraft: false,
  dismissedVictory: false,
  modal: { type: 'MENU' },
  helpOverlay: null,
  menuPlayerCount: 3,
  menuHumanName: 'You',
  menuSeed: '',
  hasActiveGame: false,
};

function renderHelpOnly() {
  renderHelpOverlay(helpHostEl, currentView, uiState.helpOverlay, () => {
    uiState.helpOverlay = null;
    renderHelpOnly();
  });
}

function showToast(message, isError = false) {
  const el = document.createElement('div');
  el.className = `toast${isError ? ' is-error' : ''}`;
  el.textContent = message;
  toastHostEl.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, isError ? 3400 : 2200);
}

const session = new LocalSession({
  onStateUpdate(view) {
    const prevPendingKey = currentView
      ? `${currentView.phase}:${currentView.pending?.kind}:${currentView.pending?.playerId}:${currentView.draft?.subDraft}:${currentView.draft?.step}`
      : '';
    const nextPendingKey = view
      ? `${view.phase}:${view.pending?.kind}:${view.pending?.playerId}:${view.draft?.subDraft}:${view.draft?.step}`
      : '';

    currentView = view;
    uiState.hasActiveGame = Boolean(view);

    if (prevPendingKey !== nextPendingKey) {
      // Reset transient per-step UI selections cleanly when game advances
      uiState.targeting = null;
      uiState.setupTerritoryId = null;
      uiState.withdrawMode = false;
      uiState.withdrawToId = null;
      uiState.draftSelected = [];
      uiState.peekMapDuringDraft = false;
      if (view.phase !== 'GAME_OVER') {
        uiState.dismissedVictory = false;
      }
    }

    renderAll();
  },
  onError(msg) {
    showToast(msg, true);
  },
});

const board = new BoardController(boardViewportEl, boardSvgEl, {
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

// Universal long-press for HUD badges, cards, draft cards, clash buttons, & player pills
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

// Wire zoom buttons & log close
document.getElementById('btn-zoom-in')?.addEventListener('click', () => board.zoomIn());
document.getElementById('btn-zoom-out')?.addEventListener('click', () => board.zoomOut());
document.getElementById('btn-zoom-fit')?.addEventListener('click', () => board.fitToBoard());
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

  // Setup or Zero-Clans Recovery
  if (isMine && (kind === 'SETUP_CAPITAL' || kind === 'SETUP_CLAN' || (kind === 'CHOICE' && currentView.pendingChoice?.kind === 'ZERO_CLANS_RECOVERY'))) {
    const valid = computeBoardHighlights(currentView, uiState).validTerritoryIds;
    if (valid.includes(territoryId)) {
      uiState.setupTerritoryId = territoryId;
      renderAll();
    } else {
      showToast('Cannot select that territory here.', true);
    }
    return;
  }

  // Clash Withdraw mode
  if (isMine && kind === 'CLASH_MANEUVER' && uiState.withdrawMode) {
    const valid = currentView.legal.withdrawTargets || [];
    if (valid.includes(territoryId)) {
      uiState.withdrawToId = territoryId;
      renderAll();
    } else {
      showToast('You can only Withdraw to an adjacent territory where you are Chieftain.', true);
    }
    return;
  }

  // Active Card Targeting mode
  if (isMine && kind === 'SEASON_TURN' && uiState.targeting) {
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
  if (cid === 'action.exploration' || cid === 'epic.tailtus_land') {
    uiState.targeting.exploreHex = hex;
    renderAll();
  }
}

function handleTargetingTerritoryTap(territoryId) {
  const tg = uiState.targeting;
  const cid = tg.cardId;
  const highlights = computeBoardHighlights(currentView, uiState);
  const me = currentView.players.find((p) => p.id === currentView.viewerId);

  if (cid === 'action.new_clans') {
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

  if (cid === 'action.conquest') {
    if (!highlights.validTerritoryIds.includes(territoryId)) {
      showToast('Pick a territory adjacent to your clans.', true);
      return;
    }
    tg.territoryId = territoryId;
    tg.conquestMoves = {};
    const destT = currentView.territories[territoryId];
    for (const adjId of destT.adjacent) {
      const a = currentView.territories[adjId];
      const mine = (a?.clans && a.clans[me.color]) || 0;
      if (mine > 0) {
        tg.conquestMoves[adjId] = mine > 1 ? mine - 1 : mine;
      }
    }
    renderAll();
    return;
  }

  if (
    cid === 'action.migration' ||
    cid === 'action.emissaries' ||
    cid === 'action.scouts_spies' ||
    cid === 'epic.manannans_horses' ||
    cid === 'epic.breas_tyranny'
  ) {
    if (!tg.fromTerritoryId) {
      if (!highlights.validTerritoryIds.includes(territoryId)) {
        showToast('Select a valid source territory first.', true);
        return;
      }
      tg.fromTerritoryId = territoryId;
      tg.toTerritoryId = null;
      const mine = (currentView.territories[territoryId]?.clans?.[me.color]) || 1;
      tg.amount = cid === 'epic.manannans_horses' ? Math.min(3, mine) : mine > 1 ? mine - 1 : 1;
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

  if (cid === 'advantage.plains') {
    if (!highlights.validTerritoryIds.includes(territoryId)) {
      showToast('Select a territory adjacent to the Plains.', true);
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

  if (isImmediateSeasonCard(cardId)) {
    session.sendAction({ type: 'PLAY_CARD', payload: { cardId } });
    return;
  }

  const me = currentView.players.find((p) => p.id === currentView.viewerId);
  const tg = { cardId };

  // Pre-populate sensible defaults for cards with fixed source or pickers
  if (cardId === 'advantage.plains') {
    const plains = Object.values(currentView.territories).find((t) => t.defId === 'territory.plains');
    if (plains) {
      tg.fromTerritoryId = plains.id;
      const mine = plains.clans?.[me.color] || 1;
      tg.amount = mine > 1 ? mine - 1 : 1;
    }
  } else if (cardId === 'action.exploration' || cardId === 'epic.tailtus_land') {
    const hexes = currentView.validExploreHexes || [];
    if (hexes.length > 0) tg.exploreHex = { q: hexes[0].q, r: hexes[0].r };
  } else if (cardId === 'action.druid') {
    const disc = (currentView.actionDiscard || []).filter((c) => c !== 'action.druid');
    if (disc.length > 0) tg.pickCardId = disc[disc.length - 1];
  } else if (cardId === 'action.master_craftsman') {
    const others = me.hand.filter((c) => c !== cardId);
    if (others.length > 0) tg.discardCardId = others[0];
  } else if (cardId === 'advantage.misty_lands') {
    const acts = me.hand.filter((c) => c.startsWith('action.'));
    tg.cardIds = acts.length > 0 ? [acts[0]] : [];
  } else if (cardId === 'action.scouts_spies' || cardId === 'advantage.moor') {
    const opp = currentView.players.find((p) => p.id !== me.id);
    if (opp) tg.targetPlayerId = opp.id;
  } else if (cardId === 'action.new_alliance') {
    tg.mode = 'REPLACE';
  }

  uiState.targeting = tg;
  renderAll();
}

function confirmTargeting() {
  if (!uiState.targeting || !currentView) return;
  const tg = uiState.targeting;
  const payload = { cardId: tg.cardId };

  if (tg.cardId === 'action.exploration' || tg.cardId === 'epic.tailtus_land') {
    if (tg.exploreHex) payload.exploreHex = tg.exploreHex;
  } else if (tg.cardId === 'action.new_clans') {
    payload.territoryIds = tg.territoryIds;
  } else if (tg.cardId === 'action.conquest') {
    payload.toTerritoryId = tg.territoryId;
    payload.moves = Object.entries(tg.conquestMoves || {})
      .filter(([, amt]) => amt > 0)
      .map(([fromTerritoryId, amount]) => ({ fromTerritoryId, amount }));
  } else if (
    tg.cardId === 'action.migration' ||
    tg.cardId === 'advantage.plains' ||
    tg.cardId === 'epic.manannans_horses' ||
    tg.cardId === 'action.emissaries' ||
    tg.cardId === 'epic.breas_tyranny'
  ) {
    payload.fromTerritoryId = tg.fromTerritoryId;
    payload.toTerritoryId = tg.toTerritoryId;
    if (tg.amount) payload.amount = tg.amount;
  } else if (tg.cardId === 'action.druid') {
    payload.pickCardId = tg.pickCardId;
  } else if (tg.cardId === 'action.master_craftsman') {
    payload.discardCardId = tg.discardCardId;
  } else if (tg.cardId === 'advantage.misty_lands') {
    payload.cardIds = tg.cardIds;
  } else if (tg.cardId === 'action.scouts_spies') {
    payload.targetPlayerId = tg.targetPlayerId;
    if (tg.fromTerritoryId && tg.toTerritoryId) {
      payload.fromTerritoryId = tg.fromTerritoryId;
      payload.toTerritoryId = tg.toTerritoryId;
      if (tg.amount) payload.amount = tg.amount;
    }
  } else if (tg.cardId === 'advantage.moor') {
    payload.targetPlayerId = tg.targetPlayerId;
  } else if (tg.cardId === 'action.new_alliance') {
    payload.territoryId = tg.territoryId;
    payload.mode = tg.mode || 'REPLACE';
  } else if (tg.cardId === 'epic.the_morrigan') {
    payload.reverseOrder = Boolean(tg.reverseOrder);
    if (tg.territoryId) payload.territoryId = tg.territoryId;
    else payload.skipClash = true;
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
    hasSavedGame: () => session.hasSavedGame(),
    onUpdateMenu(patch) {
      Object.assign(uiState, patch);
      renderModalsOnly();
    },
    onCloseModal() {
      uiState.modal = null;
      renderModalsOnly();
    },
    onResumeSave() {
      if (session.resumeSavedGame()) {
        uiState.modal = null;
        renderAll();
      } else {
        showToast('Could not load saved game.', true);
      }
    },
    onStartNewGame(opts) {
      uiState.modal = null;
      uiState.selectedCardId = null;
      uiState.targeting = null;
      uiState.dismissedVictory = false;
      uiState.menuHumanName = opts.humanName;
      uiState.menuPlayerCount = opts.playerCount;
      session.newGame(opts);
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
      uiState.modal = { type: 'MENU' };
      renderModalsOnly();
    },
  });
}

function renderAll() {
  renderHudOnly();
  renderLogDrawer(logContentEl, currentView);

  const highlights = computeBoardHighlights(currentView, uiState);
  board.render(currentView, highlights);

  renderPrompt(promptHostEl, currentView, uiState, {
    onSubmitAction(action) {
      session.sendAction(action);
    },
    onResumeDraft() {
      uiState.peekMapDuringDraft = false;
      renderAll();
    },
    onClaimPretender() {
      session.sendAction({ type: 'CLAIM_PRETENDER', payload: {} });
    },
    onPassTurn() {
      session.sendAction({ type: 'PASS', payload: {} });
    },
    onStartWithdrawMode(defaultDest) {
      uiState.withdrawMode = true;
      uiState.withdrawToId = defaultDest || null;
      renderAll();
    },
    onExitWithdrawMode() {
      uiState.withdrawMode = false;
      uiState.withdrawToId = null;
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
      const max = currentView.territories[fromId]?.clans?.[me.color] || 0;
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
      const maxRaw = fromT?.clans?.[me.color] || 1;
      const maxMove = uiState.targeting.cardId === 'epic.manannans_horses' ? Math.min(3, maxRaw) : maxRaw;
      const cur = uiState.targeting.amount || 1;
      uiState.targeting.amount = Math.max(1, Math.min(maxMove, cur + delta));
      renderAll();
    },
  });

  renderHandDock(handDockEl, currentView, uiState, {
    onSelectCard(cid) {
      uiState.selectedCardId = cid;
      renderAll();
    },
    onStartPlayCard(cid) {
      startPlayCard(cid);
    },
    onClaimPretender() {
      session.sendAction({ type: 'CLAIM_PRETENDER', payload: {} });
    },
    onPassTurn() {
      session.sendAction({ type: 'PASS', payload: {} });
    },
  });

  renderModalsOnly();
  renderHelpOnly();
}

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (uiState.helpOverlay) {
      uiState.helpOverlay = null;
      renderHelpOnly();
    } else if (uiState.modal && uiState.hasActiveGame) {
      uiState.modal = null;
      renderModalsOnly();
    }
  }
});

// Initial render (shows Title / New Game screen with Resume Saved Game if present)
renderAll();
