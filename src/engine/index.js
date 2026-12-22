/**
 * Public authoritative entry point for the Finnish rules engine (`src/engine/index.js`).
 *
 * Pure, deterministic, runtime-agnostic ES module:
 * - Zero DOM, `window`, `document`, or `localStorage` dependencies.
 * - Runs identically in Browser, Node.js, or Cloudflare Workers / Durable Objects.
 * - All mutations flow exclusively through `applyAction(state, playerId, action)`.
 */

import {
  cloneState,
  computeStateHash,
  createInitialState,
  getValidExploreHexes,
} from './gameState.js';
import { applyDraftPick, applySetupHearth, applySetupSettler, beginWinter } from './winter.js';
import { applySummerAction } from './summer.js';
import { applyStrikeResponse, applyFeudManeuver, applyFeudShelter } from './feud.js';
import { applyPendingChoice, applyReactionAction } from './interrupts.js';
import { triggerGatesOfTirNaNog } from './cardResolver.js';
import { getPlayerView, redactEvents } from './view.js';
import { evaluateWinterVictory, getLeaderColor, getPlayerVictoryProgress } from './victory.js';

export {
  computeStateHash,
  evaluateWinterVictory,
  getLeaderColor,
  getPlayerVictoryProgress,
  getPlayerView,
  getValidExploreHexes,
  redactEvents,
  triggerGatesOfTirNaNog,
};

/**
 * Creates a new authoritative Finnish GameState.
 */
export function createGame(options = {}) {
  return createInitialState(options);
}

/**
 * Authoritative pure reducer: validates and applies a plain JSON action `{ type, payload }`
 * on behalf of `playerId`. Never mutates the input `state` object.
 *
 * Returns `{ state: nextState, events }`. Throws an Error on any illegal action.
 */
export function applyAction(state, playerId, action) {
  if (!state || typeof state !== 'object') {
    throw new Error('Invalid game state.');
  }
  if (!action || typeof action !== 'object' || typeof action.type !== 'string') {
    throw new Error('Action must be a plain object with a string `type`.');
  }
  if (state.phase === 'GAME_OVER') {
    throw new Error('The game is already over.');
  }
  if (!state.pending) {
    throw new Error('Game has no pending decision.');
  }
  if (typeof playerId !== 'string' || !state.players.some((p) => p.id === playerId)) {
    throw new Error(`Unknown playerId: ${playerId}`);
  }
  // The Action Card Draft is simultaneous: anyone who has not picked this step may pick now
  const isSimultaneousDraftPick =
    state.pending.kind === 'DRAFT' &&
    action.type === 'DRAFT_PICK' &&
    state.draft &&
    !(state.draft.picked || []).includes(playerId);
  if (state.pending.playerId !== playerId && !isSimultaneousDraftPick) {
    throw new Error(
      `Out-of-turn action: expected ${state.pending.playerId} (${state.pending.kind}), got ${playerId}.`
    );
  }

  assertWholeNumberCounts(action.payload);

  // Deep clone so failed validation NEVER leaves partial mutations
  const next = cloneState(state);
  const events = [];
  const payload = action.payload || {};

  switch (next.pending.kind) {
    case 'SETUP_HEARTH':
      if (action.type !== 'SETUP_HEARTH') {
        throw new Error(`Expected SETUP_HEARTH, got ${action.type}.`);
      }
      applySetupHearth(next, playerId, payload, events);
      break;

    case 'SETUP_SETTLER':
      if (action.type !== 'SETUP_SETTLER') {
        throw new Error(`Expected SETUP_SETTLER, got ${action.type}.`);
      }
      applySetupSettler(next, playerId, payload, events);
      break;

    case 'DRAFT':
      if (action.type !== 'DRAFT_PICK') {
        throw new Error(`Expected DRAFT_PICK, got ${action.type}.`);
      }
      applyDraftPick(next, playerId, payload, events);
      break;

    case 'SUMMER_TURN':
      applySummerAction(next, playerId, action, events);
      break;

    case 'FEUD_SHELTER':
      if (action.type !== 'FEUD_SHELTER') {
        throw new Error(`Expected FEUD_SHELTER, got ${action.type}.`);
      }
      applyFeudShelter(next, playerId, payload, events);
      break;

    case 'FEUD_MANEUVER':
      applyFeudManeuver(next, playerId, action, events);
      break;

    case 'STRIKE_RESPONSE':
      if (action.type !== 'STRIKE_RESPONSE') {
        throw new Error(`Expected STRIKE_RESPONSE, got ${action.type}.`);
      }
      applyStrikeResponse(next, playerId, payload, events);
      break;

    case 'REACTION':
      if (action.type !== 'REACT') {
        throw new Error(`Expected REACT, got ${action.type}.`);
      }
      applyReactionAction(next, playerId, payload, events);
      break;

    case 'CHOICE':
      if (action.type !== 'RESOLVE_CHOICE') {
        throw new Error(`Expected RESOLVE_CHOICE, got ${action.type}.`);
      }
      applyPendingChoice(next, playerId, payload, events);
      break;

    default:
      throw new Error(`Cannot act during pending state: ${next.pending.kind}`);
  }

  return { state: next, events };
}

