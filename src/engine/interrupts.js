/**
 * Knot Reaction Window & Pending Choice Queue Manager.
 *
 * Guarantees:
 * - Players are ONLY prompted when they hold a genuinely legal Knot trigger; everyone else auto-passes silently.
 * - Multiple Knot cards may respond to the same trigger in Cranes order.
 * - All continuations (`resume`) are plain JSON objects stored inside `state` so the entire engine
 *   survives JSON serialization (localStorage & Cloudflare Durable Objects) mid-interrupt.
 */

import { CARD_TYPE, getCardDef, worstCard } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';
import { nextInt } from './prng.js';
import {
  addLog,
  deltaSettlersIn,
  discardCardToZone,
  drawRawSongCard,
  gainVerse,
  getActionCardsInHand,
  getAdjacentTerritories,
  getSettlersIn,
  getPlayer,
  getPlayerByColor,
  getPlayerIndex,
  getTerritory,
  getTerritoryByDef,
  nextSeatIndex,
  placeSettlers,
  pushEvent,
  removeCardFromHand,
  removeSettler,
} from './gameState.js';
import {
  afterManeuver,
  beginFeudResolution,
  getExposedCount,
  getShelteredTotal,
  promptNextManeuver,
  startFeud,
} from './feud.js';
import {
  resolveSummerCardPlay,
  resolveLouhiFeud,
  triggerGatesOfTirNaNog,
  continueMovementBatch,
} from './cardResolver.js';
import { beginSummer, completeSummerTurn, finishSummerTurn } from './summer.js';

/**
 * Returns the legal Knot card IDs that `player` may play in the currently open `state.reaction` window.
 */
export function getLegalReactionCards(state, player) {
  const w = state.reaction;
  if (!w || !player) return [];
  const used = w.usedCards || [];
  const list = [];

  const offer = (cardId, cond = true) => {
    if (cond && player.hand.includes(cardId) && !used.includes(cardId) && !list.includes(cardId)) {
      list.push(cardId);
    }
  };

  const subjectCard = w.subjectCardId;
  const subjectDef = subjectCard ? getCardDef(subjectCard) : null;

  switch (w.trigger) {
    case 'COUNTER_PLAY': {
      if (player.id !== w.subjectPlayerId && !w.countered && subjectDef) {
        if (subjectDef.type === CARD_TYPE.ACTION) {
          offer('action.binding_spell', true);
        } else if (
          subjectDef.type === CARD_TYPE.RUNE_SONG ||
          subjectDef.type === CARD_TYPE.HOMESTEAD
        ) {
          offer('song.ukko_the_thunderer', true);
        }
      }
      break;
    }

    case 'TURN_END': {
      // Only fire "After you play a Summer card..." if player played an uncountered Summer card!
      if (player.id === w.subjectPlayerId && subjectCard && subjectDef) {
        offer(
          'homestead.rapids',
          player.settlerReserve > 0 &&
            Object.values(state.territories).some((t) => getSettlersIn(t, player.color) > 0)
        );
        offer('homestead.archipelago', Boolean(state.setAsideActionCard));
        offer(
          'homestead.tar_kiln',
          state.players.some((o) => o.id !== player.id && getActionCardsInHand(o).length > 0)
        );
        offer('homestead.hidden_lake', findHiddenLakeSources(state).length > 0);

        if (subjectDef.type === CARD_TYPE.RUNE_SONG) {
          offer('homestead.spruce_wood', true);
          const inDiscard = state.songDiscard.includes(subjectCard);
          const sc = getTerritoryByDef(state, 'territory.rock_paintings');
          offer('homestead.rock_paintings', inDiscard && Boolean(sc && getSettlersIn(sc, player.color) > 0));
          offer('action.forge_hand', inDiscard);
        }
      }
      if (player.id !== w.subjectPlayerId) {
        offer(
          'song.ilmarinen_the_smith',
          Boolean(
            subjectDef &&
              subjectDef.type === CARD_TYPE.ACTION &&
              state.actionDiscard.includes(subjectCard)
          )
        );
        offer('song.joukahainens_challenge', !w.nextTurnPlayerId);
      }
      break;
    }

    case 'AFTER_STRIKE': {
      if (player.id === w.subjectPlayerId && !(state.feud && state.feud.noKnots)) {
        offer('song.lemminkainens_boast', state.versesRemaining > 0);
        offer('action.ambush', Boolean(w.targetPlayerId));
        offer('action.kantele_player', Boolean(w.removedOpposing) && state.versesRemaining > 0);
      }
      break;
    }

    case 'AFTER_DUEL': {
      if (player.id === w.subjectPlayerId && !(state.feud && state.feud.noKnots)) {
        offer('action.kantele_player', Boolean(w.removedOpposing) && state.versesRemaining > 0);
      }
      break;
    }

    case 'HILLFORTS_END': {
      const c = state.feud;
      if (c && !c.noKnots && getShelteredTotal(c) > 0) {
        const t = getTerritory(state, c.territoryId);
        offer('song.kullervos_rage', Boolean(t) && getSettlersIn(t, player.color) > 0);
      }
      break;
    }

    case 'RESOLUTION_START': {
      if (state.feud && !state.feud.noKnots) {
        const t = getTerritory(state, state.feud.territoryId);
        if (t && t.defId === 'territory.esker') {
          offer('homestead.esker', true);
        }
      }
      break;
    }

    case 'DRAFT_END': {
      offer(
        'song.the_bleeding_brush',
        Boolean(state.setAsideActionCard) && getActionCardsInHand(player).length > 0
      );
      break;
    }

    case 'FELLS_ENTRY': {
      if (player.id === w.subjectPlayerId && !(state.feud && state.feud.noKnots)) {
        offer('homestead.fells', true);
      }
      break;
    }

    case 'SONG_DRAW_MODIFIER': {
      if (player.id === w.subjectPlayerId && !(state.feud && state.feud.noKnots)) {
        if (w.context?.source === 'RIVER_OF_TUONELA') {
          offer('homestead.river_of_tuonela', true);
        }
        offer('homestead.hay_field', true);
      }
      break;
    }
  }

  return list;
}

