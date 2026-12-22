/**
 * Complete Summer card resolver for all 17 Action, 16 Homestead, and 30 Rune Song cards.
 *
 * Implements:
 * - Card Optimization Rule (resolve as much of a card's effect as legally possible).
 * - Movement batching with Fells entry tolls resolved BEFORE Feuds begin.
 * - River of Tuonela placement & trigger handling.
 * - Human-readable declaration summaries (shown during Cancel / Ukko the Thunderer counter windows).
 */

import { CARD_TYPE, getCardDef, hasSummerHalf, worstCard } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';
import { nextInt } from './prng.js';
import {
  addLog,
  buildHillfort,
  buildGrove,
  deltaSettlersIn,
  discardCardToZone,
  drawRawSongCard,
  getActionCardsInHand,
  getAdjacentTerritories,
  getSettlersIn,
  getSongCardsInHand,
  getPlayer,
  getPresentTerritories,
  getTerritory,
  getTerritoryByDef,
  getTotalHillforts,
  getTurnOrderIds,
  getValidExploreHexes,
  hasOpponentsIn,
  placeSettlers,
  placeHexTerritory,
  pushEvent,
  removeCardFromHand,
  removeSettler,
} from './gameState.js';
import { getLeaderColor } from './victory.js';
import { startFeud } from './feud.js';
import {
  continueReactionOrResume,
  drawSongWithModifiers,
  handleFellsEntry,
} from './interrupts.js';
import { finishSummerTurn } from './summer.js';
import { continueWinterAfterCranes } from './winter.js';

/**
 * Returns true if `player` is legally permitted to play `cardId` as a Summer turn action right now.
 */
export function canPlayCardAsSummer(state, player, cardId) {
  if (!player || !player.hand.includes(cardId)) return false;
  if (!hasSummerHalf(cardId)) return false;

  if (cardId === 'action.sage') {
    // Salvage CANNOT be played as your last Village card
    return getActionCardsInHand(player).length > 1;
  }
  if (cardId === 'song.maiden_of_pohjola') {
    // Requires removing 1 of your own settlers
    return Object.values(state.territories).some((t) => getSettlersIn(t, player.color) > 0);
  }
  return true;
}

/**
 * Rejects explicit targets that the card could not legally use. Without this, the resolver would
 * quietly substitute its own choice, so opponents would see one target declared and a different
 * one resolve. Omitted fields still fall back to sensible defaults.
 */
function assertExplicitTargetsLegal(state, player, cardId, payload = {}) {
  const color = player.color;
  const terr = (id, label) => {
    const t = getTerritory(state, id);
    if (!t) throw new Error(`Unknown ${label} territory: ${id}`);
    return t;
  };
  const mine = (t) => getSettlersIn(t, color) > 0;
  const fail = (msg) => {
    throw new Error(msg);
  };
  const has = (k) => payload[k] !== undefined && payload[k] !== null && payload[k] !== '';
  const opponentIds = state.players.filter((o) => o.id !== player.id).map((o) => o.id);
  const checkTargetPlayer = () => {
    if (has('targetPlayerId') && !opponentIds.includes(payload.targetPlayerId)) {
      fail('Target player must be an opponent.');
    }
  };
  const checkMovesOutOf = (from) => {
    if (Array.isArray(payload.moves)) {
      for (const mv of payload.moves) {
        if (!mv || !from.adjacent.includes(mv.toTerritoryId)) {
          fail('Each move must go to a territory adjacent to the starting territory.');
        }
      }
    }
    if (has('toTerritoryId') && !from.adjacent.includes(payload.toTerritoryId)) {
      fail('Destination must be adjacent to the starting territory.');
    }
  };
  const checkExploreHex = () => {
    if (payload.exploreHex) {
      const valid = getValidExploreHexes(state, payload.anchorTerritoryId || null);
      if (!valid.some((h) => h.q === payload.exploreHex.q && h.r === payload.exploreHex.r)) {
        fail('That spot is not a legal place for a new territory.');
      }
    }
  };

  switch (cardId) {
    case 'action.muster': {
      const toId = payload.toTerritoryId || payload.territoryId;
      if (!toId) break;
      const to = terr(toId, 'Move in destination');
      const sources = to.adjacent.map((id) => state.territories[id]).filter((a) => a && mine(a));
      if (sources.length === 0) fail('Move in destination must be adjacent to a territory where you have settlers.');
      const srcIds = sources.map((a) => a.id);
      if (has('fromTerritoryId') && !srcIds.includes(payload.fromTerritoryId)) {
        fail('Move in must move settlers from a territory adjacent to the destination.');
      }
      if (Array.isArray(payload.moves)) {
        for (const mv of payload.moves) {
          if (!mv || !srcIds.includes(mv.fromTerritoryId)) {
            fail('Move in must move settlers from territories adjacent to the destination.');
          }
        }
      }
      break;
    }
    case 'action.slash_and_burn': {
      const fromId = payload.fromTerritoryId || payload.territoryId;
      if (fromId) checkMovesOutOf(terr(fromId, 'Move out source'));
      break;
    }
    case 'homestead.open_fields': {
      const fields = getTerritoryByDef(state, 'territory.open_fields');
      if (fields) checkMovesOutOf(fields);
      break;
    }
    case 'action.wedding_guests': {
      if (has('targetColor') && payload.mode !== 'PLACE' && has('territoryId')) {
        const t = terr(payload.territoryId, 'Place or replace');
        if (payload.targetColor === color || getSettlersIn(t, payload.targetColor) < 2) {
          fail('Place or replace can only replace a settler of an opponent with 2+ settlers there.');
        }
      }
      break;
    }
    case 'action.ski_runner': {
      if (has('fromTerritoryId')) {
        const f = terr(payload.fromTerritoryId, 'Peaceful move source');
        if (!mine(f)) fail('Peaceful move must move one of your settlers.');
        if (has('toTerritoryId') && !f.adjacent.includes(payload.toTerritoryId)) {
          fail('Peaceful move must move to an adjacent territory.');
        }
      } else if (has('toTerritoryId')) {
        terr(payload.toTerritoryId, 'Peaceful move destination');
      }
      break;
    }
    case 'action.trackers': {
      checkTargetPlayer();
      if (has('fromTerritoryId')) {
        const f = terr(payload.fromTerritoryId, 'Spy and move source');
        if (!mine(f)) fail('You can only move your own settlers.');
        if (!has('toTerritoryId') || !f.adjacent.includes(payload.toTerritoryId)) {
          fail('Spy and move must move to an adjacent territory.');
        }
      }
      break;
    }
    case 'action.into_the_wild':
      checkExploreHex();
      break;
    case 'action.forge_hand':
      if (has('discardCardId') && (!player.hand.includes(payload.discardCardId) || payload.discardCardId === cardId)) {
        fail('Trade for Song must discard a card from your hand.');
      }
      break;
    case 'homestead.foggy_lake':
      if (Array.isArray(payload.cardIds)) {
        const acts = getActionCardsInHand(player);
        if (payload.cardIds.some((cid) => !acts.includes(cid))) fail('Foggy Lake can only discard your Village cards.');
      }
      break;
    case 'homestead.pine_heath':
      checkTargetPlayer();
      break;
    case 'song.the_copper_boat': {
      if (has('fromTerritoryId') && !mine(terr(payload.fromTerritoryId, "The Copper Boat source"))) {
        fail("The Copper Boat must move your own settlers.");
      }
      const toId = payload.toTerritoryId || payload.territoryId;
      if (toId) {
        terr(toId, "The Copper Boat destination");
        if (toId === payload.fromTerritoryId) fail('Destination must differ from the starting territory.');
      }
      break;
    }
    case 'song.louhis_plague': {
      if (has('territoryId')) {
        const t = terr(payload.territoryId, "Louhi’s Plague");
        if (Object.keys(t.settlers).length === 0) fail("Louhi’s Plague needs a territory with settlers.");
        if (has('targetColor') && getSettlersIn(t, payload.targetColor) <= 0) fail('That color has no settlers there.');
      }
      break;
    }
    case 'song.sampsa_sows_the_land':
      if (has('territoryId')) terr(payload.territoryId, 'Sampsa Sows the Land');
      break;
    case 'song.tapios_grove':
      if (has('territoryId')) {
        const t = terr(payload.territoryId, "Tapio’s Grove");
        if (!mine(t) || t.groves > 0) fail('Choose a territory where you are present that has no Sacred Grove.');
      }
      break;
    case 'song.the_magic_mill':
      if (has('territoryId')) {
        const t = terr(payload.territoryId, 'The Magic Mill');
        if (!mine(t) || t.groves <= 0) fail('Choose a territory where you are present that has a Sacred Grove.');
        if (has('targetColor') && (payload.targetColor === color || getSettlersIn(t, payload.targetColor) <= 0)) {
          fail('That opponent has no settlers there.');
        }
      }
      break;
    case 'song.vainamoinens_kantele':
    case 'song.maiden_of_pohjola':
      if (has('territoryId') && !mine(terr(payload.territoryId, 'target'))) {
        fail('Choose a territory where you are present.');
      }
      break;
    case 'song.louhi_of_the_north':
      if (has('territoryId') && !payload.skipFeud) {
        const t = terr(payload.territoryId, 'Louhi of the North');
        if (Object.keys(t.settlers).length < 2) fail('Louhi of the North needs a territory with 2+ players present.');
        if (has('instigatorId')) {
          const inst = getPlayer(state, payload.instigatorId);
          if (!inst || getSettlersIn(t, inst.color) <= 0) fail('The aggressor must be present there.');
        }
      }
      break;
    case 'song.the_great_oak':
      if (has('amount') && (payload.amount < 1 || payload.amount > 2)) fail('The Great Oak places 1 or 2 settlers.');
      break;
    case 'song.the_world_egg':
      checkExploreHex();
      break;
    case 'song.hiisis_elk': {
      const fromId = payload.fromTerritoryId || payload.territoryId;
      if (fromId) {
        const f = terr(fromId, "Hiisi’s Elk source");
        if (!mine(f) || !hasOpponentsIn(f, color)) fail('Choose a territory where you and an opponent are present.');
        if (has('targetColor') && (payload.targetColor === color || getSettlersIn(f, payload.targetColor) <= 0)) {
          fail('That opponent has no settlers there.');
        }
        if (has('toTerritoryId') && !f.adjacent.includes(payload.toTerritoryId)) {
          fail("Hiisi’s Elk must move the settler to an adjacent territory.");
        }
      }
      break;
    }
    default:
      break;
  }
}

