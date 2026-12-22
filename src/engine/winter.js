/**
 * Setup completion & exact 6-step Winter Phase + Action Card Draft (2p, 3p, 4p).
 *
 * Exact 6-step Winter order:
 * 1. Assign Elder (Hearth Leader; unchanged if tied or empty)
 * 2. Check for Victory (Seeker holders only; each Verse is a wild +1 toward one condition;
 *    tiebreaker: most conditions -> Elder -> game continues; return all Seeker tokens)
 * 3. Take Homestead Cards (each territory's Leader takes its Homestead card; unclaimed stay on table)
 * 4. Flip Cranes (sets CW/CCW direction; if it changed and River of Tuonela is in play, trigger it!)
 * 5. Deal Action Cards (13 for 2–3p, 17 for 4p; set 1 aside facedown; deal 4 each in 3–4p or 3 each in 2p)
 * 6. Action Card Draft:
 *    - 3–4p: Hold 1 / pass 3 -> Hold 2 / pass 2 -> Hold 3 / pass 1
 *    - 2p: Two separate 3-card drafts (each: hold 1 / pass 2 -> hold 2 / pass 1; repeat with a second set of 3 -> 6 cards total)
 */

import { CARD_TYPE, getActionDeckIds, getCardDef } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';
import { nextInt, shuffleInPlace } from './prng.js';
import {
  addLog,
  getPlayer,
  getPlayerIndex,
  getTerritory,
  getTerritoryByDef,
  getTurnOrderIds,
  nextSeatIndex,
  placeSettlers,
  pushEvent,
  removeCardFromHand,
} from './gameState.js';
import { evaluateWinterVictory, getLeaderColor } from './victory.js';
import { openReactionWindow } from './interrupts.js';
import { triggerGatesOfTirNaNog } from './cardResolver.js';

// ---------------------------------------------------------------------------
// Setup Phase Handlers (Hearth + Starting Settlers)
// ---------------------------------------------------------------------------

export function applySetupHearth(state, playerId, payload = {}, events = null) {
  if (state.phase !== 'SETUP_HEARTH' || state.pending?.kind !== 'SETUP_HEARTH') {
    throw new Error('Not currently choosing the First Hearth.');
  }
  if (state.pending.playerId !== playerId) {
    throw new Error(`Only the Elder (${state.pending.playerId}) may place the First Hearth.`);
  }
  const territory = getTerritory(state, payload.territoryId);
  if (!territory) {
    throw new Error('Must choose a valid starting territory for the First Hearth.');
  }
  const def = getTerritoryDef(territory.defId);
  if (def && !def.canBuildHillfort) {
    throw new Error('The First Hearth cannot be placed in the Mire.');
  }

  territory.hasHearth = true;
  state.hearthTerritoryId = territory.id;
  state.hillfortsRemaining -= 1; // Hearth is 1 of the 10 Hillforts

  if (state.grovesRemaining > 0) {
    territory.groves += 1;
    state.grovesRemaining -= 1;
  }

  const elder = getPlayer(state, playerId);
  addLog(state, 'SETUP', `${elder.name} established the First Hearth (+1 Sacred Grove) in ${def.name}.`);
  pushEvent(events, 'HEARTH_PLACED', { playerId, territoryId: territory.id });

  // Move to Starting Settlers placement (2 rounds of 1 settler each in Cranes order)
  state.phase = 'SETUP_SETTLERS';
  state.setup = {
    settlerRound: 0,
    turnOrder: getTurnOrderIds(state, state.elderIndex),
    cursor: 0,
  };
  state.pending = {
    kind: 'SETUP_SETTLER',
    playerId: state.setup.turnOrder[0],
  };
}