export function findHiddenLakeSources(state) {
  const vale = getTerritoryByDef(state, 'territory.hidden_lake');
  if (!vale) return [];
  const results = [];
  for (const adj of getAdjacentTerritories(state, vale)) {
    for (const [color, cnt] of Object.entries(adj.settlers || {})) {
      if (cnt > 0) results.push({ fromTerritoryId: adj.id, color });
    }
  }
  return results;
}

/**
 * Opens a reaction window (saving any outer active window onto `state.reactionStack` if nested).
 */
export function openReactionWindow(state, config, events = null) {
  if (state.reaction) {
    state.reactionStack.push(state.reaction);
  }
  state.reaction = {
    trigger: config.trigger,
    queue: [...(config.queue || [])],
    subjectPlayerId: config.subjectPlayerId || null,
    subjectCardId: config.subjectCardId || null,
    heldPlay: config.heldPlay || null,
    declaredSummary: config.declaredSummary || null,
    countered: false,
    removedOpposing: Boolean(config.removedOpposing),
    targetPlayerId: config.targetPlayerId || null,
    nextTurnPlayerId: null,
    usedCards: [],
    context: config.context || null,
  };
  continueReaction(state, events);
}

/**
 * Advances the active reaction window, auto-passing any player without legal triggers.
 */
export function continueReaction(state, events = null) {
  const w = state.reaction;
  if (!w) return;

  while (w.queue.length > 0) {
    const pid = w.queue[0];
    const p = getPlayer(state, pid);
    if (p && getLegalReactionCards(state, p).length > 0) {
      state.pending = { kind: 'REACTION', playerId: pid };
      return;
    }
    w.queue.shift();
  }

  // Queue empty -> close this window and pop any outer reaction window if present
  state.reaction = state.reactionStack.length > 0 ? state.reactionStack.pop() : null;
  closeReactionWindow(state, w, events);
}