/**
 * Validates explicit target fields in `payload` before opening a CounterPlay (Cancel / Ukko the Thunderer) window,
 * and returns a clear declaration summary so opponents know what is being declared.
 */
export function validateAndSummarizeDeclaration(state, player, cardId, payload = {}) {
  const def = getCardDef(cardId);
  if (!def) throw new Error(`Unknown card: ${cardId}`);
  assertExplicitTargetsLegal(state, player, cardId, payload);
  const tName = (tid) => {
    const t = getTerritory(state, tid);
    return t ? getTerritoryDef(t.defId)?.name || t.id : tid;
  };
  const pName = (pid) => getPlayer(state, pid)?.name || pid;

  switch (cardId) {
    case 'action.build_hillfort': {
      if (payload.territoryId) {
        const t = getTerritory(state, payload.territoryId);
        if (!t || getSettlersIn(t, player.color) <= 0) {
          throw new Error('Build Hillfort must target a territory where you are present.');
        }
        if (!getTerritoryDef(t.defId)?.canBuildHillfort) {
          throw new Error('Cannot build a Hillfort in the Mire.');
        }
        return `${player.name} declares Build Hillfort in ${tName(t.id)}.`;
      }
      return `${player.name} declares Build Hillfort.`;
    }
    case 'action.hallow_grove': {
      if (payload.territoryId) {
        const t = getTerritory(state, payload.territoryId);
        if (!t || getSettlersIn(t, player.color) <= 0) {
          throw new Error('Build Grove must target a territory where you are present.');
        }
        return `${player.name} declares Build Grove in ${tName(t.id)}.`;
      }
      return `${player.name} declares Build Grove.`;
    }
    case 'action.juhannus': {
      if (payload.territoryId) {
        const t = getTerritory(state, payload.territoryId);
        if (!t || getSettlersIn(t, player.color) <= 0 || t.groves <= 0) {
          throw new Error('Grove truce must target a territory where you are present with a Sacred Grove.');
        }
        return `${player.name} declares Grove truce in ${tName(t.id)}.`;
      }
      return `${player.name} declares Grove truce.`;
    }
    case 'action.muster': {
      const to = payload.toTerritoryId || payload.territoryId;
      if (to) {
        const t = getTerritory(state, to);
        if (!t) throw new Error('Invalid Move in destination territory.');
        return `${player.name} declares Move in into ${tName(t.id)}.`;
      }
      return `${player.name} declares Move in.`;
    }
    case 'action.slash_and_burn': {
      const from = payload.fromTerritoryId || payload.territoryId;
      if (from) {
        const t = getTerritory(state, from);
        if (!t || getSettlersIn(t, player.color) <= 0) {
          throw new Error('Move out must start from a territory where you have settlers.');
        }
        const destTxt = payload.toTerritoryId ? ` → ${tName(payload.toTerritoryId)}` : '';
        return `${player.name} declares Move out from ${tName(t.id)}${destTxt}.`;
      }
      return `${player.name} declares Move out.`;
    }
    case 'action.new_settlers': {
      const ids = Array.isArray(payload.territoryIds)
        ? payload.territoryIds
        : payload.territoryId
        ? [payload.territoryId]
        : [];
      for (const id of ids) {
        const t = getTerritory(state, id);
        if (!t || getSettlersIn(t, player.color) <= 0) {
          throw new Error('New settlers must place settlers in territories where you are present.');
        }
      }
      const where = ids.length ? ` in ${ids.map(tName).join(' & ')}` : '';
      return `${player.name} declares New settlers${where}.`;
    }
    case 'action.wedding_guests': {
      if (payload.territoryId) {
        const t = getTerritory(state, payload.territoryId);
        if (!t || getSettlersIn(t, player.color) <= 0) {
          throw new Error('Place or replace must target a territory where you are present.');
        }
        return `${player.name} declares Place or replace in ${tName(t.id)}.`;
      }
      return `${player.name} declares Place or replace.`;
    }
    case 'action.sage': {
      if (payload.pickCardId && !state.actionDiscard.includes(payload.pickCardId)) {
        throw new Error('Selected Salvage card is not in the Village discard pile.');
      }
      return `${player.name} declares Salvage.`;
    }
    case 'action.sword_bearer': {
      if (payload.territoryId) {
        const t = getTerritory(state, payload.territoryId);
        if (!t || getSettlersIn(t, player.color) <= 0 || !hasOpponentsIn(t, player.color)) {
          throw new Error('Provoke must target a contested territory where you are present.');
        }
        return `${player.name} declares Provoke in ${tName(t.id)}.`;
      }
      return `${player.name} declares Provoke.`;
    }
    case 'action.ski_runner': {
      if (payload.fromTerritoryId && payload.toTerritoryId) {
        const f = getTerritory(state, payload.fromTerritoryId);
        const to = getTerritory(state, payload.toTerritoryId);
        if (!f || !to || getSettlersIn(f, player.color) <= 0 || !f.adjacent.includes(to.id)) {
          throw new Error('Peaceful move must move 1 settler to an adjacent territory.');
        }
        return `${player.name} declares Peaceful move (${tName(f.id)} → ${tName(to.id)}).`;
      }
      return `${player.name} declares Peaceful move.`;
    }
    case 'action.trackers': {
      const targetTxt = payload.targetPlayerId ? ` on ${pName(payload.targetPlayerId)}` : '';
      return `${player.name} declares Spy and move${targetTxt}.`;
    }
    case 'song.the_copper_boat': {
      if (payload.fromTerritoryId && payload.toTerritoryId) {
        return `${player.name} declares The Copper Boat (${tName(payload.fromTerritoryId)} → ${tName(payload.toTerritoryId)}).`;
      }
      return `${player.name} declares The Copper Boat.`;
    }
    case 'song.louhis_plague': {
      if (payload.territoryId) {
        return `${player.name} declares Louhi’s Plague in ${tName(payload.territoryId)}.`;
      }
      return `${player.name} declares Louhi’s Plague.`;
    }
    case 'song.sampsa_sows_the_land': {
      if (payload.territoryId) {
        return `${player.name} declares Sampsa Sows the Land in ${tName(payload.territoryId)}.`;
      }
      return `${player.name} declares Sampsa Sows the Land.`;
    }
    default:
      return `${player.name} declares ${def.name}.`;
  }
}