export function applySetupSettler(state, playerId, payload = {}, events = null) {
  if (state.phase !== 'SETUP_SETTLERS' || state.pending?.kind !== 'SETUP_SETTLER') {
    throw new Error('Not currently placing starting settlers.');
  }
  if (state.pending.playerId !== playerId) {
    throw new Error(`It is not ${playerId}'s turn to place a starting settler.`);
  }
  const territory = getTerritory(state, payload.territoryId);
  if (!territory) {
    throw new Error('Must choose a valid territory to place a starting settler.');
  }
  const player = getPlayer(state, playerId);
  placeSettlers(state, player, territory, 1, events);

  state.setup.cursor += 1;
  if (state.setup.cursor >= state.setup.turnOrder.length) {
    state.setup.cursor = 0;
    state.setup.settlerRound += 1;
  }

  if (state.setup.settlerRound >= 2) {
    state.setup = null;
    beginWinter(state, events);
    return;
  }

  state.pending = {
    kind: 'SETUP_SETTLER',
    playerId: state.setup.turnOrder[state.setup.cursor],
  };
}

// ---------------------------------------------------------------------------
// 6-Step Winter Phase
// ---------------------------------------------------------------------------

export function beginWinter(state, events = null) {
  state.phase = 'WINTER_DRAFT';
  state.consecutivePasses = 0;
  state.elderHasOpened = false;
  state.lastSummerPlay = null;
  for (const p of state.players) {
    p.hasPassed = false;
    p.revealedInfo = [];
  }

  addLog(state, 'PHASE', `— Round ${state.round}: Winter Phase —`);
  pushEvent(events, 'WINTER_STARTED', { round: state.round });

  // Step 1: Assign Elder
  step1AssignElder(state, events);

  // Step 2: Check for Victory
  if (step2CheckForVictory(state, events)) {
    return;
  }

  // Step 3: Take Homestead Cards
  step3TakeHomesteadCards(state, events);

  // Step 4: Flip Cranes (and trigger River of Tuonela if the direction changed)
  const pausedForTirNaNog = step4FlipCranes(state, events);
  if (pausedForTirNaNog) {
    return;
  }

  continueWinterAfterCranes(state, events);
}

export function continueWinterAfterCranes(state, events = null) {
  // Step 5 & 6: Deal Action Cards & Start Draft
  step5And6DealAndStartDraft(state, events);
}

function step1AssignElder(state, events) {
  const cap = getTerritory(state, state.hearthTerritoryId);
  if (!cap) return;
  const leaderColor = getLeaderColor(cap);
  if (!leaderColor) {
    addLog(state, 'WINTER', `First Hearth has no clear Leader; ${state.players[state.elderIndex].name} remains Elder.`);
    return;
  }
  const idx = state.players.findIndex((p) => p.color === leaderColor);
  if (idx >= 0 && idx !== state.elderIndex) {
    state.elderIndex = idx;
    addLog(state, 'WINTER', `${state.players[idx].name} is Leader of the First Hearth and becomes the new Elder!`);
    pushEvent(events, 'ELDER_CHANGED', { playerId: state.players[idx].id });
  } else if (idx >= 0) {
    addLog(state, 'WINTER', `${state.players[idx].name} holds the First Hearth and remains Elder.`);
  }
}

function step2CheckForVictory(state, events) {
  const result = evaluateWinterVictory(state);

  if (result.winnerId) {
    const winner = getPlayer(state, result.winnerId);
    state.winnerId = winner.id;
    state.winReason = result.reason;
    state.phase = 'GAME_OVER';
    state.pending = { kind: 'GAME_OVER', playerId: winner.id };
    addLog(state, 'VICTORY', `${winner.name} wins the Foxfire! ${result.reason}.`);
    pushEvent(events, 'GAME_OVER', { winnerId: winner.id, reason: result.reason });
    return true;
  }

  if (result.reason === 'TIED_WITHOUT_ELDER') {
    addLog(
      state,
      'WINTER',
      'Foxfire Seekers tied for victory without the Elder — nobody wins the Foxfire! The game continues.'
    );
    pushEvent(events, 'VICTORY_TIED', { contenders: result.contenders });
  }

  // Return all Seeker tokens to supply
  for (const p of state.players) {
    p.hasSeeker = false;
  }
  state.seekersRemaining = state.players.length;
  return false;
}