export function continueReactionOrResume(state, resume, events = null) {
  if (!resume) return;
  switch (resume.kind) {
    case 'CONTINUE_REACTION':
      continueReaction(state, events);
      return;
    case 'FINISH_SUMMER_TURN':
      if (state.feud) return;
      finishSummerTurn(state, events);
      return;
    case 'AFTER_FEUD_MANEUVER':
      afterManeuver(state, events);
      return;
    case 'CONTINUE_MOVE_BATCH':
      continueMovementBatch(state, resume.batch, events);
      return;
    case 'MAIDEN_REMOVE_SETTLER': {
      const player = getPlayer(state, resume.playerId);
      if (player) {
        let own = resume.preferredTerritoryId ? getTerritory(state, resume.preferredTerritoryId) : null;
        if (!own || getSettlersIn(own, player.color) <= 0) {
          own = Object.values(state.territories)
            .filter((t) => getSettlersIn(t, player.color) > 0)
            .sort((a, b) => getSettlersIn(b, player.color) - getSettlersIn(a, player.color))[0];
        }
        if (own) removeSettler(state, own, player.color, events);
      }
      finishSummerTurn(state, events);
      return;
    }
    case 'CONTINUE_TIR_NA_NOG':
      triggerGatesOfTirNaNog(
        state,
        resume.territoryId,
        events,
        resume.remainingPlayerIds,
        resume.afterTirNaNog
      );
      return;
    case 'LOUHI_FEUD': {
      const p = getPlayer(state, resume.playerId);
      if (!p || !resolveLouhiFeud(state, p, resume.payload || {}, events)) {
        finishSummerTurn(state, events);
      }
      return;
    }
    case 'START_SUMMER_TURN': {
      const current = state.players[state.currentPlayerIndex];
      state.pending = { kind: 'SUMMER_TURN', playerId: current.id };
      return;
    }
    default:
      return;
  }
}

function closeReactionWindow(state, w, events) {
  switch (w.trigger) {
    case 'COUNTER_PLAY': {
      const subject = getPlayer(state, w.subjectPlayerId);
      const cardDef = getCardDef(w.subjectCardId);
      if (w.countered) {
        discardCardToZone(state, w.subjectCardId);
        if (state.lastSummerPlay) {
          state.lastSummerPlay.countered = true;
        }
        addLog(
          state,
          'CARD',
          `${subject.name}'s ${cardDef.name} was canceled and discarded!`
        );
        pushEvent(events, 'CARD_CANCELED', {
          playerId: subject.id,
          cardId: w.subjectCardId,
        });
        finishSummerTurn(state, events);
      } else {
        resolveSummerCardPlay(state, subject, w.subjectCardId, w.heldPlay?.payload || {}, events);
      }
      return;
    }

    case 'TURN_END': {
      completeSummerTurn(state, w.nextTurnPlayerId, events);
      return;
    }

    case 'AFTER_STRIKE':
    case 'AFTER_DUEL': {
      afterManeuver(state, events);
      return;
    }

    case 'HILLFORTS_END': {
      if (state.feud) beginFeudResolution(state, events);
      return;
    }

    case 'RESOLUTION_START': {
      promptNextManeuver(state, events);
      return;
    }

    case 'DRAFT_END': {
      beginSummer(state, events);
      return;
    }

    case 'FELLS_ENTRY': {
      const ctx = w.context;
      const mover = getPlayer(state, ctx.moverId);
      const territory = getTerritory(state, ctx.territoryId);
      if (w.countered) {
        // Ignored via Fells Homestead!
        addLog(state, 'CARD', `${mover.name} ignored the Fells entry penalty.`);
        continueReactionOrResume(state, ctx.resume, events);
        return;
      }
      // Must pay Fells toll: discard 1 Action card OR remove 1 moving settler
      const actions = getActionCardsInHand(mover);
      if (actions.length === 0) {
        addLog(state, 'TERRITORY', `Fells toll: ${mover.name} removes 1 moving settler.`);
        removeSettler(state, territory, mover.color, events);
        pushEvent(events, 'FELLS_TOLL', {
          playerId: mover.id,
          territoryId: territory.id,
          paid: 'SETTLER',
        });
        continueReactionOrResume(state, ctx.resume, events);
        return;
      }
      state.pendingChoice = {
        kind: 'FELLS_TOLL',
        playerId: mover.id,
        territoryId: territory.id,
        actionCardIds: actions,
        resume: ctx.resume,
      };
      state.pending = { kind: 'CHOICE', playerId: mover.id };
      return;
    }

    case 'SONG_DRAW_MODIFIER': {
      const ctx = w.context;
      const player = getPlayer(state, ctx.playerId);
      const extraDraws = ctx.extraDraws || 0;
      const drawn = [];
      for (let i = 0; i < 1 + extraDraws; i++) {
        const c = drawRawSongCard(state, events);
        if (c) drawn.push(c);
      }
      if (drawn.length === 0) {
        continueReactionOrResume(state, ctx.resume, events);
        return;
      }
      if (drawn.length === 1) {
        player.hand.push(drawn[0]);
        addLog(state, 'CARD', `${player.name} drew a Rune Song card.`);
        pushEvent(events, 'DREW_SONG', { playerId: player.id, cardId: drawn[0] });
        continueReactionOrResume(state, ctx.resume, events);
        return;
      }
      // Multiple drawn via Hay Field / River of Tuonela Homestead -> prompt player to keep 1
      state.pendingChoice = {
        kind: 'CHOOSE_SONG_KEEP',
        playerId: player.id,
        cards: drawn,
        sourceName: ctx.source === 'RIVER_OF_TUONELA' ? 'River of Tuonela' : 'Hay Field',
        resume: ctx.resume,
      };
      state.pending = { kind: 'CHOICE', playerId: player.id };
      return;
    }
  }
}