/**
 * Resolves a Summer card after it has passed the CounterPlay window uncancelled.
 */
export function resolveSummerCardPlay(state, player, cardId, payload = {}, events = null) {
  // Discard first: many effects finish the turn themselves, and the end-of-turn reactions
  // (Ilmarinen the Smith, Rock Paintings, Trade for Song) look for the played card in the discard pile.
  discardCardToZone(state, cardId);
  state.resolvingCardId = cardId;
  const paused = executeCardEffect(state, player, cardId, payload, events);

  if (paused || state.feud || state.pendingChoice || state.reaction || state.phase === 'GAME_OVER') {
    return;
  }

  finishSummerTurn(state, events);
}

/**
 * Executes a batch of settler movements from `player`, resolving any Fells entry tolls BEFORE
 * triggering feuds in destination territories.
 */
export function startMovementBatch(state, player, moves, startFeudFlag, afterAllMoves, events = null) {
  const validMoves = moves.filter((m) => m.amount > 0 && m.fromTerritoryId !== m.toTerritoryId);
  if (validMoves.length === 0) {
    continueReactionOrResume(state, afterAllMoves, events);
    return;
  }

  const batch = {
    playerId: player.id,
    remainingMoves: validMoves,
    touchedDestinations: [],
    startFeud: startFeudFlag,
    afterAllMoves,
  };
  continueMovementBatch(state, batch, events);
}

export function continueMovementBatch(state, batch, events = null) {
  const player = getPlayer(state, batch.playerId);

  while (batch.remainingMoves.length > 0) {
    const mv = batch.remainingMoves.shift();
    const from = getTerritory(state, mv.fromTerritoryId);
    const to = getTerritory(state, mv.toTerritoryId);
    if (!from || !to || from.id === to.id) continue;

    const actual = Math.min(mv.amount, getSettlersIn(from, player.color));
    if (actual <= 0) continue;

    deltaSettlersIn(from, player.color, -actual);
    deltaSettlersIn(to, player.color, actual);
    const fromName = getTerritoryDef(from.defId)?.name || from.id;
    const toName = getTerritoryDef(to.defId)?.name || to.id;
    addLog(
      state,
      'SETTLERS',
      `${player.name} moved ${actual} settler${actual > 1 ? 's' : ''} from ${fromName} to ${toName}.`
    );
    pushEvent(events, 'SETTLERS_MOVED', {
      playerId: player.id,
      fromTerritoryId: from.id,
      toTerritoryId: to.id,
      amount: actual,
    });

    if (!batch.touchedDestinations.includes(to.id)) {
      batch.touchedDestinations.push(to.id);
    }

    // Fells entry toll MUST resolve before any feud in Fells!
    if (to.defId === 'territory.fells') {
      handleFellsEntry(
        state,
        player,
        to,
        actual,
        { kind: 'CONTINUE_MOVE_BATCH', batch },
        events
      );
      return;
    }
  }

  // All moves & Fells tolls finished -> trigger feuds if applicable
  if (batch.startFeud) {
    const feudTargets = batch.touchedDestinations.filter((tid) => {
      const t = getTerritory(state, tid);
      return t && getSettlersIn(t, player.color) > 0 && hasOpponentsIn(t, player.color);
    });
    if (feudTargets.length > 0) {
      // Start the first feud only; the others are queued on it and run one after another.
      startFeud(state, feudTargets[0], player.id, events, feudTargets.slice(1));
      return;
    }
  }

  continueReactionOrResume(state, batch.afterAllMoves, events);
}

/**
 * Louhi of the North's optional feud: start a feud in a contested territory with a chosen instigator.
 * Returns true if a feud started (flow paused), false otherwise.
 */
export function resolveLouhiFeud(state, player, payload, events = null) {
  const color = player.color;
  if (payload.skipFeud) return false;
  const contested = Object.values(state.territories).filter(
    (t) => Object.keys(t.settlers).length >= 2
  );
  const t =
    (payload.territoryId && contested.find((x) => x.id === payload.territoryId)) ||
    contested.sort(
      (a, b) =>
        (getSettlersIn(b, color) > 0 ? 1 : 0) - (getSettlersIn(a, color) > 0 ? 1 : 0) ||
        getSettlersIn(b, color) - getSettlersIn(a, color)
    )[0];
  if (!t) return false;
  const instigator =
    (payload.instigatorId &&
      getPlayer(state, payload.instigatorId) &&
      getSettlersIn(t, getPlayer(state, payload.instigatorId).color) > 0 &&
      getPlayer(state, payload.instigatorId)) ||
    (getSettlersIn(t, color) > 0 ? player : state.players.find((p) => getSettlersIn(t, p.color) > 0));
  if (instigator) {
    startFeud(state, t.id, instigator.id, events);
    return true;
  }
  return false;
}

