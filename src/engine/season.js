/**
 * Finnish Season Phase state machine.
 *
 * Handles:
 * - Zero-Clans Recovery Rule at start of turn (discard 1 Deed if any, place 2 clans anywhere, no clash)
 * - Playing a Season card (declaration -> CounterPlay Binding Spell / Ukko the Thunderer -> resolve -> Clash -> TURN_END Triskels)
 * - Free Triskel action: Moor Advantage (look at opponent's Epic Tales without ending turn)
 * - Claiming a Pretender token (entire turn action; persists until next Assembly)
 * - Passing (does NOT eliminate player; round ends only when all players pass consecutively; Brenn must open)
 * - End of Season cleanup (discard Action cards, keep Epic Tales, return Advantage cards if no longer Chieftain,
 *   remove Juhannus marker, advance round -> Assembly Phase)
 */

import { CARD_TYPE, getCardDef } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';
import {
  addLog,
  discardCardToZone,
  getEpicCardsInHand,
  getPlayer,
  getPlayerIndex,
  getPlayerTotalBoardClans,
  getTerritoryByDef,
  getTurnOrderIds,
  nextSeatIndex,
  pushEvent,
  removeCardFromHand,
} from './gameState.js';
import { getChieftainColor, meetsAnyVictory } from './victory.js';
import {
  canPlayCardAsSeason,
  resolveSeasonCardPlay,
  validateAndSummarizeDeclaration,
} from './cardResolver.js';
import { openReactionWindow } from './interrupts.js';
import { beginAssembly } from './assembly.js';

export function beginSeason(state, events = null) {
  state.phase = 'SEASON';
  state.consecutivePasses = 0;
  state.brennHasOpened = false;
  state.currentPlayerIndex = state.brennIndex;
  for (const p of state.players) {
    p.hasPassed = false;
  }

  const brenn = state.players[state.brennIndex];
  addLog(state, 'PHASE', `— Round ${state.round}: Summer Phase (${brenn.name} opens as Elder) —`);
  pushEvent(events, 'SEASON_STARTED', { round: state.round, brennId: brenn.id });

  startSeasonTurn(state, events);
}

/**
 * Starts the active player's Season turn, enforcing the Zero-Clans Recovery Rule first if needed.
 */
export function startSeasonTurn(state, events = null) {
  const player = state.players[state.currentPlayerIndex];
  const boardClans = getPlayerTotalBoardClans(state, player.color);

  if (boardClans === 0 && player.clanReserve > 0) {
    // Zero-Clans Recovery Rule: MUST discard 1 Deed (if any), then place up to 2 clans anywhere (no clash)
    if (player.deeds > 0) {
      player.deeds -= 1;
      state.deedsRemaining += 1;
      addLog(
        state,
        'SYSTEM',
        `${player.name} has 0 settlers on the board: discarded 1 Verse and must place 2 recovery settlers.`
      );
      pushEvent(events, 'DEED_LOST', { playerId: player.id, reason: 'ZERO_CLANS' });
    } else {
      addLog(
        state,
        'SYSTEM',
        `${player.name} has 0 settlers on the board and must place 2 recovery settlers.`
      );
    }

    const toPlace = Math.min(2, player.clanReserve);
    state.pendingChoice = {
      kind: 'ZERO_CLANS_RECOVERY',
      playerId: player.id,
      remaining: toPlace,
      resume: { kind: 'START_SEASON_TURN' },
    };
    state.pending = { kind: 'CHOICE', playerId: player.id };
    return;
  }

  state.pending = { kind: 'SEASON_TURN', playerId: player.id };
}

/**
 * Handles Season turn actions:
 * - `PASS`
 * - `CLAIM_PRETENDER`
 * - `PLAY_CARD` (Season card OR free Moor Advantage)
 */