/**
 * Initiates a Fells entry check (Homestead Knot -> Choice -> Resume).
 */
export function handleFellsEntry(state, mover, territory, movedAmount, resume, events = null) {
  if (!territory || territory.defId !== 'territory.fells' || movedAmount <= 0) {
    continueReactionOrResume(state, resume, events);
    return;
  }
  openReactionWindow(
    state,
    {
      trigger: 'FELLS_ENTRY',
      queue: [mover.id],
      subjectPlayerId: mover.id,
      context: {
        moverId: mover.id,
        territoryId: territory.id,
        movedAmount,
        resume,
      },
    },
    events
  );
}

/**
 * Draws 1 Rune Song for `player`, offering Hay Field (or River of Tuonela) Knot if held, then resumes `resume`.
 */
export function drawSongWithModifiers(state, player, resume, events = null, source = 'NORMAL') {
  openReactionWindow(
    state,
    {
      trigger: 'SONG_DRAW_MODIFIER',
      queue: [player.id],
      subjectPlayerId: player.id,
      context: {
        playerId: player.id,
        source,
        extraDraws: 0,
        resume,
      },
    },
    events
  );
}

/**
 * Handles `{ type: 'REACT', payload: { pass?: boolean, cardId?, ...targets } }`
 */
export function applyReactionAction(state, playerId, payload = {}, events = null) {
  const w = state.reaction;
  if (!w || state.pending?.kind !== 'REACTION') {
    throw new Error('No reaction window is currently open.');
  }
  if (state.pending.playerId !== playerId || w.queue[0] !== playerId) {
    throw new Error(`It is not ${playerId}'s turn to react.`);
  }

  const player = getPlayer(state, playerId);

  if (payload.pass || !payload.cardId) {
    w.queue.shift();
    continueReaction(state, events);
    return;
  }

  const cardId = payload.cardId;
  const legal = getLegalReactionCards(state, player);
  if (!legal.includes(cardId)) {
    throw new Error(`Card ${cardId} cannot be played in this reaction window.`);
  }

  const def = getCardDef(cardId);
  removeCardFromHand(player, cardId);
  w.usedCards.push(cardId);
  addLog(state, 'CARD', `${player.name} reacted with ${def.name} (Knot)!`);
  pushEvent(events, 'CARD_PLAYED', { playerId, cardId, knot: true });

  const pausedForChoice = applyWindowKnotEffect(state, player, cardId, payload, w, events);
  discardCardToZone(state, cardId);

  if (w.trigger === 'COUNTER_PLAY') {
    w.queue = [];
  } else if (w.trigger === 'FELLS_ENTRY') {
    w.queue = [];
  }

  if (pausedForChoice || state.pendingChoice || state.phase === 'GAME_OVER') {
    return;
  }

  continueReaction(state, events);
}