const COUNT_KEYS = new Set(['amount', 'count']);

/**
 * Rejects any `amount` / `count` field (at any depth, e.g. `moves[].amount`) that is not a
 * non-negative whole number. Settlers are indivisible: fractional amounts would let a client
 * "move" 0.001 of a settler to gain presence for free.
 */
function assertWholeNumberCounts(value, depth = 0) {
  if (depth > 4 || value === null || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) assertWholeNumberCounts(item, depth + 1);
    return;
  }
  for (const [key, v] of Object.entries(value)) {
    if (COUNT_KEYS.has(key) && v !== undefined && v !== null) {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) {
        throw new Error(`Invalid ${key}: must be a whole number of 0 or more (got ${JSON.stringify(v)}).`);
      }
    } else if (typeof v === 'object') {
      assertWholeNumberCounts(v, depth + 1);
    }
  }
}

/**
 * Non-throwing validation wrapper for checking whether an action is legal.
 */
export function validateAction(state, playerId, action) {
  try {
    applyAction(state, playerId, action);
    return { valid: true, reason: null };
  } catch (err) {
    return { valid: false, reason: err.message };
  }
}

/**
 * Helper to verify that a GameState satisfies all physical Finnish component invariants.
 */
export function checkStateInvariants(state) {
  const errors = [];
  if (state.hillfortsRemaining < 0 || state.hillfortsRemaining > 10) {
    errors.push(`hillfortsRemaining out of bounds: ${state.hillfortsRemaining}`);
  }
  if (state.grovesRemaining < 0 || state.grovesRemaining > 10) {
    errors.push(`grovesRemaining out of bounds: ${state.grovesRemaining}`);
  }
  if (state.versesRemaining < 0 || state.versesRemaining > 8) {
    errors.push(`versesRemaining out of bounds: ${state.versesRemaining}`);
  }

  let boardHillforts = 0;
  let boardGroves = 0;
  const settlersByColor = {};
  for (const t of Object.values(state.territories)) {
    boardHillforts += (t.hillforts || 0) + (t.hasHearth ? 1 : 0);
    boardGroves += t.groves || 0;
    for (const [color, cnt] of Object.entries(t.settlers || {})) {
      if (!Number.isInteger(cnt) || cnt < 0) errors.push(`Invalid settler count ${cnt} in ${t.id}`);
      settlersByColor[color] = (settlersByColor[color] || 0) + cnt;
    }
  }
  if (boardHillforts + state.hillfortsRemaining !== 10) {
    errors.push(`Hillfort conservation violated: board=${boardHillforts}, rem=${state.hillfortsRemaining}`);
  }
  if (boardGroves + state.grovesRemaining !== 10) {
    errors.push(`Sacred Grove conservation violated: board=${boardGroves}, rem=${state.grovesRemaining}`);
  }

  let totalVerses = state.versesRemaining;
  for (const p of state.players) {
    totalVerses += p.verses;
    const rescue =
      state.feud && state.feud.rescueColor === p.color ? state.feud.rescueCount : 0;
    const totalSettlers = (settlersByColor[p.color] || 0) + p.settlerReserve + rescue;
    if (totalSettlers !== 12) {
      errors.push(`Player ${p.id} settler conservation violated: total=${totalSettlers}`);
    }
    if (p.settlerReserve < 0 || p.settlerReserve > 12) {
      errors.push(`Player ${p.id} settlerReserve out of bounds: ${p.settlerReserve}`);
    }
  }
  if (totalVerses !== 8) {
    errors.push(`Verse conservation violated: total=${totalVerses}`);
  }

  // Check duplicate cards across all zones
  const seenCards = new Set();
  const track = (cid, zone) => {
    if (!cid) return;
    if (seenCards.has(cid)) errors.push(`Duplicate card ${cid} found in ${zone}`);
    seenCards.add(cid);
  };
  for (const p of state.players) {
    for (const c of p.hand) track(c, `hand:${p.id}`);
  }
  for (const c of state.actionDiscard) track(c, 'actionDiscard');
  track(state.setAsideActionCard, 'setAsideActionCard');
  for (const c of state.songDeck) track(c, 'songDeck');
  for (const c of state.songDiscard) track(c, 'songDiscard');
  for (const c of state.availableHomesteads) track(c, 'availableHomesteads');
  for (const c of state.playedHomesteads) track(c, 'playedHomesteads');
  if (state.draft) {
    for (const p of state.players) {
      for (const c of state.draft.hands[p.id] || []) track(c, `draft.hands:${p.id}`);
      for (const c of state.draft.held[p.id] || []) track(c, `draft.held:${p.id}`);
      for (const c of state.draft.accumulated[p.id] || []) track(c, `draft.acc:${p.id}`);
    }
    for (const c of state.draft.leftoverDeck || []) track(c, 'draft.leftover');
  }
  if (state.pendingChoice && state.pendingChoice.cards) {
    for (const c of state.pendingChoice.cards) track(c, 'pendingChoice.cards');
  }
  if (state.reaction && state.reaction.trigger === 'COUNTER_PLAY' && state.reaction.subjectCardId) {
    track(state.reaction.subjectCardId, 'reaction.subjectCardId');
  }

  return errors;
}

export { beginWinter };
