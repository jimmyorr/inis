/**
 * Complete Season card resolver for all 17 Action, 16 Advantage, and 30 Epic Tale cards.
 *
 * Implements:
 * - Card Optimization Rule (resolve as much of a card's effect as legally possible).
 * - Movement batching with Mountains entry tolls resolved BEFORE Clashes begin.
 * - Gates of Tír na nÓg placement & trigger handling.
 * - Human-readable declaration summaries (shown during Geis / The Dagda counter windows).
 */

import { CARD_TYPE, getCardDef, hasSeasonHalf, worstCard } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';
import { nextInt } from './prng.js';
import {
  addLog,
  buildCitadel,
  buildSanctuary,
  deltaClansIn,
  discardCardToZone,
  drawRawEpicCard,
  getActionCardsInHand,
  getAdjacentTerritories,
  getClansIn,
  getEpicCardsInHand,
  getPlayer,
  getPresentTerritories,
  getTerritory,
  getTerritoryByDef,
  getTotalCitadels,
  getTurnOrderIds,
  getValidExploreHexes,
  hasOpponentsIn,
  placeClans,
  placeHexTerritory,
  pushEvent,
  removeCardFromHand,
  removeClan,
} from './gameState.js';
import { getChieftainColor } from './victory.js';
import { startClash } from './clash.js';
import {
  continueReactionOrResume,
  drawEpicWithModifiers,
  handleMountainsEntry,
} from './interrupts.js';
import { finishSeasonTurn } from './season.js';
import { continueAssemblyAfterFlock } from './assembly.js';

/**
 * Returns true if `player` is legally permitted to play `cardId` as a Season turn action right now.
 */
export function canPlayCardAsSeason(state, player, cardId) {
  if (!player || !player.hand.includes(cardId)) return false;
  if (!hasSeasonHalf(cardId)) return false;

  if (cardId === 'action.druid') {
    // Druid CANNOT be played as your last Action card
    return getActionCardsInHand(player).length > 1;
  }
  if (cardId === 'epic.deirdres_beauty') {
    // Requires removing 1 of your own clans
    return Object.values(state.territories).some((t) => getClansIn(t, player.color) > 0);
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
  const mine = (t) => getClansIn(t, color) > 0;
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
    case 'action.conquest': {
      const toId = payload.toTerritoryId || payload.territoryId;
      if (!toId) break;
      const to = terr(toId, 'Conquest destination');
      const sources = to.adjacent.map((id) => state.territories[id]).filter((a) => a && mine(a));
      if (sources.length === 0) fail('Conquest destination must be adjacent to a territory where you have clans.');
      const srcIds = sources.map((a) => a.id);
      if (has('fromTerritoryId') && !srcIds.includes(payload.fromTerritoryId)) {
        fail('Conquest must move clans from a territory adjacent to the destination.');
      }
      if (Array.isArray(payload.moves)) {
        for (const mv of payload.moves) {
          if (!mv || !srcIds.includes(mv.fromTerritoryId)) {
            fail('Conquest must move clans from territories adjacent to the destination.');
          }
        }
      }
      break;
    }
    case 'action.migration': {
      const fromId = payload.fromTerritoryId || payload.territoryId;
      if (fromId) checkMovesOutOf(terr(fromId, 'Migration source'));
      break;
    }
    case 'advantage.plains': {
      const plains = getTerritoryByDef(state, 'territory.plains');
      if (plains) checkMovesOutOf(plains);
      break;
    }
    case 'action.new_alliance': {
      if (has('targetColor') && payload.mode !== 'PLACE' && has('territoryId')) {
        const t = terr(payload.territoryId, 'New Alliance');
        if (payload.targetColor === color || getClansIn(t, payload.targetColor) < 2) {
          fail('New Alliance can only replace a clan of an opponent with 2+ clans there.');
        }
      }
      break;
    }
    case 'action.emissaries': {
      if (has('fromTerritoryId')) {
        const f = terr(payload.fromTerritoryId, 'Emissaries source');
        if (!mine(f)) fail('Emissaries must move one of your clans.');
        if (has('toTerritoryId') && !f.adjacent.includes(payload.toTerritoryId)) {
          fail('Emissaries must move to an adjacent territory.');
        }
      } else if (has('toTerritoryId')) {
        terr(payload.toTerritoryId, 'Emissaries destination');
      }
      break;
    }
    case 'action.scouts_spies': {
      checkTargetPlayer();
      if (has('fromTerritoryId')) {
        const f = terr(payload.fromTerritoryId, 'Scouts & Spies source');
        if (!mine(f)) fail('You can only move your own clans.');
        if (!has('toTerritoryId') || !f.adjacent.includes(payload.toTerritoryId)) {
          fail('Scouts & Spies must move to an adjacent territory.');
        }
      }
      break;
    }
    case 'action.exploration':
      checkExploreHex();
      break;
    case 'action.master_craftsman':
      if (has('discardCardId') && (!player.hand.includes(payload.discardCardId) || payload.discardCardId === cardId)) {
        fail('Master Craftsman must discard a card from your hand.');
      }
      break;
    case 'advantage.misty_lands':
      if (Array.isArray(payload.cardIds)) {
        const acts = getActionCardsInHand(player);
        if (payload.cardIds.some((cid) => !acts.includes(cid))) fail('Misty Lands can only discard your Action cards.');
      }
      break;
    case 'advantage.moor':
      checkTargetPlayer();
      break;
    case 'epic.manannans_horses': {
      if (has('fromTerritoryId') && !mine(terr(payload.fromTerritoryId, "Manannan's Horses source"))) {
        fail("Manannan's Horses must move your own clans.");
      }
      const toId = payload.toTerritoryId || payload.territoryId;
      if (toId) {
        terr(toId, "Manannan's Horses destination");
        if (toId === payload.fromTerritoryId) fail('Destination must differ from the starting territory.');
      }
      break;
    }
    case 'epic.balors_eye': {
      if (has('territoryId')) {
        const t = terr(payload.territoryId, "Balor's Eye");
        if (Object.keys(t.clans).length === 0) fail("Balor's Eye needs a territory with clans.");
        if (has('targetColor') && getClansIn(t, payload.targetColor) <= 0) fail('That color has no clans there.');
      }
      break;
    }
    case 'epic.children_of_dana':
      if (has('territoryId')) terr(payload.territoryId, 'Children of Dana');
      break;
    case 'epic.kernunos_sanctuary':
      if (has('territoryId')) {
        const t = terr(payload.territoryId, "Kernunnos's Sanctuary");
        if (!mine(t) || t.sanctuaries > 0) fail('Choose a territory where you are present that has no Sanctuary.');
      }
      break;
    case 'epic.the_otherworld':
      if (has('territoryId')) {
        const t = terr(payload.territoryId, 'The Otherworld');
        if (!mine(t) || t.sanctuaries <= 0) fail('Choose a territory where you are present that has a Sanctuary.');
        if (has('targetColor') && (payload.targetColor === color || getClansIn(t, payload.targetColor) <= 0)) {
          fail('That opponent has no clans there.');
        }
      }
      break;
    case 'epic.dagdas_harp':
    case 'epic.deirdres_beauty':
      if (has('territoryId') && !mine(terr(payload.territoryId, 'target'))) {
        fail('Choose a territory where you are present.');
      }
      break;
    case 'epic.the_morrigan':
      if (has('territoryId') && !payload.skipClash) {
        const t = terr(payload.territoryId, 'The Morrigan');
        if (Object.keys(t.clans).length < 2) fail('The Morrigan needs a territory with 2+ players present.');
        if (has('instigatorId')) {
          const inst = getPlayer(state, payload.instigatorId);
          if (!inst || getClansIn(t, inst.color) <= 0) fail('The instigator must be present there.');
        }
      }
      break;
    case 'epic.stone_of_fal':
      if (has('amount') && (payload.amount < 1 || payload.amount > 2)) fail('Stone of Fál places 1 or 2 clans.');
      break;
    case 'epic.tailtus_land':
      checkExploreHex();
      break;
    case 'epic.breas_tyranny': {
      const fromId = payload.fromTerritoryId || payload.territoryId;
      if (fromId) {
        const f = terr(fromId, "Breas' Tyranny source");
        if (!mine(f) || !hasOpponentsIn(f, color)) fail('Choose a territory where you and an opponent are present.');
        if (has('targetColor') && (payload.targetColor === color || getClansIn(f, payload.targetColor) <= 0)) {
          fail('That opponent has no clans there.');
        }
        if (has('toTerritoryId') && !f.adjacent.includes(payload.toTerritoryId)) {
          fail("Breas' Tyranny must move the clan to an adjacent territory.");
        }
      }
      break;
    }
    default:
      break;
  }
}