/**
 * Executes a Knot effect inside a reaction window. Returns true if a sub-choice/nested reaction paused flow.
 */
function applyWindowKnotEffect(state, player, cardId, payload, w, events) {
  switch (cardId) {
    case 'action.binding_spell':
    case 'song.ukko_the_thunderer': {
      w.countered = true;
      return false;
    }

    case 'homestead.fells': {
      w.countered = true;
      return false;
    }

    case 'homestead.hay_field':
    case 'homestead.river_of_tuonela': {
      w.context.extraDraws = (w.context.extraDraws || 0) + 1;
      return false;
    }

    case 'homestead.rapids': {
      let target = payload.territoryId ? getTerritory(state, payload.territoryId) : null;
      if (!target || getSettlersIn(target, player.color) <= 0) {
        target = Object.values(state.territories)
          .filter((t) => getSettlersIn(t, player.color) > 0)
          .sort((a, b) => getSettlersIn(a, player.color) - getSettlersIn(b, player.color) || a.id.localeCompare(b.id))[0];
      }
      if (target) placeSettlers(state, player, target, 1, events);
      return false;
    }

    case 'homestead.archipelago':
    case 'song.the_bleeding_brush': {
      if (!state.setAsideActionCard) return false;
      const aside = state.setAsideActionCard;
      state.setAsideActionCard = null;
      player.hand.push(aside);
      addLog(state, 'CARD', `${player.name} took the set-aside Village card.`);
      pushEvent(events, 'TOOK_SET_ASIDE', { playerId: player.id, cardId: aside });

      const actions = getActionCardsInHand(player);
      if (payload.giveBackCardId && actions.includes(payload.giveBackCardId)) {
        removeCardFromHand(player, payload.giveBackCardId);
        state.setAsideActionCard = payload.giveBackCardId;
        addLog(state, 'CARD', `${player.name} set aside 1 Village card.`);
        pushEvent(events, 'SET_ASIDE', { playerId: player.id, cardId: payload.giveBackCardId });
        return false;
      }
      if (actions.length === 1) {
        removeCardFromHand(player, actions[0]);
        state.setAsideActionCard = actions[0];
        return false;
      }
      if (actions.length > 1) {
        state.pendingChoice = {
          kind: 'CHOOSE_ACTION_SWAP',
          mode: 'SET_ASIDE',
          playerId: player.id,
          sourceName: getCardDef(cardId).name,
          actionCardIds: actions,
          resume: { kind: 'CONTINUE_REACTION' },
        };
        state.pending = { kind: 'CHOICE', playerId: player.id };
        return true;
      }
      return false;
    }

    case 'homestead.tar_kiln': {
      const candidates = state.players.filter(
        (o) => o.id !== player.id && getActionCardsInHand(o).length > 0
      );
      if (candidates.length === 0) return false;
      const victim =
        (payload.targetPlayerId && candidates.find((o) => o.id === payload.targetPlayerId)) ||
        candidates.sort((a, b) => getActionCardsInHand(b).length - getActionCardsInHand(a).length)[0];
      const victimActions = getActionCardsInHand(victim);
      const stolen = victimActions[nextInt(state, victimActions.length)];
      removeCardFromHand(victim, stolen);
      player.hand.push(stolen);
      addLog(state, 'CARD', `${player.name} took a random Village card from ${victim.name} (Tar Kiln).`);
      pushEvent(events, 'CARD_TAKEN', { playerId: player.id, fromPlayerId: victim.id, cardId: stolen });

      const myActions = getActionCardsInHand(player);
      if (payload.giveBackCardId && myActions.includes(payload.giveBackCardId)) {
        removeCardFromHand(player, payload.giveBackCardId);
        victim.hand.push(payload.giveBackCardId);
        addLog(state, 'CARD', `${player.name} gave 1 Village card back to ${victim.name}.`);
        pushEvent(events, 'CARD_GIVEN', {
          playerId: player.id,
          toPlayerId: victim.id,
          cardId: payload.giveBackCardId,
        });
        return false;
      }
      if (myActions.length === 1) {
        removeCardFromHand(player, myActions[0]);
        victim.hand.push(myActions[0]);
        return false;
      }
      if (myActions.length > 1) {
        state.pendingChoice = {
          kind: 'CHOOSE_ACTION_SWAP',
          mode: 'GIVE_PLAYER',
          targetPlayerId: victim.id,
          playerId: player.id,
          sourceName: 'Tar Kiln',
          actionCardIds: myActions,
          resume: { kind: 'CONTINUE_REACTION' },
        };
        state.pending = { kind: 'CHOICE', playerId: player.id };
        return true;
      }
      return false;
    }

    case 'homestead.hidden_lake': {
      const vale = getTerritoryByDef(state, 'territory.hidden_lake');
      if (!vale) return false;
      const sources = findHiddenLakeSources(state);
      if (sources.length === 0) return false;

      let chosen = null;
      if (payload.fromTerritoryId) {
        chosen = sources.find(
          (s) =>
            s.fromTerritoryId === payload.fromTerritoryId &&
            (!payload.targetColor || s.color === payload.targetColor)
        );
      }
      if (!chosen) {
        chosen =
          sources.find((s) => s.color === player.color) || sources[0];
      }
      const fromT = getTerritory(state, chosen.fromTerritoryId);
      deltaSettlersIn(fromT, chosen.color, -1);
      deltaSettlersIn(vale, chosen.color, 1);
      const owner = getPlayerByColor(state, chosen.color);
      addLog(
        state,
        'SETTLERS',
        `Hidden Lake pulled 1 settler of ${owner ? owner.name : chosen.color} into Hidden Lake (no feud).`
      );
      pushEvent(events, 'SETTLERS_MOVED', {
        playerId: owner?.id || null,
        fromTerritoryId: fromT.id,
        toTerritoryId: vale.id,
        amount: 1,
      });
      return false;
    }

    case 'homestead.spruce_wood': {
      drawSongWithModifiers(state, player, { kind: 'CONTINUE_REACTION' }, events);
      return true;
    }

    case 'homestead.rock_paintings': {
      const sc = getTerritoryByDef(state, 'territory.rock_paintings');
      if (sc && getSettlersIn(sc, player.color) > 0) {
        removeSettler(state, sc, player.color, events);
        const idx = state.songDiscard.indexOf(w.subjectCardId);
        if (idx >= 0) {
          state.songDiscard.splice(idx, 1);
          player.hand.push(w.subjectCardId);
          addLog(
            state,
            'CARD',
            `${player.name} reclaimed ${getCardDef(w.subjectCardId).name} via Rock Paintings.`
          );
          pushEvent(events, 'CARD_RECLAIMED', { playerId: player.id, cardId: w.subjectCardId });
        }
      }
      return false;
    }

    case 'action.forge_hand': {
      const idx = state.songDiscard.indexOf(w.subjectCardId);
      if (idx >= 0) {
        state.songDiscard.splice(idx, 1);
        const recipient =
          (payload.targetPlayerId &&
            state.players.find((o) => o.id === payload.targetPlayerId && o.id !== player.id)) ||
          state.players[nextSeatIndex(state, getPlayerIndex(state, player.id))];
        recipient.hand.push(w.subjectCardId);
        addLog(
          state,
          'CARD',
          `${player.name} gifted ${getCardDef(w.subjectCardId).name} to ${recipient.name} via Trade for Song.`
        );
        pushEvent(events, 'CARD_GIVEN', {
          playerId: player.id,
          toPlayerId: recipient.id,
          cardId: w.subjectCardId,
        });
      }
      gainVerse(state, player, events);
      return false;
    }

    case 'song.ilmarinen_the_smith': {
      const idx = state.actionDiscard.indexOf(w.subjectCardId);
      if (idx >= 0) {
        state.actionDiscard.splice(idx, 1);
        player.hand.push(w.subjectCardId);
        addLog(
          state,
          'CARD',
          `${player.name} took ${getCardDef(w.subjectCardId).name} into hand via Ilmarinen the Smith!`
        );
        pushEvent(events, 'CARD_RECLAIMED', { playerId: player.id, cardId: w.subjectCardId });
      }
      return false;
    }

    case 'song.joukahainens_challenge': {
      w.nextTurnPlayerId = player.id;
      addLog(state, 'CARD', `${player.name} will take the next turn via Joukahainen’s Challenge!`);
      return false;
    }

    case 'song.lemminkainens_boast':
    case 'action.kantele_player': {
      gainVerse(state, player, events);
      return false;
    }

    case 'action.ambush': {
      const victim = getPlayer(state, w.targetPlayerId);
      if (!victim) return false;
      const vActions = getActionCardsInHand(victim);
      if (vActions.length > 0) {
        const stolen = vActions[nextInt(state, vActions.length)];
        removeCardFromHand(victim, stolen);
        player.hand.push(stolen);
        addLog(state, 'CARD', `${player.name} ambushed ${victim.name} and took a random Village card!`);
        pushEvent(events, 'CARD_TAKEN', {
          playerId: player.id,
          fromPlayerId: victim.id,
          cardId: stolen,
        });
      } else if (state.feud && getExposedCount(state, state.feud, victim.color) > 0) {
        const t = getTerritory(state, state.feud.territoryId);
        removeSettler(state, t, victim.color, events);
      }
      return false;
    }

    case 'song.kullervos_rage': {
      const feud = state.feud;
      if (!feud) return false;
      feud.sheltered = {};
      addLog(state, 'FEUD', 'Kullervo’s Rage forces all sheltered settlers out of Hillforts!');
      pushEvent(events, 'SHELTER_BROKEN', { territoryId: feud.territoryId });
      w.queue = [];
      return false;
    }

    case 'homestead.esker': {
      const feud = state.feud;
      if (!feud) return false;
      const chosen =
        (payload.targetPlayerId &&
          state.players.find(
            (o) => o.id === payload.targetPlayerId && getExposedCount(state, feud, o.color) > 0
          )) ||
        (getExposedCount(state, feud, player.color) > 0
          ? player
          : state.players.find((o) => getExposedCount(state, feud, o.color) > 0));
      if (chosen) {
        feud.nextManeuverPlayerId = chosen.id;
        addLog(state, 'FEUD', `Esker Homestead: ${chosen.name} makes the first maneuver.`);
      }
      return false;
    }

    default:
      return false;
  }
}