function step3TakeHomesteadCards(state, events) {
  // Played homesteads from last round return to the pool first
  state.playedHomesteads = [];
  state.availableHomesteads = [];

  // Strip any Homestead cards currently held by players who are no longer leader
  for (const t of Object.values(state.territories)) {
    const def = getTerritoryDef(t.defId);
    if (!def || !def.homesteadCardId) continue;
    const advId = def.homesteadCardId;
    const leaderColor = getLeaderColor(t);

    // Remove from any previous holder first
    for (const p of state.players) {
      removeCardFromHand(p, advId);
    }

    if (leaderColor) {
      const leader = state.players.find((p) => p.color === leaderColor);
      if (leader) {
        leader.hand.push(advId);
        pushEvent(events, 'HOMESTEAD_TAKEN', { playerId: leader.id, cardId: advId });
        continue;
      }
    }
    state.availableHomesteads.push(advId);
  }
}

function step4FlipCranes(state, events) {
  const previousDirection = state.direction;
  state.direction = nextInt(state, 2) === 0 ? 1 : -1;
  const label = state.direction === 1 ? 'Clockwise (North)' : 'Counterclockwise (South)';
  addLog(state, 'WINTER', `The cranes set off: ${label}.`);
  pushEvent(events, 'CRANES_FLIPPED', { direction: state.direction });

  // River of Tuonela territory effect triggers whenever turn order changes direction
  if (state.direction !== previousDirection) {
    const tir = getTerritoryByDef(state, 'territory.river_of_tuonela');
    if (tir && Object.keys(tir.settlers).length > 0) {
      triggerGatesOfTirNaNog(state, tir.id, events, null, { kind: 'WINTER_CONTINUE' });
      return true;
    }
  }
  return false;
}

function step5And6DealAndStartDraft(state, events) {
  const n = state.players.length;
  state.actionDiscard = [];

  const deck = shuffleInPlace(state, getActionDeckIds(n));
  state.setAsideActionCard = deck.shift();

  const isTwoPlayer = n === 2;
  const perHand = isTwoPlayer ? 3 : 4;
  // Prompt spec:
  // - 3–4p: Hold 1 / pass 3 -> Hold 2 / pass 2 -> Hold 3 / pass 1
  // - 2p: Two separate 3-card drafts (each: hold 1 / pass 2 -> hold 2 / pass 1, then a second set of 3)
  const keepCounts = isTwoPlayer ? [1, 2] : [1, 2, 3];
  const subDraftCount = isTwoPlayer ? 2 : 1;

  const hands = {};
  const held = {};
  const accumulated = {};
  for (const p of state.players) {
    hands[p.id] = [];
    held[p.id] = [];
    accumulated[p.id] = [];
  }

  for (let c = 0; c < perHand; c++) {
    for (const p of state.players) {
      hands[p.id].push(deck.shift());
    }
  }

  const order = getTurnOrderIds(state, state.elderIndex);
  state.draft = {
    subDraft: 0,
    subDraftCount,
    step: 0,
    keepCounts,
    hands,
    held,
    accumulated,
    leftoverDeck: deck,
    order,
    pickerCursor: 0,
    picked: [],
  };

  addLog(
    state,
    'WINTER',
    `Village cards dealt (1 set aside facedown). Beginning ${
      isTwoPlayer ? '2-player Draft (Set 1 of 2)' : 'Village Card Draft'
    }.`
  );
  pushEvent(events, 'DRAFT_STARTED', { round: state.round, subDraft: 0 });

  state.pending = { kind: 'DRAFT', playerId: nextDraftPicker(state) };
}

// ---------------------------------------------------------------------------
// Draft Pick Action
// ---------------------------------------------------------------------------

/**
 * Handles `{ type: 'DRAFT_PICK', payload: { cardIds: [...] } }` (or `{ cardId }`).
 * Players select `keepCount` cards to keep from their current draft hand and pass the rest.
 */
