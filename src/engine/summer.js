/**
 * Finnish Summer Phase state machine.
 *
 * Handles:
 * - Zero-Settlers Recovery Rule at start of turn (discard 1 Verse if any, place 2 settlers anywhere, no feud)
 * - Playing a Summer card (declaration -> CounterPlay Binding Spell / Ukko the Thunderer -> resolve -> Feud -> TURN_END Knots)
 * - Free Knot action: Pine Heath Homestead (look at opponent's Song Tales without ending turn)
 * - Claiming a Seeker token (entire turn action; persists until next Winter)
 * - Passing (does NOT eliminate player; round ends only when all players pass consecutively; Elder must open)
 * - End of Summer cleanup (discard Action cards, keep Song Tales, return Homestead cards if no longer Leader,
 *   remove Juhannus marker, advance round -> Winter Phase)
 */

import { CARD_TYPE, getCardDef } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';
import {
  addLog,
  discardCardToZone,
  getSongCardsInHand,
  getPlayer,
  getPlayerIndex,
  getPlayerTotalBoardSettlers,
  getTerritoryByDef,
  getTurnOrderIds,
  nextSeatIndex,
  pushEvent,
  removeCardFromHand,
} from './gameState.js';
import { getLeaderColor, meetsAnyVictory } from './victory.js';
import {
  canPlayCardAsSummer,
  resolveSummerCardPlay,
  validateAndSummarizeDeclaration,
} from './cardResolver.js';
import { openReactionWindow } from './interrupts.js';
import { beginWinter } from './winter.js';

export function beginSummer(state, events = null) {
  state.phase = 'SUMMER';
  state.consecutivePasses = 0;
  state.elderHasOpened = false;
  state.currentPlayerIndex = state.elderIndex;
  for (const p of state.players) {
    p.hasPassed = false;
  }

  const elder = state.players[state.elderIndex];
  addLog(state, 'PHASE', `— Round ${state.round}: Summer Phase (${elder.name} opens as Elder) —`);
  pushEvent(events, 'SUMMER_STARTED', { round: state.round, elderId: elder.id });

  startSummerTurn(state, events);
}

/**
 * Starts the active player's Summer turn, enforcing the Zero-Settlers Recovery Rule first if needed.
 */
export function startSummerTurn(state, events = null) {
  const player = state.players[state.currentPlayerIndex];
  const boardSettlers = getPlayerTotalBoardSettlers(state, player.color);

  if (boardSettlers === 0 && player.settlerReserve > 0) {
    // Zero-Settlers Recovery Rule: MUST discard 1 Verse (if any), then place up to 2 settlers anywhere (no feud)
    if (player.verses > 0) {
      player.verses -= 1;
      state.versesRemaining += 1;
      addLog(
        state,
        'SYSTEM',
        `${player.name} has 0 settlers on the board: discarded 1 Verse and must place 2 recovery settlers.`
      );
      pushEvent(events, 'VERSE_LOST', { playerId: player.id, reason: 'ZERO_SETTLERS' });
    } else {
      addLog(
        state,
        'SYSTEM',
        `${player.name} has 0 settlers on the board and must place 2 recovery settlers.`
      );
    }

    const toPlace = Math.min(2, player.settlerReserve);
    state.pendingChoice = {
      kind: 'ZERO_SETTLERS_RECOVERY',
      playerId: player.id,
      remaining: toPlace,
      resume: { kind: 'START_SUMMER_TURN' },
    };
    state.pending = { kind: 'CHOICE', playerId: player.id };
    return;
  }

  state.pending = { kind: 'SUMMER_TURN', playerId: player.id };
}

/**
 * Handles Summer turn actions:
 * - `PASS`
 * - `CLAIM_SEEKER`
 * - `PLAY_CARD` (Summer card OR free Pine Heath Homestead)
 */