/**
 * Triggers the River of Tuonela territory effect:
 * Each player present in River of Tuonela removes 1 settler from it and draws 1 Rune Song card (if able),
 * respecting the River of Tuonela Homestead & Hay Field Homestead Knots.
 */
export function triggerGatesOfTirNaNog(
  state,
  territoryId = null,
  events = null,
  remainingPlayerIds = null,
  afterTirNaNog = null
) {
  const territory = territoryId
    ? getTerritory(state, territoryId)
    : getTerritoryByDef(state, 'territory.river_of_tuonela');

  const finishAfter = () => {
    if (!afterTirNaNog) return;
    if (afterTirNaNog.kind === 'WINTER_CONTINUE') {
      continueWinterAfterCranes(state, events);
    } else {
      continueReactionOrResume(state, afterTirNaNog, events);
    }
  };

  if (!territory) {
    finishAfter();
    return;
  }

  let queue = remainingPlayerIds;
  if (queue === null) {
    const order = getTurnOrderIds(state, state.elderIndex);
    queue = order.filter((pid) => {
      const p = getPlayer(state, pid);
      return p && getSettlersIn(territory, p.color) > 0;
    });
    if (queue.length > 0) {
      addLog(
        state,
        'TERRITORY',
        'River of Tuonela opens! Each player present removes 1 settler and draws a Rune Song.'
      );
      pushEvent(events, 'TIR_NA_NOG_TRIGGERED', {
        territoryId: territory.id,
        playerIds: [...queue],
      });
    }
  }

  while (queue.length > 0) {
    const pid = queue.shift();
    const player = getPlayer(state, pid);
    if (!player || getSettlersIn(territory, player.color) <= 0) continue;

    removeSettler(state, territory, player.color, events);
    drawSongWithModifiers(
      state,
      player,
      {
        kind: 'CONTINUE_TIR_NA_NOG',
        territoryId: territory.id,
        remainingPlayerIds: [...queue],
        afterTirNaNog,
      },
      events,
      'RIVER_OF_TUONELA'
    );
    return;
  }

  finishAfter();
}

// ---------------------------------------------------------------------------
// Helpers for choosing default targets when payload omits optional details
// ---------------------------------------------------------------------------

function spareSettlers(territory, color) {
  const mine = getSettlersIn(territory, color);
  if (mine <= 1) return mine;
  return getLeaderColor(territory) === color || !hasOpponentsIn(territory, color)
    ? mine - 1
    : mine;
}

function destScore(territory, color) {
  const present = getSettlersIn(territory, color) > 0;
  const opp = hasOpponentsIn(territory, color);
  return (present ? 0 : 100) + (opp ? 10 : 30) + (territory.groves || 0) * 6;
}

function weakestPresent(state, color) {
  return getPresentTerritories(state, color).sort(
    (a, b) => getSettlersIn(a, color) - getSettlersIn(b, color) || a.id.localeCompare(b.id)
  )[0] || null;
}

function exploreNewTile(state, payload, events) {
  if (state.unexploredTerritories.length === 0) return null;
  const validHexes = getValidExploreHexes(state, payload.anchorTerritoryId || null);
  if (validHexes.length === 0) return null;

  let chosenHex = validHexes[0];
  if (payload.exploreHex && Number.isInteger(payload.exploreHex.q) && Number.isInteger(payload.exploreHex.r)) {
    const match = validHexes.find(
      (h) => h.q === payload.exploreHex.q && h.r === payload.exploreHex.r
    );
    if (match) chosenHex = match;
  }

  const nextDefId = state.unexploredTerritories.shift();
  const tile = placeHexTerritory(state, nextDefId, chosenHex.q, chosenHex.r);
  const def = getTerritoryDef(tile.defId);
  addLog(state, 'EXPLORE', `New territory discovered: ${def.name}!`);
  pushEvent(events, 'TERRITORY_ADDED', { territoryId: tile.id, defId: tile.defId });
  return tile;
}

/**
 * Executes a Summer card's effect. Returns `true` if the card opened an async continuation
 * (reaction window, pending choice, or movement batch).
 */