/**
 * Validates explicit target fields in `payload` before opening a CounterPlay (Geis / The Dagda) window,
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
    case 'action.citadel': {
      if (payload.territoryId) {
        const t = getTerritory(state, payload.territoryId);
        if (!t || getClansIn(t, player.color) <= 0) {
          throw new Error('Citadel must target a territory where you are present.');
        }
        if (!getTerritoryDef(t.defId)?.canBuildCitadel) {
          throw new Error('Cannot build a Citadel in the Swamp.');
        }
        return `${player.name} declares Citadel in ${tName(t.id)}.`;
      }
      return `${player.name} declares Citadel.`;
    }
    case 'action.sanctuary': {
      if (payload.territoryId) {
        const t = getTerritory(state, payload.territoryId);
        if (!t || getClansIn(t, player.color) <= 0) {
          throw new Error('Sanctuary must target a territory where you are present.');
        }
        return `${player.name} declares Sanctuary in ${tName(t.id)}.`;
      }
      return `${player.name} declares Sanctuary.`;
    }
    case 'action.festival': {
      if (payload.territoryId) {
        const t = getTerritory(state, payload.territoryId);
        if (!t || getClansIn(t, player.color) <= 0 || t.sanctuaries <= 0) {
          throw new Error('Festival must target a territory where you are present with a Sanctuary.');
        }
        return `${player.name} declares Festival in ${tName(t.id)}.`;
      }
      return `${player.name} declares Festival.`;
    }
    case 'action.conquest': {
      const to = payload.toTerritoryId || payload.territoryId;
      if (to) {
        const t = getTerritory(state, to);
        if (!t) throw new Error('Invalid Conquest destination territory.');
        return `${player.name} declares Conquest into ${tName(t.id)}.`;
      }
      return `${player.name} declares Conquest.`;
    }
    case 'action.migration': {
      const from = payload.fromTerritoryId || payload.territoryId;
      if (from) {
        const t = getTerritory(state, from);
        if (!t || getClansIn(t, player.color) <= 0) {
          throw new Error('Migration must start from a territory where you have clans.');
        }
        const destTxt = payload.toTerritoryId ? ` → ${tName(payload.toTerritoryId)}` : '';
        return `${player.name} declares Migration from ${tName(t.id)}${destTxt}.`;
      }
      return `${player.name} declares Migration.`;
    }
    case 'action.new_clans': {
      const ids = Array.isArray(payload.territoryIds)
        ? payload.territoryIds
        : payload.territoryId
        ? [payload.territoryId]
        : [];
      for (const id of ids) {
        const t = getTerritory(state, id);
        if (!t || getClansIn(t, player.color) <= 0) {
          throw new Error('New Clans must place clans in territories where you are present.');
        }
      }
      const where = ids.length ? ` in ${ids.map(tName).join(' & ')}` : '';
      return `${player.name} declares New Clans${where}.`;
    }
    case 'action.new_alliance': {
      if (payload.territoryId) {
        const t = getTerritory(state, payload.territoryId);
        if (!t || getClansIn(t, player.color) <= 0) {
          throw new Error('New Alliance must target a territory where you are present.');
        }
        return `${player.name} declares New Alliance in ${tName(t.id)}.`;
      }
      return `${player.name} declares New Alliance.`;
    }
    case 'action.druid': {
      if (payload.pickCardId && !state.actionDiscard.includes(payload.pickCardId)) {
        throw new Error('Selected Druid card is not in the Action discard pile.');
      }
      return `${player.name} declares Druid.`;
    }
    case 'action.warlord': {
      if (payload.territoryId) {
        const t = getTerritory(state, payload.territoryId);
        if (!t || getClansIn(t, player.color) <= 0 || !hasOpponentsIn(t, player.color)) {
          throw new Error('Warlord must target a contested territory where you are present.');
        }
        return `${player.name} declares Warlord clash in ${tName(t.id)}.`;
      }
      return `${player.name} declares Warlord.`;
    }
    case 'action.emissaries': {
      if (payload.fromTerritoryId && payload.toTerritoryId) {
        const f = getTerritory(state, payload.fromTerritoryId);
        const to = getTerritory(state, payload.toTerritoryId);
        if (!f || !to || getClansIn(f, player.color) <= 0 || !f.adjacent.includes(to.id)) {
          throw new Error('Emissaries must move 1 clan to an adjacent territory.');
        }
        return `${player.name} declares Emissaries (${tName(f.id)} → ${tName(to.id)}).`;
      }
      return `${player.name} declares Emissaries.`;
    }
    case 'action.scouts_spies': {
      const targetTxt = payload.targetPlayerId ? ` on ${pName(payload.targetPlayerId)}` : '';
      return `${player.name} declares Scouts & Spies${targetTxt}.`;
    }
    case 'epic.manannans_horses': {
      if (payload.fromTerritoryId && payload.toTerritoryId) {
        return `${player.name} declares Manannan's Horses (${tName(payload.fromTerritoryId)} → ${tName(payload.toTerritoryId)}).`;
      }
      return `${player.name} declares Manannan's Horses.`;
    }
    case 'epic.balors_eye': {
      if (payload.territoryId) {
        return `${player.name} declares Balor's Eye in ${tName(payload.territoryId)}.`;
      }
      return `${player.name} declares Balor's Eye.`;
    }
    case 'epic.children_of_dana': {
      if (payload.territoryId) {
        return `${player.name} declares Children of Dana in ${tName(payload.territoryId)}.`;
      }
      return `${player.name} declares Children of Dana.`;
    }
    default:
      return `${player.name} declares ${def.name}.`;
  }
}

/**
 * Resolves a Season card after it has passed the CounterPlay window uncancelled.
 */