export function applySeasonAction(state, playerId, action, events = null) {
  if (state.phase !== 'SEASON' || state.pending?.kind !== 'SEASON_TURN') {
    throw new Error('Not currently waiting for a Summer turn action.');
  }
  if (state.pending.playerId !== playerId) {
    throw new Error(`It is not ${playerId}'s turn.`);
  }

  const player = getPlayer(state, playerId);
  const brenn = state.players[state.brennIndex];
  const payload = action.payload || {};

  switch (action.type) {
    case 'PASS': {
      if (player.id === brenn.id && !state.brennHasOpened) {
        // Only forbid passing if the Brenn actually has a playable Season card!
        const hasAnySeasonCard = player.hand.some((cid) => canPlayCardAsSeason(state, player, cid));
        if (hasAnySeasonCard) {
          throw new Error('The Elder cannot pass on the opening turn of the Summer.');
        }
      }
      player.hasPassed = true;
      state.consecutivePasses += 1;
      state.lastSeasonPlay = null;
      addLog(state, 'SEASON', `${player.name} passed.`);
      pushEvent(events, 'PLAYER_PASSED', { playerId });
      finishSeasonTurn(state, events);
      return;
    }

    case 'CLAIM_PRETENDER': {
      if (player.id === brenn.id && !state.brennHasOpened) {
        const hasAnySeasonCard = player.hand.some((cid) => canPlayCardAsSeason(state, player, cid));
        if (hasAnySeasonCard) {
          throw new Error('The Elder must play a Summer card to open the Summer.');
        }
      }
      if (player.hasPretender) {
        throw new Error('You already hold a Sampo Seeker token.');
      }
      if (state.pretendersRemaining <= 0) {
        throw new Error('No Sampo Seeker tokens remain.');
      }
      if (!meetsAnyVictory(state, player.id)) {
        throw new Error('You do not currently satisfy any victory condition.');
      }

      player.hasPretender = true;
      state.pretendersRemaining -= 1;
      state.consecutivePasses = 0;
      state.brennHasOpened = true;
      state.lastSeasonPlay = null;
      for (const p of state.players) p.hasPassed = false;

      addLog(state, 'VICTORY', `${player.name} claimed a Sampo Seeker token!`);
      pushEvent(events, 'PRETENDER_CLAIMED', { playerId });
      finishSeasonTurn(state, events);
      return;
    }

    case 'PLAY_CARD': {
      const cardId = payload.cardId;
      if (!cardId || !player.hand.includes(cardId)) {
        throw new Error(`Card ${cardId} is not in ${player.name}'s hand.`);
      }

      // Special case: Moor Advantage is a FREE Triskel action on your own turn
      if (cardId === 'advantage.pine_heath') {
        resolveMoorFreeAction(state, player, payload, events);
        return;
      }

      if (!canPlayCardAsSeason(state, player, cardId)) {
        throw new Error(`Card ${getCardDef(cardId)?.name || cardId} cannot be played as a Summer card now.`);
      }

      // Validate targets & build declaration summary BEFORE Binding Spell / Ukko the Thunderer window!
      const declaredSummary = validateAndSummarizeDeclaration(state, player, cardId, payload);

      state.consecutivePasses = 0;
      state.brennHasOpened = true;
      for (const p of state.players) p.hasPassed = false;

      removeCardFromHand(player, cardId);
      state.lastSeasonPlay = {
        playerId: player.id,
        cardId,
        countered: false,
      };

      const cardDef = getCardDef(cardId);
      addLog(state, 'CARD', declaredSummary);
      pushEvent(events, 'CARD_DECLARED', {
        playerId: player.id,
        cardId,
        summary: declaredSummary,
      });

      // Open CounterPlay window for opponents in Cranes order (Binding Spell for Action, Ukko the Thunderer for Epic/Advantage)
      const seat = getPlayerIndex(state, player.id);
      const opponentsInOrder = getTurnOrderIds(state, seat).slice(1);
      const hasPotentialCounter = opponentsInOrder.some((oppId) => {
        const opp = getPlayer(state, oppId);
        if (cardDef.type === CARD_TYPE.ACTION) return opp.hand.includes('action.binding_spell');
        if (cardDef.type === CARD_TYPE.EPIC_TALE || cardDef.type === CARD_TYPE.ADVANTAGE) {
          return opp.hand.includes('epic.ukko_the_thunderer');
        }
        return false;
      });

      if (hasPotentialCounter) {
        openReactionWindow(
          state,
          {
            trigger: 'COUNTER_PLAY',
            queue: opponentsInOrder,
            subjectPlayerId: player.id,
            subjectCardId: cardId,
            heldPlay: { type: 'PLAY_CARD', payload },
            declaredSummary,
          },
          events
        );
        return;
      }

      resolveSeasonCardPlay(state, player, cardId, payload, events);
      return;
    }

    default:
      throw new Error(`Illegal Summer action: ${action.type}`);
  }
}