function executeCardEffect(state, player, cardId, payload, events) {
  const color = player.color;

  switch (cardId) {
    // ===================== ACTION CARDS =====================

    case 'action.kantele_player': {
      drawSongWithModifiers(state, player, { kind: 'FINISH_SUMMER_TURN' }, events);
      return true;
    }

    case 'action.build_hillfort': {
      const candidates = getPresentTerritories(state, color).filter(
        (t) => getTerritoryDef(t.defId)?.canBuildHillfort
      );
      const t =
        (payload.territoryId && candidates.find((x) => x.id === payload.territoryId)) ||
        candidates.sort((a, b) => (a.hillforts === 0 ? 0 : 1) - (b.hillforts === 0 ? 0 : 1) || b.id.localeCompare(a.id))[0];
      if (!t) return false;
      const built = buildHillfort(state, t, events);
      if (built) {
        const advId = getTerritoryDef(t.defId)?.homesteadCardId;
        if (advId && !state.playedHomesteads.includes(advId) && !player.hand.includes(advId)) {
          for (const other of state.players) removeCardFromHand(other, advId);
          const availIdx = state.availableHomesteads.indexOf(advId);
          if (availIdx >= 0) state.availableHomesteads.splice(availIdx, 1);
          player.hand.push(advId);
          addLog(
            state,
            'CARD',
            `${player.name} claimed the ${getCardDef(advId).name} Homestead card.`
          );
          pushEvent(events, 'HOMESTEAD_TAKEN', { playerId: player.id, cardId: advId });
        }
      }
      return false;
    }

    case 'action.muster': {
      const allTerritories = Object.values(state.territories);
      const reachable = allTerritories.filter((t) =>
        getAdjacentTerritories(state, t).some((a) => getSettlersIn(a, color) > 0)
      );
      const toId = payload.toTerritoryId || payload.territoryId;
      const to =
        (toId && reachable.find((t) => t.id === toId)) ||
        reachable.sort((a, b) => destScore(b, color) - destScore(a, color) || a.id.localeCompare(b.id))[0];
      if (!to) return false;

      const adjSources = getAdjacentTerritories(state, to).filter((a) => getSettlersIn(a, color) > 0);
      const moves = [];
      if (Array.isArray(payload.moves) && payload.moves.length > 0) {
        for (const mv of payload.moves) {
          const src = adjSources.find((a) => a.id === mv.fromTerritoryId);
          if (!src) continue;
          const n = Math.min(Number(mv.amount) || 0, getSettlersIn(src, color));
          if (n > 0) moves.push({ fromTerritoryId: src.id, toTerritoryId: to.id, amount: n });
        }
      } else if (payload.fromTerritoryId) {
        const src = adjSources.find((a) => a.id === payload.fromTerritoryId);
        if (src) {
          const n = payload.amount > 0 ? Math.min(Number(payload.amount), getSettlersIn(src, color)) : Math.max(1, spareSettlers(src, color));
          moves.push({ fromTerritoryId: src.id, toTerritoryId: to.id, amount: n });
        }
      } else {
        for (const src of adjSources) {
          const n = spareSettlers(src, color);
          if (n > 0) moves.push({ fromTerritoryId: src.id, toTerritoryId: to.id, amount: n });
        }
        if (moves.length === 0 && adjSources.length > 0) {
          const bestSrc = [...adjSources].sort((a, b) => getSettlersIn(b, color) - getSettlersIn(a, color))[0];
          moves.push({ fromTerritoryId: bestSrc.id, toTerritoryId: to.id, amount: 1 });
        }
      }

      if (moves.length === 0) return false;
      startMovementBatch(state, player, moves, true, { kind: 'FINISH_SUMMER_TURN' }, events);
      return true;
    }

    case 'action.talkoot': {
      for (const t of getPresentTerritories(state, color)) {
        const cits = getTotalHillforts(t);
        if (cits > 0 && player.settlerReserve > 0) {
          placeSettlers(state, player, t, cits, events);
        }
      }
      return false;
    }

    case 'action.sage': {
      const options = state.actionDiscard.filter((cid) => cid !== 'action.sage');
      if (options.length === 0) return false;
      const pick =
        (payload.pickCardId && options.includes(payload.pickCardId) && payload.pickCardId) ||
        options[options.length - 1];
      const idx = state.actionDiscard.indexOf(pick);
      if (idx >= 0) {
        state.actionDiscard.splice(idx, 1);
        player.hand.push(pick);
        // Which card was taken stays private (discarded Action cards are face down)
        addLog(state, 'CARD', `${player.name} took a Village card from the discard pile with Salvage.`);
        addLog(state, 'PRIVATE', `Salvage: you took ${getCardDef(pick).name}.`, player.id);
        pushEvent(events, 'CARD_RECLAIMED', { playerId: player.id, cardId: pick, hidden: true });
      }
      return false;
    }

    case 'action.into_the_wild': {
      const tile = exploreNewTile(state, payload, events);
      if (!tile) return false;
      placeSettlers(state, player, tile, 1, events);
      return false;
    }

    case 'action.juhannus': {
      const candidates = getPresentTerritories(state, color).filter((t) => t.groves > 0);
      const t =
        (payload.territoryId && candidates.find((x) => x.id === payload.territoryId)) ||
        candidates[0];
      if (!t) return false;
      // Only 1 Grove truce marker exists on the board
      for (const other of Object.values(state.territories)) {
        other.hasJuhannus = false;
        other.juhannusUsed = false;
      }
      t.hasJuhannus = true;
      t.juhannusUsed = false;
      placeSettlers(state, player, t, 1, events);
      const tName = getTerritoryDef(t.defId)?.name || t.id;
      addLog(state, 'TERRITORY', `${player.name} placed the Grove truce marker in ${tName}.`);
      pushEvent(events, 'JUHANNUS_PLACED', { playerId: player.id, territoryId: t.id });
      return false;
    }

    case 'action.forge_hand': {
      let discardId = null;
      if (payload.discardCardId && player.hand.includes(payload.discardCardId)) {
        discardId = payload.discardCardId;
      } else {
        discardId = worstCard(getActionCardsInHand(player)) || worstCard(player.hand);
      }
      if (discardId) {
        removeCardFromHand(player, discardId);
        discardCardToZone(state, discardId);
        addLog(state, 'CARD', `${player.name} discarded 1 card for Trade for Song.`);
      }
      drawSongWithModifiers(state, player, { kind: 'FINISH_SUMMER_TURN' }, events);
      return true;
    }

    case 'action.slash_and_burn': {
      const present = getPresentTerritories(state, color).filter((t) => t.adjacent.length > 0);
      const fromId = payload.fromTerritoryId || payload.territoryId;
      const from =
        (fromId && present.find((t) => t.id === fromId)) ||
        present.sort((a, b) => spareSettlers(b, color) - spareSettlers(a, color) || getSettlersIn(b, color) - getSettlersIn(a, color))[0];
      if (!from) return false;
      const moves = buildMoveOutMoves(state, player, from, payload);
      if (moves.length === 0) return false;
      startMovementBatch(state, player, moves, true, { kind: 'FINISH_SUMMER_TURN' }, events);
      return true;
    }

    case 'action.wedding_guests': {
      if (player.settlerReserve <= 0) return false;
      const present = getPresentTerritories(state, color);
      const canReplaceIn = (t, oppColor) => oppColor !== color && getSettlersIn(t, oppColor) >= 2;
      const t =
        (payload.territoryId && present.find((x) => x.id === payload.territoryId)) ||
        present.sort((a, b) => {
          const aRep = Object.keys(a.settlers).some((c) => canReplaceIn(a, c)) ? 1 : 0;
          const bRep = Object.keys(b.settlers).some((c) => canReplaceIn(b, c)) ? 1 : 0;
          return bRep - aRep || a.id.localeCompare(b.id);
        })[0];
      if (!t) return false;

      if (payload.mode !== 'PLACE') {
        const victimColor =
          (payload.targetColor && canReplaceIn(t, payload.targetColor) && payload.targetColor) ||
          Object.entries(t.settlers)
            .filter(([c, cnt]) => c !== color && cnt >= 2)
            .sort((a, b) => b[1] - a[1])[0]?.[0];
        if (victimColor) {
          removeSettler(state, t, victimColor, events);
        }
      }
      placeSettlers(state, player, t, 1, events);
      return false;
    }

    case 'action.new_settlers': {
      const ids = Array.isArray(payload.territoryIds)
        ? payload.territoryIds
        : payload.territoryId
        ? [payload.territoryId, payload.territoryId]
        : [];
      if (ids.length > 0) {
        let left = 2;
        for (const tid of ids) {
          if (left <= 0 || player.settlerReserve <= 0) break;
          const t = getTerritory(state, tid);
          if (t && getSettlersIn(t, color) > 0) {
            placeSettlers(state, player, t, 1, events);
            left -= 1;
          }
        }
        if (left > 0 && ids.length === 1 && player.settlerReserve > 0) {
          const t = getTerritory(state, ids[0]);
          if (t && getSettlersIn(t, color) > 0) placeSettlers(state, player, t, left, events);
        }
      } else {
        for (let i = 0; i < 2; i++) {
          if (player.settlerReserve <= 0) break;
          const w = weakestPresent(state, color);
          if (w) placeSettlers(state, player, w, 1, events);
        }
      }
      return false;
    }

    case 'action.hallow_grove': {
      const present = getPresentTerritories(state, color);
      const t =
        (payload.territoryId && present.find((x) => x.id === payload.territoryId)) ||
        present.sort(
          (a, b) =>
            (getLeaderColor(b) === color ? 1 : 0) - (getLeaderColor(a) === color ? 1 : 0) ||
            a.groves - b.groves
        )[0];
      if (t) {
        buildGrove(state, t, events);
      }
      drawSongWithModifiers(state, player, { kind: 'FINISH_SUMMER_TURN' }, events);
      return true;
    }

    case 'action.trackers': {
      const opponents = state.players.filter((o) => o.id !== player.id);
      const target =
        (payload.targetPlayerId && opponents.find((o) => o.id === payload.targetPlayerId)) ||
        opponents.sort((a, b) => getActionCardsInHand(b).length - getActionCardsInHand(a).length)[0];
      if (target) {
        const revealedIds = getActionCardsInHand(target);
        const names = revealedIds.map((cid) => getCardDef(cid).name);
        player.revealedInfo.push({
          round: state.round,
          source: 'Spy and move',
          targetPlayerId: target.id,
          cardType: CARD_TYPE.ACTION,
          cardIds: revealedIds,
        });
        addLog(state, 'CARD', `${player.name} inspected ${target.name}'s Village cards.`);
        addLog(
          state,
          'PRIVATE',
          `Spy and move (${target.name}): ${names.length ? names.join(', ') : 'No Village cards'}.`,
          player.id
        );
        pushEvent(events, 'REVEALED_HAND', {
          viewerId: player.id,
          targetPlayerId: target.id,
          cardType: CARD_TYPE.ACTION,
          cardIds: revealedIds,
        });
      }
      if (payload.fromTerritoryId && payload.toTerritoryId) {
        const from = getTerritory(state, payload.fromTerritoryId);
        const to = getTerritory(state, payload.toTerritoryId);
        if (from && to && from.adjacent.includes(to.id) && getSettlersIn(from, color) > 0) {
          const amount =
            payload.amount > 0
              ? Math.min(Number(payload.amount), getSettlersIn(from, color))
              : Math.max(1, spareSettlers(from, color));
          startMovementBatch(
            state,
            player,
            [{ fromTerritoryId: from.id, toTerritoryId: to.id, amount }],
            true,
            { kind: 'FINISH_SUMMER_TURN' },
            events
          );
          return true;
        }
      }
      return false;
    }

    case 'action.sword_bearer': {
      const candidates = getPresentTerritories(state, color).filter((t) => hasOpponentsIn(t, color));
      const t =
        (payload.territoryId && candidates.find((x) => x.id === payload.territoryId)) ||
        candidates.sort((a, b) => getSettlersIn(b, color) - getSettlersIn(a, color))[0];
      if (!t) return false;
      startFeud(state, t.id, player.id, events);
      return true;
    }

    case 'action.ski_runner': {
      let from = payload.fromTerritoryId ? getTerritory(state, payload.fromTerritoryId) : null;
      let to = payload.toTerritoryId ? getTerritory(state, payload.toTerritoryId) : null;
      if (!from || getSettlersIn(from, color) <= 0) {
        from = getPresentTerritories(state, color)
          .filter((t) => t.adjacent.length > 0)
          .sort((a, b) => spareSettlers(b, color) - spareSettlers(a, color))[0];
      }
      if (!from) return false;
      if (!to || !from.adjacent.includes(to.id)) {
        to = getAdjacentTerritories(state, from).sort(
          (a, b) => destScore(b, color) - destScore(a, color)
        )[0];
      }
      if (!to) return false;
      startMovementBatch(
        state,
        player,
        [{ fromTerritoryId: from.id, toTerritoryId: to.id, amount: 1 }],
        false,
        { kind: 'FINISH_SUMMER_TURN' },
        events
      );
      return true;
    }

    // ===================== HOMESTEAD CARDS (Summer) =====================

    case 'homestead.mire': {
      addLog(state, 'CARD', `${player.name} played Mire Homestead (no effect).`);
      return false;
    }

    case 'homestead.open_fields': {
      const fields = getTerritoryByDef(state, 'territory.open_fields');
      if (!fields || getSettlersIn(fields, color) <= 0) return false;
      const moves = buildMoveOutMoves(state, player, fields, payload);
      if (moves.length === 0) return false;
      startMovementBatch(state, player, moves, true, { kind: 'FINISH_SUMMER_TURN' }, events);
      return true;
    }

    case 'homestead.foggy_lake': {
      const myActions = getActionCardsInHand(player);
      let chosen = Array.isArray(payload.cardIds)
        ? payload.cardIds.filter((cid) => myActions.includes(cid))
        : [];
      if (chosen.length === 0 && myActions.length > 0) {
        chosen = [worstCard(myActions)];
      }
      if (chosen.length === 0) return false;
      for (const cid of chosen) {
        removeCardFromHand(player, cid);
        discardCardToZone(state, cid);
      }
      addLog(state, 'CARD', `${player.name} discarded ${chosen.length} Village card(s) to Foggy Lake.`);
      const drawn = [];
      for (let i = 0; i < chosen.length; i++) {
        const c = drawRawSongCard(state, events);
        if (c) drawn.push(c);
      }
      if (drawn.length === 0) return false;
      if (drawn.length === 1) {
        player.hand.push(drawn[0]);
        addLog(state, 'CARD', `${player.name} kept 1 Rune Song from Foggy Lake.`);
        pushEvent(events, 'DREW_SONG', { playerId: player.id, cardId: drawn[0] });
        return false;
      }
      state.pendingChoice = {
        kind: 'CHOOSE_SONG_KEEP',
        playerId: player.id,
        cards: drawn,
        sourceName: 'Foggy Lake',
        resume: { kind: 'FINISH_SUMMER_TURN' },
      };
      state.pending = { kind: 'CHOICE', playerId: player.id };
      return true;
    }

    // ===================== RUNE SONG CARDS (Summer) =====================

    case 'song.mielikkis_blessing': {
      let placed = 0;
      const targets = getPresentTerritories(state, color)
        .filter((t) => t.groves > 0)
        .sort((a, b) => getSettlersIn(a, color) - getSettlersIn(b, color));
      for (const t of targets) {
        if (placed >= 3 || player.settlerReserve <= 0) break;
        if (placeSettlers(state, player, t, 1, events) > 0) placed += 1;
      }
      return false;
    }

    case 'song.tapios_grove': {
      const candidates = getPresentTerritories(state, color).filter((t) => t.groves === 0);
      const t =
        (payload.territoryId && candidates.find((x) => x.id === payload.territoryId)) ||
        candidates.sort((a, b) => (getLeaderColor(b) === color ? 1 : 0) - (getLeaderColor(a) === color ? 1 : 0))[0];
      if (!t) return false;
      placeSettlers(state, player, t, 1, events);
      buildGrove(state, t, events);
      return false;
    }

    case 'song.the_magic_mill': {
      const candidates = getPresentTerritories(state, color).filter((t) => t.groves > 0);
      const t =
        (payload.territoryId && candidates.find((x) => x.id === payload.territoryId)) ||
        candidates.sort((a, b) => b.groves - a.groves)[0];
      if (!t) return false;
      const uses = Math.min(3, t.groves);
      const mode = payload.mode || 'AUTO';
      for (let i = 0; i < uses; i++) {
        if (mode === 'PLACE') {
          placeSettlers(state, player, t, 1, events);
        } else {
          let rival =
            payload.targetColor && payload.targetColor !== color && getSettlersIn(t, payload.targetColor) > 0
              ? payload.targetColor
              : Object.entries(t.settlers)
                  .filter(([c, cnt]) => c !== color && cnt > 0)
                  .sort((a, b) => b[1] - a[1])[0]?.[0];
          if (rival) {
            removeSettler(state, t, rival, events);
          } else if (mode !== 'REMOVE') {
            placeSettlers(state, player, t, 1, events);
          }
        }
      }
      return false;
    }

    case 'song.louhis_plague': {
      let t = payload.territoryId ? getTerritory(state, payload.territoryId) : null;
      if (!t || Object.keys(t.settlers).length === 0) {
        t = Object.values(state.territories)
          .filter((x) => hasOpponentsIn(x, color))
          .sort(
            (a, b) =>
              (getLeaderColor(b) && getLeaderColor(b) !== color ? 1 : 0) -
                (getLeaderColor(a) && getLeaderColor(a) !== color ? 1 : 0) ||
              a.id.localeCompare(b.id)
          )[0];
      }
      if (!t) return false;
      const victim =
        (payload.targetColor && getSettlersIn(t, payload.targetColor) > 0 && payload.targetColor) ||
        Object.entries(t.settlers)
          .filter(([c, cnt]) => c !== color && cnt > 0)
          .sort((a, b) => b[1] - a[1])[0]?.[0] ||
        Object.keys(t.settlers)[0];
      if (victim) removeSettler(state, t, victim, events);
      return false;
    }

    case 'song.maiden_of_pohjola': {
      const revealed = [];
      for (const opp of state.players) {
        if (opp.id === player.id) continue;
        const songs = getSongCardsInHand(opp);
        if (songs.length === 0) continue;
        const pick = songs[nextInt(state, songs.length)];
        removeCardFromHand(opp, pick);
        revealed.push(pick);
        addLog(
          state,
          'CARD',
          `${opp.name} revealed ${getCardDef(pick).name} for The Maiden of Pohjola.`
        );
      }
      const removeOwn = () => {
        let own = payload.territoryId ? getTerritory(state, payload.territoryId) : null;
        if (!own || getSettlersIn(own, color) <= 0) {
          own = getPresentTerritories(state, color).sort(
            (a, b) => getSettlersIn(b, color) - getSettlersIn(a, color)
          )[0];
        }
        if (own) removeSettler(state, own, color, events);
      };
      if (revealed.length === 0) {
        removeOwn();
        return false;
      }
      if (revealed.length === 1) {
        player.hand.push(revealed[0]);
        addLog(state, 'CARD', `${player.name} kept ${getCardDef(revealed[0]).name}.`);
        removeOwn();
        return false;
      }
      state.pendingChoice = {
        kind: 'CHOOSE_SONG_KEEP',
        playerId: player.id,
        cards: revealed,
        sourceName: "The Maiden of Pohjola",
        resume: {
          kind: 'MAIDEN_REMOVE_SETTLER',
          playerId: player.id,
          preferredTerritoryId: payload.territoryId || null,
        },
      };
      state.pending = { kind: 'CHOICE', playerId: player.id };
      return true;
    }

    case 'song.vainamoinens_kantele': {
      const count = Math.min(3, getSongCardsInHand(player).length);
      for (let i = 0; i < count; i++) {
        if (player.settlerReserve <= 0) break;
        const t =
          (payload.territoryId &&
            getTerritory(state, payload.territoryId) &&
            getSettlersIn(getTerritory(state, payload.territoryId), color) > 0 &&
            getTerritory(state, payload.territoryId)) ||
          weakestPresent(state, color);
        if (t) placeSettlers(state, player, t, 1, events);
      }
      return false;
    }

    case 'song.antero_vipunen': {
      const drawn = [];
      for (let i = 0; i < 3; i++) {
        const c = drawRawSongCard(state, events);
        if (c) drawn.push(c);
      }
      if (drawn.length === 0) return false;
      if (drawn.length === 1) {
        player.hand.push(drawn[0]);
        addLog(state, 'CARD', `${player.name} drew 1 Rune Song with Antero Vipunen.`);
        pushEvent(events, 'DREW_SONG', { playerId: player.id, cardId: drawn[0] });
        return false;
      }
      state.pendingChoice = {
        kind: 'CHOOSE_SONG_KEEP',
        playerId: player.id,
        cards: drawn,
        sourceName: "Antero Vipunen",
        resume: { kind: 'FINISH_SUMMER_TURN' },
      };
      state.pending = { kind: 'CHOICE', playerId: player.id };
      return true;
    }

    case 'song.louhi_of_the_north': {
      if (payload.reverseOrder) {
        state.direction = state.direction === 1 ? -1 : 1;
        addLog(
          state,
          'SYSTEM',
          `${player.name} reversed turn order via Louhi of the North (${
            state.direction === 1 ? 'Clockwise' : 'Counterclockwise'
          }).`
        );
        pushEvent(events, 'DIRECTION_REVERSED', { direction: state.direction });
        // Turn order changed direction: River of Tuonela's territory effect fires first.
        const tir = getTerritoryByDef(state, 'territory.river_of_tuonela');
        if (tir && Object.keys(tir.settlers).length > 0) {
          triggerGatesOfTirNaNog(state, tir.id, events, null, {
            kind: 'LOUHI_FEUD',
            playerId: player.id,
            payload,
          });
          return true;
        }
      }
      return resolveLouhiFeud(state, player, payload, events);
    }

    case 'song.wedding_at_pohjola': {
      if (!state.setAsideActionCard) return false;
      const aside = state.setAsideActionCard;
      state.setAsideActionCard = null;
      player.hand.push(aside);
      addLog(state, 'CARD', `${player.name} claimed the set-aside Village card (The Wedding at Pohjola).`);
      pushEvent(events, 'TOOK_SET_ASIDE', { playerId: player.id, cardId: aside });
      return false;
    }

    case 'song.the_great_oak': {
      const cap = getTerritory(state, state.hearthTerritoryId);
      if (cap) {
        const amt = payload.amount > 0 && payload.amount <= 2 ? Number(payload.amount) : 2;
        placeSettlers(state, player, cap, amt, events);
      }
      return false;
    }

    case 'song.the_world_egg': {
      const tile = exploreNewTile(state, payload, events);
      if (!tile) return false;
      const adjFeeders = getAdjacentTerritories(state, tile).filter((a) => getSettlersIn(a, color) > 0);
      const feeder =
        (payload.fromTerritoryId && adjFeeders.find((a) => a.id === payload.fromTerritoryId)) ||
        adjFeeders.sort((a, b) => spareSettlers(b, color) - spareSettlers(a, color))[0];
      if (feeder && !payload.skipMove) {
        startMovementBatch(
          state,
          player,
          [{ fromTerritoryId: feeder.id, toTerritoryId: tile.id, amount: 1 }],
          false,
          { kind: 'FINISH_SUMMER_TURN' },
          events
        );
        return true;
      }
      return false;
    }

    case 'song.hiisis_elk': {
      const candidates = getPresentTerritories(state, color).filter(
        (t) => hasOpponentsIn(t, color) && t.adjacent.length > 0
      );
      const from =
        (payload.fromTerritoryId && candidates.find((x) => x.id === payload.fromTerritoryId)) ||
        (payload.territoryId && candidates.find((x) => x.id === payload.territoryId)) ||
        candidates[0];
      if (!from) return false;
      const victimColor =
        (payload.targetColor && payload.targetColor !== color && getSettlersIn(from, payload.targetColor) > 0 && payload.targetColor) ||
        Object.entries(from.settlers)
          .filter(([c, cnt]) => c !== color && cnt > 0)
          .sort((a, b) => b[1] - a[1])[0]?.[0];
      if (!victimColor) return false;
      const adj = getAdjacentTerritories(state, from);
      const to =
        (payload.toTerritoryId && adj.find((a) => a.id === payload.toTerritoryId)) ||
        adj.sort((a, b) => (getSettlersIn(a, color) > 0 ? 1 : 0) - (getSettlersIn(b, color) > 0 ? 1 : 0))[0];
      if (!to) return false;
      deltaSettlersIn(from, victimColor, -1);
      deltaSettlersIn(to, victimColor, 1);
      const owner = state.players.find((p) => p.color === victimColor);
      addLog(
        state,
        'SETTLERS',
        `Hiisi’s Elk moved 1 settler of ${owner ? owner.name : victimColor} from ${
          getTerritoryDef(from.defId).name
        } to ${getTerritoryDef(to.defId).name} (no feud).`
      );
      return false;
    }

    case 'song.the_copper_boat': {
      const present = getPresentTerritories(state, color);
      const all = Object.values(state.territories);
      let from = payload.fromTerritoryId ? present.find((t) => t.id === payload.fromTerritoryId) : null;
      let to = (payload.toTerritoryId || payload.territoryId)
        ? all.find((t) => t.id === (payload.toTerritoryId || payload.territoryId))
        : null;
      if (!from) {
        from = present
          .filter((t) => !to || t.id !== to.id)
          .sort((a, b) => spareSettlers(b, color) - spareSettlers(a, color) || getSettlersIn(b, color) - getSettlersIn(a, color))[0];
      }
      if (!from) return false;
      if (!to || to.id === from.id) {
        to = all
          .filter((t) => t.id !== from.id)
          .sort((a, b) => destScore(b, color) - destScore(a, color))[0];
      }
      if (!to) return false;
      const maxMove = Math.min(3, getSettlersIn(from, color));
      const amount =
        payload.amount > 0 ? Math.min(maxMove, Number(payload.amount)) : Math.min(maxMove, Math.max(1, spareSettlers(from, color)));
      startMovementBatch(
        state,
        player,
        [{ fromTerritoryId: from.id, toTerritoryId: to.id, amount }],
        true,
        { kind: 'FINISH_SUMMER_TURN' },
        events
      );
      return true;
    }

    case 'song.sampsa_sows_the_land': {
      const all = Object.values(state.territories);
      const t =
        (payload.territoryId && all.find((x) => x.id === payload.territoryId)) ||
        all.sort((a, b) => destScore(b, color) - destScore(a, color))[0];
      if (t) placeSettlers(state, player, t, 1, events);
      return false;
    }

    case 'song.the_golden_bride': {
      const givers = [];
      for (const opp of state.players) {
        if (opp.id === player.id) continue;
        const oppActions = getActionCardsInHand(opp);
        if (oppActions.length === 0) continue;
        const given = worstCard(oppActions);
        removeCardFromHand(opp, given);
        player.hand.push(given);
        givers.push(opp.id);
        addLog(state, 'CARD', `${opp.name} gave 1 Village card to ${player.name} (The Golden Bride).`);
        pushEvent(events, 'CARD_GIVEN', { playerId: opp.id, toPlayerId: player.id, cardId: given });
      }
      if (givers.length === 0) return false;
      const myActions = getActionCardsInHand(player);
      if (myActions.length === 0) return false;

      if (myActions.length <= givers.length) {
        // Automatic if no real choice (or exactly 1 each)
        for (const gid of givers) {
          const rem = getActionCardsInHand(player);
          if (rem.length === 0) break;
          const back = worstCard(rem);
          const recipient = getPlayer(state, gid);
          removeCardFromHand(player, back);
          recipient.hand.push(back);
          addLog(state, 'CARD', `${player.name} returned 1 Village card to ${recipient.name}.`);
        }
        return false;
      }

      state.pendingChoice = {
        kind: 'CHOOSE_MAEVE_RETURN',
        playerId: player.id,
        recipientIds: givers,
        actionCardIds: myActions,
        resume: { kind: 'FINISH_SUMMER_TURN' },
      };
      state.pending = { kind: 'CHOICE', playerId: player.id };
      return true;
    }

    case 'song.vainamoinens_return': {
      for (const t of Object.values(state.territories)) {
        if (getLeaderColor(t) !== color) continue;
        const oppCount = Object.entries(t.settlers).filter(([c, cnt]) => c !== color && cnt > 0).length;
        if (oppCount > 0 && player.settlerReserve > 0) {
          placeSettlers(state, player, t, oppCount, events);
        }
      }
      return false;
    }

    default:
      return false;
  }
}