export function applySummerAction(state, playerId, action, events = null) {
  if (state.phase !== 'SUMMER' || state.pending?.kind !== 'SUMMER_TURN') {
    throw new Error('Not currently waiting for a Summer turn action.');
  }
  if (state.pending.playerId !== playerId) {
    throw new Error(`It is not ${playerId}'s turn.`);
  }

  const player = getPlayer(state, playerId);
  const elder = state.players[state.elderIndex];
  const payload = action.payload || {};

  switch (action.type) {
    case 'PASS': {
      if (player.id === elder.id && !state.elderHasOpened) {
        // Only forbid passing if the Elder actually has a playable Summer card!
        const hasAnySummerCard = player.hand.some((cid) => canPlayCardAsSummer(state, player, cid));
        if (hasAnySummerCard) {
          throw new Error('The Elder cannot pass on the opening turn of the Summer.');
        }
      }
      player.hasPassed = true;
      state.consecutivePasses += 1;
      state.lastSummerPlay = null;
      addLog(state, 'SUMMER', `${player.name} passed.`);
      pushEvent(events, 'PLAYER_PASSED', { playerId });
      finishSummerTurn(state, events);
      return;
    }

    case 'CLAIM_SEEKER': {
      if (player.id === elder.id && !state.elderHasOpened) {
        const hasAnySummerCard = player.hand.some((cid) => canPlayCardAsSummer(state, player, cid));
        if (hasAnySummerCard) {
          throw new Error('The Elder must play a Summer card to open the Summer.');
        }
      }
      if (player.hasSeeker) {
        throw new Error('You already hold a Foxfire Seeker token.');
      }
      if (state.seekersRemaining <= 0) {
        throw new Error('No Foxfire Seeker tokens remain.');
      }
      if (!meetsAnyVictory(state, player.id)) {
        throw new Error('You do not currently satisfy any victory condition.');
      }

      player.hasSeeker = true;
      state.seekersRemaining -= 1;
      state.consecutivePasses = 0;
      state.elderHasOpened = true;
      state.lastSummerPlay = null;
      for (const p of state.players) p.hasPassed = false;

      addLog(state, 'VICTORY', `${player.name} claimed a Foxfire Seeker token!`);
      pushEvent(events, 'SEEKER_CLAIMED', { playerId });
      finishSummerTurn(state, events);
      return;
    }

    case 'PLAY_CARD': {
      const cardId = payload.cardId;
      if (!cardId || !player.hand.includes(cardId)) {
        throw new Error(`Card ${cardId} is not in ${player.name}'s hand.`);
      }

      // Special case: Pine Heath Homestead is a FREE Knot action on your own turn
      if (cardId === 'homestead.pine_heath') {
        resolveHeathFreeAction(state, player, payload, events);
        return;
      }

      if (!canPlayCardAsSummer(state, player, cardId)) {
        throw new Error(`Card ${getCardDef(cardId)?.name || cardId} cannot be played as a Summer card now.`);
      }

      // Validate targets & build declaration summary BEFORE Binding Spell / Ukko the Thunderer window!
      const declaredSummary = validateAndSummarizeDeclaration(state, player, cardId, payload);

      state.consecutivePasses = 0;
      state.elderHasOpened = true;
      for (const p of state.players) p.hasPassed = false;

      removeCardFromHand(player, cardId);
      state.lastSummerPlay = {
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

      // Open CounterPlay window for opponents in Cranes order (Binding Spell for Action, Ukko the Thunderer for Song/Homestead)
      const seat = getPlayerIndex(state, player.id);
      const opponentsInOrder = getTurnOrderIds(state, seat).slice(1);
      const hasPotentialCounter = opponentsInOrder.some((oppId) => {
        const opp = getPlayer(state, oppId);
        if (cardDef.type === CARD_TYPE.ACTION) return opp.hand.includes('action.binding_spell');
        if (cardDef.type === CARD_TYPE.RUNE_SONG || cardDef.type === CARD_TYPE.HOMESTEAD) {
          return opp.hand.includes('song.ukko_the_thunderer');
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

      resolveSummerCardPlay(state, player, cardId, payload, events);
      return;
    }

    default:
      throw new Error(`Illegal Summer action: ${action.type}`);
  }
}

function resolveHeathFreeAction(state, player, payload, events) {
  const opponents = state.players.filter((o) => o.id !== player.id);
  const target =
    (payload.targetPlayerId && opponents.find((o) => o.id === payload.targetPlayerId)) ||
    opponents.sort((a, b) => getSongCardsInHand(b).length - getSongCardsInHand(a).length)[0];

  removeCardFromHand(player, 'homestead.pine_heath');
  discardCardToZone(state, 'homestead.pine_heath');

  if (target) {
    const revealedIds = getSongCardsInHand(target);
    const names = revealedIds.map((cid) => getCardDef(cid).name);
    player.revealedInfo.push({
      round: state.round,
      source: 'Pine Heath',
      targetPlayerId: target.id,
      cardType: CARD_TYPE.RUNE_SONG,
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
      cardType: CARD_TYPE.RUNE_SONG,
      cardIds: revealedIds,
    });
  }

  // Turn continues!
  state.pending = { kind: 'SUMMER_TURN', playerId: player.id };
}

/**
 * Called ONLY after a Summer turn's action has completely resolved (including all Feudes!).
 * Opens the TURN_END reaction window ("After you play a Summer card...", Ilmarinen the Smith, Joukahainen’s Challenge).
 */
export function finishSummerTurn(state, events = null) {
  if (state.phase === 'GAME_OVER') return;
  state.resolvingCardId = null;
  const current = state.players[state.currentPlayerIndex];
  const order = getTurnOrderIds(state, state.currentPlayerIndex);
  const validSummerPlay =
    state.lastSummerPlay &&
    !state.lastSummerPlay.countered &&
    state.lastSummerPlay.playerId === current.id
      ? state.lastSummerPlay.cardId
      : null;

  openReactionWindow(
    state,
    {
      trigger: 'TURN_END',
      queue: order,
      subjectPlayerId: current.id,
      subjectCardId: validSummerPlay,
    },
    events
  );
}

/**
 * Called when the TURN_END reaction window closes. Advances to next player (or Joukahainen’s Challenge player)
 * or ends the Summer if all players passed consecutively.
 */
export function completeSummerTurn(state, nextTurnPlayerId = null, events = null) {
  state.lastSummerPlay = null;
  state.turnCount += 1;

  if (nextTurnPlayerId) {
    const idx = getPlayerIndex(state, nextTurnPlayerId);
    if (idx >= 0) {
      state.consecutivePasses = 0;
      state.currentPlayerIndex = idx;
      startSummerTurn(state, events);
      return;
    }
  }

  if (state.consecutivePasses >= state.players.length) {
    endSummer(state, events);
    return;
  }

  state.currentPlayerIndex = nextSeatIndex(state, state.currentPlayerIndex);
  startSummerTurn(state, events);
}

/**
 * End-of-Summer cleanup:
 * - Discard all remaining Action cards facedown
 * - Keep all Song Tale cards
 * - Return any Homestead card in hand to face-up table pool if player is no longer Leader of its territory
 * - Remove Juhannus marker from board
 * - Increment round and begin Winter Phase
 */
export function endSummer(state, events = null) {
  addLog(state, 'PHASE', `All players passed consecutively. Round ${state.round} Summer ends.`);
  pushEvent(events, 'SUMMER_ENDED', { round: state.round });

  for (const p of state.players) {
    const kept = [];
    for (const cid of p.hand) {
      const def = getCardDef(cid);
      if (!def) continue;
      if (def.type === CARD_TYPE.ACTION) {
        discardCardToZone(state, cid);
      } else if (def.type === CARD_TYPE.RUNE_SONG) {
        kept.push(cid);
      } else if (def.type === CARD_TYPE.HOMESTEAD) {
        const terr = getTerritoryByDef(state, def.territoryId);
        if (terr && getLeaderColor(terr) === p.color) {
          kept.push(cid);
        } else if (!state.availableHomesteads.includes(cid)) {
          state.availableHomesteads.push(cid);
        }
      }
    }
    p.hand = kept;
  }

  // Remove Juhannus marker from the board at end of Summer
  for (const t of Object.values(state.territories)) {
    t.hasJuhannus = false;
    t.juhannusUsed = false;
  }

  state.round += 1;
  beginWinter(state, events);
}