export function resolveSeasonCardPlay(state, player, cardId, payload = {}, events = null) {
  // Discard first: many effects finish the turn themselves, and the end-of-turn reactions
  // (Lug Samildanach, Stone Circle, Master Craftsman) look for the played card in the discard pile.
  discardCardToZone(state, cardId);
  state.resolvingCardId = cardId;
  const paused = executeCardEffect(state, player, cardId, payload, events);

  if (paused || state.clash || state.pendingChoice || state.reaction || state.phase === 'GAME_OVER') {
    return;
  }

  finishSeasonTurn(state, events);
}

/**
 * Executes a batch of clan movements from `player`, resolving any Mountains entry tolls BEFORE
 * triggering clashes in destination territories.
 */
export function startMovementBatch(state, player, moves, startClashFlag, afterAllMoves, events = null) {
  const validMoves = moves.filter((m) => m.amount > 0 && m.fromTerritoryId !== m.toTerritoryId);
  if (validMoves.length === 0) {
    continueReactionOrResume(state, afterAllMoves, events);
    return;
  }

  const batch = {
    playerId: player.id,
    remainingMoves: validMoves,
    touchedDestinations: [],
    startClash: startClashFlag,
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

    const actual = Math.min(mv.amount, getClansIn(from, player.color));
    if (actual <= 0) continue;

    deltaClansIn(from, player.color, -actual);
    deltaClansIn(to, player.color, actual);
    const fromName = getTerritoryDef(from.defId)?.name || from.id;
    const toName = getTerritoryDef(to.defId)?.name || to.id;
    addLog(
      state,
      'CLANS',
      `${player.name} moved ${actual} clan${actual > 1 ? 's' : ''} from ${fromName} to ${toName}.`
    );
    pushEvent(events, 'CLANS_MOVED', {
      playerId: player.id,
      fromTerritoryId: from.id,
      toTerritoryId: to.id,
      amount: actual,
    });

    if (!batch.touchedDestinations.includes(to.id)) {
      batch.touchedDestinations.push(to.id);
    }

    // Mountains entry toll MUST resolve before any clash in Mountains!
    if (to.defId === 'territory.mountains') {
      handleMountainsEntry(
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

  // All moves & Mountains tolls finished -> trigger clashes if applicable
  if (batch.startClash) {
    const clashTargets = batch.touchedDestinations.filter((tid) => {
      const t = getTerritory(state, tid);
      return t && getClansIn(t, player.color) > 0 && hasOpponentsIn(t, player.color);
    });
    if (clashTargets.length > 0) {
      // Start the first clash only; the others are queued on it and run one after another.
      startClash(state, clashTargets[0], player.id, events, clashTargets.slice(1));
      return;
    }
  }

  continueReactionOrResume(state, batch.afterAllMoves, events);
}

/**
 * The Morrigan's optional clash: start a clash in a contested territory with a chosen instigator.
 * Returns true if a clash started (flow paused), false otherwise.
 */
export function resolveMorriganClash(state, player, payload, events = null) {
  const color = player.color;
  if (payload.skipClash) return false;
  const contested = Object.values(state.territories).filter(
    (t) => Object.keys(t.clans).length >= 2
  );
  const t =
    (payload.territoryId && contested.find((x) => x.id === payload.territoryId)) ||
    contested.sort(
      (a, b) =>
        (getClansIn(b, color) > 0 ? 1 : 0) - (getClansIn(a, color) > 0 ? 1 : 0) ||
        getClansIn(b, color) - getClansIn(a, color)
    )[0];
  if (!t) return false;
  const instigator =
    (payload.instigatorId &&
      getPlayer(state, payload.instigatorId) &&
      getClansIn(t, getPlayer(state, payload.instigatorId).color) > 0 &&
      getPlayer(state, payload.instigatorId)) ||
    (getClansIn(t, color) > 0 ? player : state.players.find((p) => getClansIn(t, p.color) > 0));
  if (instigator) {
    startClash(state, t.id, instigator.id, events);
    return true;
  }
  return false;
}

/**
 * Triggers the Gates of Tír na nÓg territory effect:
 * Each player present in Gates of Tír na nÓg removes 1 clan from it and draws 1 Epic Tale card (if able),
 * respecting the Gates of Tír na nÓg Advantage & Meadows Advantage Triskels.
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
    : getTerritoryByDef(state, 'territory.tir_na_nog');

  const finishAfter = () => {
    if (!afterTirNaNog) return;
    if (afterTirNaNog.kind === 'ASSEMBLY_CONTINUE') {
      continueAssemblyAfterFlock(state, events);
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
    const order = getTurnOrderIds(state, state.brennIndex);
    queue = order.filter((pid) => {
      const p = getPlayer(state, pid);
      return p && getClansIn(territory, p.color) > 0;
    });
    if (queue.length > 0) {
      addLog(
        state,
        'TERRITORY',
        'Gates of Tír na nÓg opens! Each player present removes 1 clan and draws an Epic Tale.'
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
    if (!player || getClansIn(territory, player.color) <= 0) continue;

    removeClan(state, territory, player.color, events);
    drawEpicWithModifiers(
      state,
      player,
      {
        kind: 'CONTINUE_TIR_NA_NOG',
        territoryId: territory.id,
        remainingPlayerIds: [...queue],
        afterTirNaNog,
      },
      events,
      'TIR_NA_NOG'
    );
    return;
  }

  finishAfter();
}

// ---------------------------------------------------------------------------
// Helpers for choosing default targets when payload omits optional details
// ---------------------------------------------------------------------------

function spareClans(territory, color) {
  const mine = getClansIn(territory, color);
  if (mine <= 1) return mine;
  return getChieftainColor(territory) === color || !hasOpponentsIn(territory, color)
    ? mine - 1
    : mine;
}

function destScore(territory, color) {
  const present = getClansIn(territory, color) > 0;
  const opp = hasOpponentsIn(territory, color);
  return (present ? 0 : 100) + (opp ? 10 : 30) + (territory.sanctuaries || 0) * 6;
}

function weakestPresent(state, color) {
  return getPresentTerritories(state, color).sort(
    (a, b) => getClansIn(a, color) - getClansIn(b, color) || a.id.localeCompare(b.id)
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
 * Executes a Season card's effect. Returns `true` if the card opened an async continuation
 * (reaction window, pending choice, or movement batch).
 */
function executeCardEffect(state, player, cardId, payload, events) {
  const color = player.color;

  switch (cardId) {
    // ===================== ACTION CARDS =====================

    case 'action.bard': {
      drawEpicWithModifiers(state, player, { kind: 'FINISH_SEASON_TURN' }, events);
      return true;
    }

    case 'action.citadel': {
      const candidates = getPresentTerritories(state, color).filter(
        (t) => getTerritoryDef(t.defId)?.canBuildCitadel
      );
      const t =
        (payload.territoryId && candidates.find((x) => x.id === payload.territoryId)) ||
        candidates.sort((a, b) => (a.citadels === 0 ? 0 : 1) - (b.citadels === 0 ? 0 : 1) || b.id.localeCompare(a.id))[0];
      if (!t) return false;
      const built = buildCitadel(state, t, events);
      if (built) {
        const advId = getTerritoryDef(t.defId)?.advantageCardId;
        if (advId && !state.playedAdvantages.includes(advId) && !player.hand.includes(advId)) {
          for (const other of state.players) removeCardFromHand(other, advId);
          const availIdx = state.availableAdvantages.indexOf(advId);
          if (availIdx >= 0) state.availableAdvantages.splice(availIdx, 1);
          player.hand.push(advId);
          addLog(
            state,
            'CARD',
            `${player.name} claimed the ${getCardDef(advId).name} Advantage card.`
          );
          pushEvent(events, 'ADVANTAGE_TAKEN', { playerId: player.id, cardId: advId });
        }
      }
      return false;
    }

    case 'action.conquest': {
      const allTerritories = Object.values(state.territories);
      const reachable = allTerritories.filter((t) =>
        getAdjacentTerritories(state, t).some((a) => getClansIn(a, color) > 0)
      );
      const toId = payload.toTerritoryId || payload.territoryId;
      const to =
        (toId && reachable.find((t) => t.id === toId)) ||
        reachable.sort((a, b) => destScore(b, color) - destScore(a, color) || a.id.localeCompare(b.id))[0];
      if (!to) return false;

      const adjSources = getAdjacentTerritories(state, to).filter((a) => getClansIn(a, color) > 0);
      const moves = [];
      if (Array.isArray(payload.moves) && payload.moves.length > 0) {
        for (const mv of payload.moves) {
          const src = adjSources.find((a) => a.id === mv.fromTerritoryId);
          if (!src) continue;
          const n = Math.min(Number(mv.amount) || 0, getClansIn(src, color));
          if (n > 0) moves.push({ fromTerritoryId: src.id, toTerritoryId: to.id, amount: n });
        }
      } else if (payload.fromTerritoryId) {
        const src = adjSources.find((a) => a.id === payload.fromTerritoryId);
        if (src) {
          const n = payload.amount > 0 ? Math.min(Number(payload.amount), getClansIn(src, color)) : Math.max(1, spareClans(src, color));
          moves.push({ fromTerritoryId: src.id, toTerritoryId: to.id, amount: n });
        }
      } else {
        for (const src of adjSources) {
          const n = spareClans(src, color);
          if (n > 0) moves.push({ fromTerritoryId: src.id, toTerritoryId: to.id, amount: n });
        }
        if (moves.length === 0 && adjSources.length > 0) {
          const bestSrc = [...adjSources].sort((a, b) => getClansIn(b, color) - getClansIn(a, color))[0];
          moves.push({ fromTerritoryId: bestSrc.id, toTerritoryId: to.id, amount: 1 });
        }
      }

      if (moves.length === 0) return false;
      startMovementBatch(state, player, moves, true, { kind: 'FINISH_SEASON_TURN' }, events);
      return true;
    }

    case 'action.craftsmen_peasants': {
      for (const t of getPresentTerritories(state, color)) {
        const cits = getTotalCitadels(t);
        if (cits > 0 && player.clanReserve > 0) {
          placeClans(state, player, t, cits, events);
        }
      }
      return false;
    }

    case 'action.druid': {
      const options = state.actionDiscard.filter((cid) => cid !== 'action.druid');
      if (options.length === 0) return false;
      const pick =
        (payload.pickCardId && options.includes(payload.pickCardId) && payload.pickCardId) ||
        options[options.length - 1];
      const idx = state.actionDiscard.indexOf(pick);
      if (idx >= 0) {
        state.actionDiscard.splice(idx, 1);
        player.hand.push(pick);
        // Which card was taken stays private (discarded Action cards are face down)
        addLog(state, 'CARD', `${player.name} took an Action card from the discard pile with Druid.`);
        addLog(state, 'PRIVATE', `Druid: you took ${getCardDef(pick).name}.`, player.id);
        pushEvent(events, 'CARD_RECLAIMED', { playerId: player.id, cardId: pick, hidden: true });
      }
      return false;
    }

    case 'action.exploration': {
      const tile = exploreNewTile(state, payload, events);
      if (!tile) return false;
      placeClans(state, player, tile, 1, events);
      return false;
    }

    case 'action.festival': {
      const candidates = getPresentTerritories(state, color).filter((t) => t.sanctuaries > 0);
      const t =
        (payload.territoryId && candidates.find((x) => x.id === payload.territoryId)) ||
        candidates[0];
      if (!t) return false;
      // Only 1 Festival marker exists on the board
      for (const other of Object.values(state.territories)) {
        other.hasFestival = false;
        other.festivalUsed = false;
      }
      t.hasFestival = true;
      t.festivalUsed = false;
      placeClans(state, player, t, 1, events);
      const tName = getTerritoryDef(t.defId)?.name || t.id;
      addLog(state, 'TERRITORY', `${player.name} placed the Festival marker in ${tName}.`);
      pushEvent(events, 'FESTIVAL_PLACED', { playerId: player.id, territoryId: t.id });
      return false;
    }

    case 'action.master_craftsman': {
      let discardId = null;
      if (payload.discardCardId && player.hand.includes(payload.discardCardId)) {
        discardId = payload.discardCardId;
      } else {
        discardId = worstCard(getActionCardsInHand(player)) || worstCard(player.hand);
      }
      if (discardId) {
        removeCardFromHand(player, discardId);
        discardCardToZone(state, discardId);
        addLog(state, 'CARD', `${player.name} discarded 1 card for Master Craftsman.`);
      }
      drawEpicWithModifiers(state, player, { kind: 'FINISH_SEASON_TURN' }, events);
      return true;
    }

    case 'action.migration': {
      const present = getPresentTerritories(state, color).filter((t) => t.adjacent.length > 0);
      const fromId = payload.fromTerritoryId || payload.territoryId;
      const from =
        (fromId && present.find((t) => t.id === fromId)) ||
        present.sort((a, b) => spareClans(b, color) - spareClans(a, color) || getClansIn(b, color) - getClansIn(a, color))[0];
      if (!from) return false;
      const moves = buildMoveOutMoves(state, player, from, payload);
      if (moves.length === 0) return false;
      startMovementBatch(state, player, moves, true, { kind: 'FINISH_SEASON_TURN' }, events);
      return true;
    }

    case 'action.new_alliance': {
      if (player.clanReserve <= 0) return false;
      const present = getPresentTerritories(state, color);
      const canReplaceIn = (t, oppColor) => oppColor !== color && getClansIn(t, oppColor) >= 2;
      const t =
        (payload.territoryId && present.find((x) => x.id === payload.territoryId)) ||
        present.sort((a, b) => {
          const aRep = Object.keys(a.clans).some((c) => canReplaceIn(a, c)) ? 1 : 0;
          const bRep = Object.keys(b.clans).some((c) => canReplaceIn(b, c)) ? 1 : 0;
          return bRep - aRep || a.id.localeCompare(b.id);
        })[0];
      if (!t) return false;

      if (payload.mode !== 'PLACE') {
        const victimColor =
          (payload.targetColor && canReplaceIn(t, payload.targetColor) && payload.targetColor) ||
          Object.entries(t.clans)
            .filter(([c, cnt]) => c !== color && cnt >= 2)
            .sort((a, b) => b[1] - a[1])[0]?.[0];
        if (victimColor) {
          removeClan(state, t, victimColor, events);
        }
      }
      placeClans(state, player, t, 1, events);
      return false;
    }

    case 'action.new_clans': {
      const ids = Array.isArray(payload.territoryIds)
        ? payload.territoryIds
        : payload.territoryId
        ? [payload.territoryId, payload.territoryId]
        : [];
      if (ids.length > 0) {
        let left = 2;
        for (const tid of ids) {
          if (left <= 0 || player.clanReserve <= 0) break;
          const t = getTerritory(state, tid);
          if (t && getClansIn(t, color) > 0) {
            placeClans(state, player, t, 1, events);
            left -= 1;
          }
        }
        if (left > 0 && ids.length === 1 && player.clanReserve > 0) {
          const t = getTerritory(state, ids[0]);
          if (t && getClansIn(t, color) > 0) placeClans(state, player, t, left, events);
        }
      } else {
        for (let i = 0; i < 2; i++) {
          if (player.clanReserve <= 0) break;
          const w = weakestPresent(state, color);
          if (w) placeClans(state, player, w, 1, events);
        }
      }
      return false;
    }

    case 'action.sanctuary': {
      const present = getPresentTerritories(state, color);
      const t =
        (payload.territoryId && present.find((x) => x.id === payload.territoryId)) ||
        present.sort(
          (a, b) =>
            (getChieftainColor(b) === color ? 1 : 0) - (getChieftainColor(a) === color ? 1 : 0) ||
            a.sanctuaries - b.sanctuaries
        )[0];
      if (t) {
        buildSanctuary(state, t, events);
      }
      drawEpicWithModifiers(state, player, { kind: 'FINISH_SEASON_TURN' }, events);
      return true;
    }

    case 'action.scouts_spies': {
      const opponents = state.players.filter((o) => o.id !== player.id);
      const target =
        (payload.targetPlayerId && opponents.find((o) => o.id === payload.targetPlayerId)) ||
        opponents.sort((a, b) => getActionCardsInHand(b).length - getActionCardsInHand(a).length)[0];
      if (target) {
        const revealedIds = getActionCardsInHand(target);
        const names = revealedIds.map((cid) => getCardDef(cid).name);
        player.revealedInfo.push({
          round: state.round,
          source: 'Scouts & Spies',
          targetPlayerId: target.id,
          cardType: CARD_TYPE.ACTION,
          cardIds: revealedIds,
        });
        addLog(state, 'CARD', `${player.name} inspected ${target.name}'s Action cards.`);
        addLog(
          state,
          'PRIVATE',
          `Scouts & Spies (${target.name}): ${names.length ? names.join(', ') : 'No Action cards'}.`,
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
        if (from && to && from.adjacent.includes(to.id) && getClansIn(from, color) > 0) {
          const amount =
            payload.amount > 0
              ? Math.min(Number(payload.amount), getClansIn(from, color))
              : Math.max(1, spareClans(from, color));
          startMovementBatch(
            state,
            player,
            [{ fromTerritoryId: from.id, toTerritoryId: to.id, amount }],
            true,
            { kind: 'FINISH_SEASON_TURN' },
            events
          );
          return true;
        }
      }
      return false;
    }

    case 'action.warlord': {
      const candidates = getPresentTerritories(state, color).filter((t) => hasOpponentsIn(t, color));
      const t =
        (payload.territoryId && candidates.find((x) => x.id === payload.territoryId)) ||
        candidates.sort((a, b) => getClansIn(b, color) - getClansIn(a, color))[0];
      if (!t) return false;
      startClash(state, t.id, player.id, events);
      return true;
    }

    case 'action.emissaries': {
      let from = payload.fromTerritoryId ? getTerritory(state, payload.fromTerritoryId) : null;
      let to = payload.toTerritoryId ? getTerritory(state, payload.toTerritoryId) : null;
      if (!from || getClansIn(from, color) <= 0) {
        from = getPresentTerritories(state, color)
          .filter((t) => t.adjacent.length > 0)
          .sort((a, b) => spareClans(b, color) - spareClans(a, color))[0];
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
        { kind: 'FINISH_SEASON_TURN' },
        events
      );
      return true;
    }

    // ===================== ADVANTAGE CARDS (Season) =====================

    case 'advantage.swamp': {
      addLog(state, 'CARD', `${player.name} played Swamp Advantage (no effect).`);
      return false;
    }

    case 'advantage.plains': {
      const plains = getTerritoryByDef(state, 'territory.plains');
      if (!plains || getClansIn(plains, color) <= 0) return false;
      const moves = buildMoveOutMoves(state, player, plains, payload);
      if (moves.length === 0) return false;
      startMovementBatch(state, player, moves, true, { kind: 'FINISH_SEASON_TURN' }, events);
      return true;
    }

    case 'advantage.misty_lands': {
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
      addLog(state, 'CARD', `${player.name} discarded ${chosen.length} Action card(s) to Misty Lands.`);
      const drawn = [];
      for (let i = 0; i < chosen.length; i++) {
        const c = drawRawEpicCard(state, events);
        if (c) drawn.push(c);
      }
      if (drawn.length === 0) return false;
      if (drawn.length === 1) {
        player.hand.push(drawn[0]);
        addLog(state, 'CARD', `${player.name} kept 1 Epic Tale from Misty Lands.`);
        pushEvent(events, 'DREW_EPIC', { playerId: player.id, cardId: drawn[0] });
        return false;
      }
      state.pendingChoice = {
        kind: 'CHOOSE_EPIC_KEEP',
        playerId: player.id,
        cards: drawn,
        sourceName: 'Misty Lands',
        resume: { kind: 'FINISH_SEASON_TURN' },
      };
      state.pending = { kind: 'CHOICE', playerId: player.id };
      return true;
    }

    // ===================== EPIC TALE CARDS (Season) =====================

    case 'epic.eriu': {
      let placed = 0;
      const targets = getPresentTerritories(state, color)
        .filter((t) => t.sanctuaries > 0)
        .sort((a, b) => getClansIn(a, color) - getClansIn(b, color));
      for (const t of targets) {
        if (placed >= 3 || player.clanReserve <= 0) break;
        if (placeClans(state, player, t, 1, events) > 0) placed += 1;
      }
      return false;
    }

    case 'epic.kernunos_sanctuary': {
      const candidates = getPresentTerritories(state, color).filter((t) => t.sanctuaries === 0);
      const t =
        (payload.territoryId && candidates.find((x) => x.id === payload.territoryId)) ||
        candidates.sort((a, b) => (getChieftainColor(b) === color ? 1 : 0) - (getChieftainColor(a) === color ? 1 : 0))[0];
      if (!t) return false;
      placeClans(state, player, t, 1, events);
      buildSanctuary(state, t, events);
      return false;
    }

    case 'epic.the_otherworld': {
      const candidates = getPresentTerritories(state, color).filter((t) => t.sanctuaries > 0);
      const t =
        (payload.territoryId && candidates.find((x) => x.id === payload.territoryId)) ||
        candidates.sort((a, b) => b.sanctuaries - a.sanctuaries)[0];
      if (!t) return false;
      const uses = Math.min(3, t.sanctuaries);
      const mode = payload.mode || 'AUTO';
      for (let i = 0; i < uses; i++) {
        if (mode === 'PLACE') {
          placeClans(state, player, t, 1, events);
        } else {
          let rival =
            payload.targetColor && payload.targetColor !== color && getClansIn(t, payload.targetColor) > 0
              ? payload.targetColor
              : Object.entries(t.clans)
                  .filter(([c, cnt]) => c !== color && cnt > 0)
                  .sort((a, b) => b[1] - a[1])[0]?.[0];
          if (rival) {
            removeClan(state, t, rival, events);
          } else if (mode !== 'REMOVE') {
            placeClans(state, player, t, 1, events);
          }
        }
      }
      return false;
    }

    case 'epic.balors_eye': {
      let t = payload.territoryId ? getTerritory(state, payload.territoryId) : null;
      if (!t || Object.keys(t.clans).length === 0) {
        t = Object.values(state.territories)
          .filter((x) => hasOpponentsIn(x, color))
          .sort(
            (a, b) =>
              (getChieftainColor(b) && getChieftainColor(b) !== color ? 1 : 0) -
                (getChieftainColor(a) && getChieftainColor(a) !== color ? 1 : 0) ||
              a.id.localeCompare(b.id)
          )[0];
      }
      if (!t) return false;
      const victim =
        (payload.targetColor && getClansIn(t, payload.targetColor) > 0 && payload.targetColor) ||
        Object.entries(t.clans)
          .filter(([c, cnt]) => c !== color && cnt > 0)
          .sort((a, b) => b[1] - a[1])[0]?.[0] ||
        Object.keys(t.clans)[0];
      if (victim) removeClan(state, t, victim, events);
      return false;
    }

    case 'epic.deirdres_beauty': {
      const revealed = [];
      for (const opp of state.players) {
        if (opp.id === player.id) continue;
        const epics = getEpicCardsInHand(opp);
        if (epics.length === 0) continue;
        const pick = epics[nextInt(state, epics.length)];
        removeCardFromHand(opp, pick);
        revealed.push(pick);
        addLog(
          state,
          'CARD',
          `${opp.name} revealed ${getCardDef(pick).name} for Deirdre's Beauty.`
        );
      }
      const removeOwn = () => {
        let own = payload.territoryId ? getTerritory(state, payload.territoryId) : null;
        if (!own || getClansIn(own, color) <= 0) {
          own = getPresentTerritories(state, color).sort(
            (a, b) => getClansIn(b, color) - getClansIn(a, color)
          )[0];
        }
        if (own) removeClan(state, own, color, events);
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
        kind: 'CHOOSE_EPIC_KEEP',
        playerId: player.id,
        cards: revealed,
        sourceName: "Deirdre's Beauty",
        resume: {
          kind: 'DEIRDRE_REMOVE_CLAN',
          playerId: player.id,
          preferredTerritoryId: payload.territoryId || null,
        },
      };
      state.pending = { kind: 'CHOICE', playerId: player.id };
      return true;
    }

    case 'epic.dagdas_harp': {
      const count = Math.min(3, getEpicCardsInHand(player).length);
      for (let i = 0; i < count; i++) {
        if (player.clanReserve <= 0) break;
        const t =
          (payload.territoryId &&
            getTerritory(state, payload.territoryId) &&
            getClansIn(getTerritory(state, payload.territoryId), color) > 0 &&
            getTerritory(state, payload.territoryId)) ||
          weakestPresent(state, color);
        if (t) placeClans(state, player, t, 1, events);
      }
      return false;
    }

    case 'epic.tuans_memory': {
      const drawn = [];
      for (let i = 0; i < 3; i++) {
        const c = drawRawEpicCard(state, events);
        if (c) drawn.push(c);
      }
      if (drawn.length === 0) return false;
      if (drawn.length === 1) {
        player.hand.push(drawn[0]);
        addLog(state, 'CARD', `${player.name} drew 1 Epic Tale with Tuan's Memory.`);
        pushEvent(events, 'DREW_EPIC', { playerId: player.id, cardId: drawn[0] });
        return false;
      }
      state.pendingChoice = {
        kind: 'CHOOSE_EPIC_KEEP',
        playerId: player.id,
        cards: drawn,
        sourceName: "Tuan's Memory",
        resume: { kind: 'FINISH_SEASON_TURN' },
      };
      state.pending = { kind: 'CHOICE', playerId: player.id };
      return true;
    }

    case 'epic.the_morrigan': {
      if (payload.reverseOrder) {
        state.direction = state.direction === 1 ? -1 : 1;
        addLog(
          state,
          'SYSTEM',
          `${player.name} reversed turn order via The Morrigan (${
            state.direction === 1 ? 'Clockwise' : 'Counterclockwise'
          }).`
        );
        pushEvent(events, 'DIRECTION_REVERSED', { direction: state.direction });
        // Turn order changed direction: Gates of Tír na nÓg's territory effect fires first.
        const tir = getTerritoryByDef(state, 'territory.tir_na_nog');
        if (tir && Object.keys(tir.clans).length > 0) {
          triggerGatesOfTirNaNog(state, tir.id, events, null, {
            kind: 'MORRIGAN_CLASH',
            playerId: player.id,
            payload,
          });
          return true;
        }
      }
      return resolveMorriganClash(state, player, payload, events);
    }

    case 'epic.champions_share': {
      if (!state.setAsideActionCard) return false;
      const aside = state.setAsideActionCard;
      state.setAsideActionCard = null;
      player.hand.push(aside);
      addLog(state, 'CARD', `${player.name} claimed the set-aside Action card (Champion's Share).`);
      pushEvent(events, 'TOOK_SET_ASIDE', { playerId: player.id, cardId: aside });
      return false;
    }

    case 'epic.stone_of_fal': {
      const cap = getTerritory(state, state.capitalTerritoryId);
      if (cap) {
        const amt = payload.amount > 0 && payload.amount <= 2 ? Number(payload.amount) : 2;
        placeClans(state, player, cap, amt, events);
      }
      return false;
    }

    case 'epic.tailtus_land': {
      const tile = exploreNewTile(state, payload, events);
      if (!tile) return false;
      const adjFeeders = getAdjacentTerritories(state, tile).filter((a) => getClansIn(a, color) > 0);
      const feeder =
        (payload.fromTerritoryId && adjFeeders.find((a) => a.id === payload.fromTerritoryId)) ||
        adjFeeders.sort((a, b) => spareClans(b, color) - spareClans(a, color))[0];
      if (feeder && !payload.skipMove) {
        startMovementBatch(
          state,
          player,
          [{ fromTerritoryId: feeder.id, toTerritoryId: tile.id, amount: 1 }],
          false,
          { kind: 'FINISH_SEASON_TURN' },
          events
        );
        return true;
      }
      return false;
    }

    case 'epic.breas_tyranny': {
      const candidates = getPresentTerritories(state, color).filter(
        (t) => hasOpponentsIn(t, color) && t.adjacent.length > 0
      );
      const from =
        (payload.fromTerritoryId && candidates.find((x) => x.id === payload.fromTerritoryId)) ||
        (payload.territoryId && candidates.find((x) => x.id === payload.territoryId)) ||
        candidates[0];
      if (!from) return false;
      const victimColor =
        (payload.targetColor && payload.targetColor !== color && getClansIn(from, payload.targetColor) > 0 && payload.targetColor) ||
        Object.entries(from.clans)
          .filter(([c, cnt]) => c !== color && cnt > 0)
          .sort((a, b) => b[1] - a[1])[0]?.[0];
      if (!victimColor) return false;
      const adj = getAdjacentTerritories(state, from);
      const to =
        (payload.toTerritoryId && adj.find((a) => a.id === payload.toTerritoryId)) ||
        adj.sort((a, b) => (getClansIn(a, color) > 0 ? 1 : 0) - (getClansIn(b, color) > 0 ? 1 : 0))[0];
      if (!to) return false;
      deltaClansIn(from, victimColor, -1);
      deltaClansIn(to, victimColor, 1);
      const owner = state.players.find((p) => p.color === victimColor);
      addLog(
        state,
        'CLANS',
        `Breas' Tyranny moved 1 clan of ${owner ? owner.name : victimColor} from ${
          getTerritoryDef(from.defId).name
        } to ${getTerritoryDef(to.defId).name} (no clash).`
      );
      return false;
    }

    case 'epic.manannans_horses': {
      const present = getPresentTerritories(state, color);
      const all = Object.values(state.territories);
      let from = payload.fromTerritoryId ? present.find((t) => t.id === payload.fromTerritoryId) : null;
      let to = (payload.toTerritoryId || payload.territoryId)
        ? all.find((t) => t.id === (payload.toTerritoryId || payload.territoryId))
        : null;
      if (!from) {
        from = present
          .filter((t) => !to || t.id !== to.id)
          .sort((a, b) => spareClans(b, color) - spareClans(a, color) || getClansIn(b, color) - getClansIn(a, color))[0];
      }
      if (!from) return false;
      if (!to || to.id === from.id) {
        to = all
          .filter((t) => t.id !== from.id)
          .sort((a, b) => destScore(b, color) - destScore(a, color))[0];
      }
      if (!to) return false;
      const maxMove = Math.min(3, getClansIn(from, color));
      const amount =
        payload.amount > 0 ? Math.min(maxMove, Number(payload.amount)) : Math.min(maxMove, Math.max(1, spareClans(from, color)));
      startMovementBatch(
        state,
        player,
        [{ fromTerritoryId: from.id, toTerritoryId: to.id, amount }],
        true,
        { kind: 'FINISH_SEASON_TURN' },
        events
      );
      return true;
    }

    case 'epic.children_of_dana': {
      const all = Object.values(state.territories);
      const t =
        (payload.territoryId && all.find((x) => x.id === payload.territoryId)) ||
        all.sort((a, b) => destScore(b, color) - destScore(a, color))[0];
      if (t) placeClans(state, player, t, 1, events);
      return false;
    }

    case 'epic.maeves_wealth': {
      const givers = [];
      for (const opp of state.players) {
        if (opp.id === player.id) continue;
        const oppActions = getActionCardsInHand(opp);
        if (oppActions.length === 0) continue;
        const given = worstCard(oppActions);
        removeCardFromHand(opp, given);
        player.hand.push(given);
        givers.push(opp.id);
        addLog(state, 'CARD', `${opp.name} gave 1 Action card to ${player.name} (Maeve's Wealth).`);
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
          addLog(state, 'CARD', `${player.name} returned 1 Action card to ${recipient.name}.`);
        }
        return false;
      }

      state.pendingChoice = {
        kind: 'CHOOSE_MAEVE_RETURN',
        playerId: player.id,
        recipientIds: givers,
        actionCardIds: myActions,
        resume: { kind: 'FINISH_SEASON_TURN' },
      };
      state.pending = { kind: 'CHOICE', playerId: player.id };
      return true;
    }

    case 'epic.nuada_silverhand': {
      for (const t of Object.values(state.territories)) {
        if (getChieftainColor(t) !== color) continue;
        const oppCount = Object.entries(t.clans).filter(([c, cnt]) => c !== color && cnt > 0).length;
        if (oppCount > 0 && player.clanReserve > 0) {
          placeClans(state, player, t, oppCount, events);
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
    let available = getClansIn(from, color);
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
      ? Math.min(Number(payload.amount), getClansIn(from, color))
      : Math.max(1, spareClans(from, color));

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
    if (getClansIn(d, color) === 0 && ranked.length > 1) {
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