export function applyDraftPick(state, playerId, payload = {}, events = null) {
  const draft = state.draft;
  if (!draft || state.pending?.kind !== 'DRAFT') {
    throw new Error('Not currently in the Village Card Draft.');
  }
  draft.picked = draft.picked || [];
  if (draft.picked.includes(playerId)) {
    throw new Error(`${playerId} has already picked in this draft step.`);
  }

  const keepNeeded = draft.keepCounts[draft.step];
  const currentHand = draft.hands[playerId];
  const picked = Array.isArray(payload.cardIds)
    ? payload.cardIds
    : payload.cardId
    ? [payload.cardId]
    : [];

  if (picked.length !== keepNeeded) {
    throw new Error(`You must hold exactly ${keepNeeded} card(s) in this draft step (got ${picked.length}).`);
  }

  // Validate uniqueness & ownership in current draft hand
  const handCopy = [...currentHand];
  for (const cid of picked) {
    const idx = handCopy.indexOf(cid);
    if (idx === -1) {
      throw new Error(`Card ${cid} is not in your current draft pack.`);
    }
    handCopy.splice(idx, 1);
  }

  draft.held[playerId] = [...picked];
  draft.hands[playerId] = handCopy; // remaining cards to pass!

  pushEvent(events, 'DRAFT_PICKED', { playerId, count: picked.length });

  draft.picked.push(playerId);
  draft.pickerCursor = draft.picked.length;
  if (draft.picked.length < draft.order.length) {
    state.pending = { kind: 'DRAFT', playerId: nextDraftPicker(state) };
    return;
  }

  // All players picked for this step -> pass remaining cards in Cranes direction & combine!
  rotateDraftHands(state, events);
}

/**
 * Picks are simultaneous; `pending.playerId` just points at someone still to pick.
 * Bots are pointed at first so they never hold up the humans.
 */
function nextDraftPicker(state) {
  const draft = state.draft;
  const waiting = draft.order.filter((pid) => !draft.picked.includes(pid));
  const bot = waiting.find((pid) => state.players.find((p) => p.id === pid)?.isBot);
  return bot || waiting[0];
}

function rotateDraftHands(state, events) {
  const draft = state.draft;
  const n = state.players.length;
  const passedBySeat = [];
  for (let i = 0; i < n; i++) {
    const pid = state.players[i].id;
    passedBySeat[i] = draft.hands[pid];
  }

  const nextHands = {};
  for (let i = 0; i < n; i++) {
    const pid = state.players[i].id;
    nextHands[pid] = [];
  }

  for (let i = 0; i < n; i++) {
    const destSeat = nextSeatIndex(state, i);
    const destPid = state.players[destSeat].id;
    nextHands[destPid].push(...passedBySeat[i]);
  }

  for (const p of state.players) {
    nextHands[p.id].push(...draft.held[p.id]);
    draft.hands[p.id] = nextHands[p.id];
    draft.held[p.id] = [];
  }

  draft.step += 1;
  if (draft.step < draft.keepCounts.length) {
    draft.pickerCursor = 0;
    draft.picked = [];
    state.pending = { kind: 'DRAFT', playerId: nextDraftPicker(state) };
    return;
  }

  // Finished this sub-draft
  for (const p of state.players) {
    draft.accumulated[p.id].push(...draft.hands[p.id]);
  }

  draft.subDraft += 1;
  if (draft.subDraft < draft.subDraftCount) {
    // 2-player: deal second set of 3 cards each
    for (const p of state.players) {
      draft.hands[p.id] = [];
      draft.held[p.id] = [];
    }
    for (let c = 0; c < 3; c++) {
      for (const p of state.players) {
        draft.hands[p.id].push(draft.leftoverDeck.shift());
      }
    }
    draft.step = 0;
    draft.pickerCursor = 0;
    draft.picked = [];
    addLog(state, 'WINTER', 'Beginning 2-player Draft (Set 2 of 2).');
    pushEvent(events, 'DRAFT_STARTED', { round: state.round, subDraft: draft.subDraft });
    state.pending = { kind: 'DRAFT', playerId: nextDraftPicker(state) };
    return;
  }

  // Entire draft finished -> move accumulated Action cards into player hands
  for (const p of state.players) {
    p.hand.push(...draft.accumulated[p.id]);
  }
  state.draft = null;
  addLog(state, 'WINTER', 'Village Card Draft complete.');
  pushEvent(events, 'DRAFT_COMPLETED', { round: state.round });

  // Open DRAFT_END reaction window (The Bleeding Brush) before starting Summer
  openReactionWindow(
    state,
    {
      trigger: 'DRAFT_END',
      queue: getTurnOrderIds(state, state.elderIndex),
    },
    events
  );
}