function buildMoveOutMoves(state, player, from, payload) {
  const color = player.color;
  const adj = getAdjacentTerritories(state, from);
  if (adj.length === 0) return [];

  if (Array.isArray(payload.moves) && payload.moves.length > 0) {
    let available = getSettlersIn(from, color);
    const out = [];
    for (const mv of payload.moves) {
      if (available <= 0) break;
      const dest = adj.find((a) => a.id === mv.toTerritoryId);
      if (!dest) continue;
      const n = Math.min(available, Number(mv.amount) || 0);
      if (n > 0) {
        out.push({ fromTerritoryId: from.id, toTerritoryId: dest.id, amount: n });
        available -= n;
      }
    }
    return out;
  }

  const totalToMove =
    payload.amount > 0
      ? Math.min(Number(payload.amount), getSettlersIn(from, color))
      : Math.max(1, spareSettlers(from, color));

  if (payload.toTerritoryId) {
    const dest = adj.find((a) => a.id === payload.toTerritoryId);
    if (dest) {
      return [{ fromTerritoryId: from.id, toTerritoryId: dest.id, amount: totalToMove }];
    }
  }

  const ranked = [...adj].sort(
    (a, b) => destScore(b, color) - destScore(a, color) || a.id.localeCompare(b.id)
  );
  const moves = [];
  let rem = totalToMove;
  for (const d of ranked) {
    if (rem <= 0) break;
    if (getSettlersIn(d, color) === 0 && ranked.length > 1) {
      moves.push({ fromTerritoryId: from.id, toTerritoryId: d.id, amount: 1 });
      rem -= 1;
    }
  }
  if (rem > 0) {
    const existing = moves.find((m) => m.toTerritoryId === ranked[0].id);
    if (existing) existing.amount += rem;
    else moves.push({ fromTerritoryId: from.id, toTerritoryId: ranked[0].id, amount: rem });
  }
  return moves;
}