function resolveMoorFreeAction(state, player, payload, events) {
  const opponents = state.players.filter((o) => o.id !== player.id);
  const target =
    (payload.targetPlayerId && opponents.find((o) => o.id === payload.targetPlayerId)) ||
    opponents.sort((a, b) => getEpicCardsInHand(b).length - getEpicCardsInHand(a).length)[0];

  removeCardFromHand(player, 'advantage.pine_heath');
  discardCardToZone(state, 'advantage.pine_heath');

  if (target) {
    const revealedIds = getEpicCardsInHand(target);
    const names = revealedIds.map((cid) => getCardDef(cid).name);
    player.revealedInfo.push({
      round: state.round,
      source: 'Moor',
      targetPlayerId: target.id,
      cardType: CARD_TYPE.EPIC_TALE,
      cardIds: revealedIds,
    });
    addLog(state, 'CARD', `${player.name} used Pine Heath Homestead to inspect ${target.name}'s Rune Songs.`);
    addLog(
      state,
      'PRIVATE',
      `Pine Heath (${target.name}): ${names.length ? names.join(', ') : 'No Rune Song cards'}.`,
      player.id
    );
    pushEvent(events, 'REVEALED_HAND', {
      viewerId: player.id,
      targetPlayerId: target.id,
      cardType: CARD_TYPE.EPIC_TALE,
      cardIds: revealedIds,
    });
  }

  // Turn continues!
  state.pending = { kind: 'SEASON_TURN', playerId: player.id };
}

/**
 * Called ONLY after a Season turn's action has completely resolved (including all Clashes!).
 * Opens the TURN_END reaction window ("After you play a Season card...", Ilmarinen the Smith, Joukahainen’s Challenge).
 */
export function finishSeasonTurn(state, events = null) {
  if (state.phase === 'GAME_OVER') return;
  state.resolvingCardId = null;
  const current = state.players[state.currentPlayerIndex];
  const order = getTurnOrderIds(state, state.currentPlayerIndex);
  const validSeasonPlay =
    state.lastSeasonPlay &&
    !state.lastSeasonPlay.countered &&
    state.lastSeasonPlay.playerId === current.id
      ? state.lastSeasonPlay.cardId
      : null;

  openReactionWindow(
    state,
    {
      trigger: 'TURN_END',
      queue: order,
      subjectPlayerId: current.id,
      subjectCardId: validSeasonPlay,
    },
    events
  );
}

/**
 * Called when the TURN_END reaction window closes. Advances to next player (or Joukahainen’s Challenge player)
 * or ends the Season if all players passed consecutively.
 */
export function completeSeasonTurn(state, nextTurnPlayerId = null, events = null) {
  state.lastSeasonPlay = null;
  state.turnCount += 1;

  if (nextTurnPlayerId) {
    const idx = getPlayerIndex(state, nextTurnPlayerId);
    if (idx >= 0) {
      state.consecutivePasses = 0;
      state.currentPlayerIndex = idx;
      startSeasonTurn(state, events);
      return;
    }
  }

  if (state.consecutivePasses >= state.players.length) {
    endSeason(state, events);
    return;
  }

  state.currentPlayerIndex = nextSeatIndex(state, state.currentPlayerIndex);
  startSeasonTurn(state, events);
}

/**
 * End-of-Season cleanup:
 * - Discard all remaining Action cards facedown
 * - Keep all Epic Tale cards
 * - Return any Advantage card in hand to face-up table pool if player is no longer Chieftain of its territory
 * - Remove Juhannus marker from board
 * - Increment round and begin Assembly Phase
 */
export function endSeason(state, events = null) {
  addLog(state, 'PHASE', `All players passed consecutively. Round ${state.round} Summer ends.`);
  pushEvent(events, 'SEASON_ENDED', { round: state.round });

  for (const p of state.players) {
    const kept = [];
    for (const cid of p.hand) {
      const def = getCardDef(cid);
      if (!def) continue;
      if (def.type === CARD_TYPE.ACTION) {
        discardCardToZone(state, cid);
      } else if (def.type === CARD_TYPE.EPIC_TALE) {
        kept.push(cid);
      } else if (def.type === CARD_TYPE.ADVANTAGE) {
        const terr = getTerritoryByDef(state, def.territoryId);
        if (terr && getChieftainColor(terr) === p.color) {
          kept.push(cid);
        } else if (!state.availableAdvantages.includes(cid)) {
          state.availableAdvantages.push(cid);
        }
      }
    }
    p.hand = kept;
  }

  // Remove Juhannus marker from the board at end of Season
  for (const t of Object.values(state.territories)) {
    t.hasFestival = false;
    t.festivalUsed = false;
  }

  state.round += 1;
  beginAssembly(state, events);
}