/**
 * Handles `{ type: 'RESOLVE_CHOICE', payload }` for `state.pendingChoice`.
 */
export function applyPendingChoice(state, playerId, payload = {}, events = null) {
  const choice = state.pendingChoice;
  if (!choice || state.pending?.kind !== 'CHOICE') {
    throw new Error('No pending choice to resolve.');
  }
  if (choice.playerId !== playerId) {
    throw new Error(`It is not ${playerId}'s turn to make this choice.`);
  }

  const player = getPlayer(state, playerId);

  switch (choice.kind) {
    case 'FELLS_TOLL': {
      const territory = getTerritory(state, choice.territoryId);
      const mode = payload.choice || 'REMOVE_SETTLER';
      if (mode === 'DISCARD_ACTION') {
        const cid = payload.cardId;
        const actions = getActionCardsInHand(player);
        if (!cid || !actions.includes(cid)) {
          throw new Error(`Must choose a valid Village card from your hand to discard.`);
        }
        removeCardFromHand(player, cid);
        discardCardToZone(state, cid);
        addLog(state, 'TERRITORY', `Fells toll: ${player.name} discarded a Village card.`);
        pushEvent(events, 'FELLS_TOLL', {
          playerId,
          territoryId: territory.id,
          paid: 'ACTION',
          cardId: cid,
        });
      } else if (mode === 'REMOVE_SETTLER') {
        removeSettler(state, territory, player.color, events);
        addLog(state, 'TERRITORY', `Fells toll: ${player.name} removed 1 moving settler.`);
        pushEvent(events, 'FELLS_TOLL', {
          playerId,
          territoryId: territory.id,
          paid: 'SETTLER',
        });
      } else {
        throw new Error(`Invalid Fells toll choice: ${mode}`);
      }
      const resume = choice.resume;
      state.pendingChoice = null;
      continueReactionOrResume(state, resume, events);
      return;
    }

    case 'CHOOSE_SONG_KEEP': {
      const cid = payload.cardId;
      if (!cid || !choice.cards.includes(cid)) {
        throw new Error(`Must choose one of the drawn Rune Song cards to keep.`);
      }
      player.hand.push(cid);
      for (const other of choice.cards) {
        if (other !== cid) {
          discardCardToZone(state, other);
        }
      }
      addLog(
        state,
        'CARD',
        `${player.name} kept 1 Rune Song (${choice.sourceName}) and discarded ${choice.cards.length - 1}.`
      );
      pushEvent(events, 'DREW_SONG', { playerId, cardId: cid });
      const resume = choice.resume;
      state.pendingChoice = null;
      continueReactionOrResume(state, resume, events);
      return;
    }

    case 'CHOOSE_ACTION_SWAP': {
      const cid = payload.cardId;
      const actions = getActionCardsInHand(player);
      if (!cid || !actions.includes(cid)) {
        throw new Error('Must select a Village card from your hand.');
      }
      removeCardFromHand(player, cid);
      if (choice.mode === 'SET_ASIDE') {
        state.setAsideActionCard = cid;
        addLog(state, 'CARD', `${player.name} set aside 1 Village card.`);
        pushEvent(events, 'SET_ASIDE', { playerId, cardId: cid });
      } else if (choice.mode === 'GIVE_PLAYER') {
        const target = getPlayer(state, choice.targetPlayerId);
        target.hand.push(cid);
        addLog(state, 'CARD', `${player.name} gave 1 Village card to ${target.name}.`);
        pushEvent(events, 'CARD_GIVEN', { playerId, toPlayerId: target.id, cardId: cid });
      }
      const resume = choice.resume;
      state.pendingChoice = null;
      continueReactionOrResume(state, resume, events);
      return;
    }

    case 'CHOOSE_MAEVE_RETURN': {
      const cid = payload.cardId;
      const actions = getActionCardsInHand(player);
      if (!cid || !actions.includes(cid)) {
        throw new Error('Must select a Village card from your hand to return.');
      }
      const nextTargetId = choice.recipientIds[0];
      const recipient = getPlayer(state, nextTargetId);
      removeCardFromHand(player, cid);
      recipient.hand.push(cid);
      addLog(state, 'CARD', `${player.name} returned 1 Village card to ${recipient.name}.`);
      pushEvent(events, 'CARD_GIVEN', { playerId, toPlayerId: recipient.id, cardId: cid });

      const remaining = choice.recipientIds.slice(1);
      const remActions = getActionCardsInHand(player);
      if (remaining.length > 0 && remActions.length > 0) {
        if (remActions.length === 1 && remaining.length === 1) {
          const lastRecipient = getPlayer(state, remaining[0]);
          const only = remActions[0];
          removeCardFromHand(player, only);
          lastRecipient.hand.push(only);
          const resume = choice.resume;
          state.pendingChoice = null;
          continueReactionOrResume(state, resume, events);
          return;
        }
        state.pendingChoice = {
          ...choice,
          recipientIds: remaining,
          actionCardIds: remActions,
        };
        state.pending = { kind: 'CHOICE', playerId };
        return;
      }

      const resume = choice.resume;
      state.pendingChoice = null;
      continueReactionOrResume(state, resume, events);
      return;
    }

    case 'ZERO_SETTLERS_RECOVERY': {
      const territory = getTerritory(state, payload.territoryId);
      if (!territory) {
        throw new Error('Must choose a valid territory to place your recovery settler.');
      }
      placeSettlers(state, player, territory, 1, events);
      const rem = choice.remaining - 1;
      if (rem > 0 && player.settlerReserve > 0) {
        state.pendingChoice = {
          ...choice,
          remaining: rem,
        };
        state.pending = { kind: 'CHOICE', playerId };
        return;
      }
      const resume = choice.resume;
      state.pendingChoice = null;
      continueReactionOrResume(state, resume, events);
      return;
    }

    default:
      throw new Error(`Unknown pending choice kind: ${choice.kind}`);
  }
}
