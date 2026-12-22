/**
 * Triskel Reaction Window & Pending Choice Queue Manager.
 *
 * Guarantees:
 * - Players are ONLY prompted when they hold a genuinely legal Triskel trigger; everyone else auto-passes silently.
 * - Multiple Triskel cards may respond to the same trigger in Cranes order.
 * - All continuations (`resume`) are plain JSON objects stored inside `state` so the entire engine
 *   survives JSON serialization (localStorage & Cloudflare Durable Objects) mid-interrupt.
 */

import { CARD_TYPE, getCardDef, worstCard } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';
import { nextInt } from './prng.js';
import {
  addLog,
  deltaClansIn,
  discardCardToZone,
  drawRawEpicCard,
  gainDeed,
  getActionCardsInHand,
  getAdjacentTerritories,
  getClansIn,
  getPlayer,
  getPlayerByColor,
  getPlayerIndex,
  getTerritory,
  getTerritoryByDef,
  nextSeatIndex,
  placeClans,
  pushEvent,
  removeCardFromHand,
  removeClan,
} from './gameState.js';
import {
  afterManeuver,
  beginClashResolution,
  getExposedCount,
  getShelteredTotal,
  promptNextManeuver,
  startClash,
} from './clash.js';
import {
  resolveSeasonCardPlay,
  resolveMorriganClash,
  triggerGatesOfTirNaNog,
  continueMovementBatch,
} from './cardResolver.js';
import { beginSeason, completeSeasonTurn, finishSeasonTurn } from './season.js';

/**
 * Returns the legal Triskel card IDs that `player` may play in the currently open `state.reaction` window.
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
          subjectDef.type === CARD_TYPE.EPIC_TALE ||
          subjectDef.type === CARD_TYPE.ADVANTAGE
        ) {
          offer('epic.ukko_the_thunderer', true);
        }
      }
      break;
    }

    case 'TURN_END': {
      // Only fire "After you play a Season card..." if player played an uncountered Season card!
      if (player.id === w.subjectPlayerId && subjectCard && subjectDef) {
        offer(
          'advantage.rapids',
          player.clanReserve > 0 &&
            Object.values(state.territories).some((t) => getClansIn(t, player.color) > 0)
        );
        offer('advantage.archipelago', Boolean(state.setAsideActionCard));
        offer(
          'advantage.tar_kiln',
          state.players.some((o) => o.id !== player.id && getActionCardsInHand(o).length > 0)
        );
        offer('advantage.hidden_lake', findLostValeSources(state).length > 0);

        if (subjectDef.type === CARD_TYPE.EPIC_TALE) {
          offer('advantage.spruce_wood', true);
          const inDiscard = state.epicDiscard.includes(subjectCard);
          const sc = getTerritoryByDef(state, 'territory.rock_paintings');
          offer('advantage.rock_paintings', inDiscard && Boolean(sc && getClansIn(sc, player.color) > 0));
          offer('action.forge_hand', inDiscard);
        }
      }
      if (player.id !== w.subjectPlayerId) {
        offer(
          'epic.ilmarinen_the_smith',
          Boolean(
            subjectDef &&
              subjectDef.type === CARD_TYPE.ACTION &&
              state.actionDiscard.includes(subjectCard)
          )
        );
        offer('epic.joukahainens_challenge', !w.nextTurnPlayerId);
      }
      break;
    }

    case 'AFTER_ATTACK': {
      if (player.id === w.subjectPlayerId && !(state.clash && state.clash.noTriskels)) {
        offer('epic.lemminkainens_boast', state.deedsRemaining > 0);
        offer('action.ambush', Boolean(w.targetPlayerId));
        offer('action.kantele_player', Boolean(w.removedOpposing) && state.deedsRemaining > 0);
      }
      break;
    }

    case 'AFTER_DUEL': {
      if (player.id === w.subjectPlayerId && !(state.clash && state.clash.noTriskels)) {
        offer('action.kantele_player', Boolean(w.removedOpposing) && state.deedsRemaining > 0);
      }
      break;
    }

    case 'CITADELS_END': {
      const c = state.clash;
      if (c && !c.noTriskels && getShelteredTotal(c) > 0) {
        const t = getTerritory(state, c.territoryId);
        offer('epic.kullervos_rage', Boolean(t) && getClansIn(t, player.color) > 0);
      }
      break;
    }

    case 'RESOLUTION_START': {
      if (state.clash && !state.clash.noTriskels) {
        const t = getTerritory(state, state.clash.territoryId);
        if (t && t.defId === 'territory.esker') {
          offer('advantage.esker', true);
        }
      }
      break;
    }

    case 'DRAFT_END': {
      offer(
        'epic.the_bleeding_brush',
        Boolean(state.setAsideActionCard) && getActionCardsInHand(player).length > 0
      );
      break;
    }

    case 'FELLS_ENTRY': {
      if (player.id === w.subjectPlayerId && !(state.clash && state.clash.noTriskels)) {
        offer('advantage.fells', true);
      }
      break;
    }

    case 'EPIC_DRAW_MODIFIER': {
      if (player.id === w.subjectPlayerId && !(state.clash && state.clash.noTriskels)) {
        if (w.context?.source === 'RIVER_OF_TUONELA') {
          offer('advantage.river_of_tuonela', true);
        }
        offer('advantage.hay_field', true);
      }
      break;
    }
  }

  return list;
}

export function findLostValeSources(state) {
  const vale = getTerritoryByDef(state, 'territory.hidden_lake');
  if (!vale) return [];
  const results = [];
  for (const adj of getAdjacentTerritories(state, vale)) {
    for (const [color, cnt] of Object.entries(adj.clans || {})) {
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
    case 'FINISH_SEASON_TURN':
      if (state.clash) return;
      finishSeasonTurn(state, events);
      return;
    case 'AFTER_CLASH_MANEUVER':
      afterManeuver(state, events);
      return;
    case 'CONTINUE_MOVE_BATCH':
      continueMovementBatch(state, resume.batch, events);
      return;
    case 'DEIRDRE_REMOVE_CLAN': {
      const player = getPlayer(state, resume.playerId);
      if (player) {
        let own = resume.preferredTerritoryId ? getTerritory(state, resume.preferredTerritoryId) : null;
        if (!own || getClansIn(own, player.color) <= 0) {
          own = Object.values(state.territories)
            .filter((t) => getClansIn(t, player.color) > 0)
            .sort((a, b) => getClansIn(b, player.color) - getClansIn(a, player.color))[0];
        }
        if (own) removeClan(state, own, player.color, events);
      }
      finishSeasonTurn(state, events);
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
    case 'MORRIGAN_CLASH': {
      const p = getPlayer(state, resume.playerId);
      if (!p || !resolveMorriganClash(state, p, resume.payload || {}, events)) {
        finishSeasonTurn(state, events);
      }
      return;
    }
    case 'START_SEASON_TURN': {
      const current = state.players[state.currentPlayerIndex];
      state.pending = { kind: 'SEASON_TURN', playerId: current.id };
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
        if (state.lastSeasonPlay) {
          state.lastSeasonPlay.countered = true;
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
        finishSeasonTurn(state, events);
      } else {
        resolveSeasonCardPlay(state, subject, w.subjectCardId, w.heldPlay?.payload || {}, events);
      }
      return;
    }

    case 'TURN_END': {
      completeSeasonTurn(state, w.nextTurnPlayerId, events);
      return;
    }

    case 'AFTER_ATTACK':
    case 'AFTER_DUEL': {
      afterManeuver(state, events);
      return;
    }

    case 'CITADELS_END': {
      if (state.clash) beginClashResolution(state, events);
      return;
    }

    case 'RESOLUTION_START': {
      promptNextManeuver(state, events);
      return;
    }

    case 'DRAFT_END': {
      beginSeason(state, events);
      return;
    }

    case 'FELLS_ENTRY': {
      const ctx = w.context;
      const mover = getPlayer(state, ctx.moverId);
      const territory = getTerritory(state, ctx.territoryId);
      if (w.countered) {
        // Ignored via Fells Advantage!
        addLog(state, 'CARD', `${mover.name} ignored the Fells entry penalty.`);
        continueReactionOrResume(state, ctx.resume, events);
        return;
      }
      // Must pay Fells toll: discard 1 Action card OR remove 1 moving clan
      const actions = getActionCardsInHand(mover);
      if (actions.length === 0) {
        addLog(state, 'TERRITORY', `Fells toll: ${mover.name} removes 1 moving settler.`);
        removeClan(state, territory, mover.color, events);
        pushEvent(events, 'FELLS_TOLL', {
          playerId: mover.id,
          territoryId: territory.id,
          paid: 'CLAN',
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

    case 'EPIC_DRAW_MODIFIER': {
      const ctx = w.context;
      const player = getPlayer(state, ctx.playerId);
      const extraDraws = ctx.extraDraws || 0;
      const drawn = [];
      for (let i = 0; i < 1 + extraDraws; i++) {
        const c = drawRawEpicCard(state, events);
        if (c) drawn.push(c);
      }
      if (drawn.length === 0) {
        continueReactionOrResume(state, ctx.resume, events);
        return;
      }
      if (drawn.length === 1) {
        player.hand.push(drawn[0]);
        addLog(state, 'CARD', `${player.name} drew a Rune Song card.`);
        pushEvent(events, 'DREW_EPIC', { playerId: player.id, cardId: drawn[0] });
        continueReactionOrResume(state, ctx.resume, events);
        return;
      }
      // Multiple drawn via Hay Field / River of Tuonela Advantage -> prompt player to keep 1
      state.pendingChoice = {
        kind: 'CHOOSE_EPIC_KEEP',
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
 * Initiates a Fells entry check (Advantage Triskel -> Choice -> Resume).
 */
export function handleMountainsEntry(state, mover, territory, movedAmount, resume, events = null) {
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
 * Draws 1 Epic Tale for `player`, offering Hay Field (or River of Tuonela) Triskel if held, then resumes `resume`.
 */
export function drawEpicWithModifiers(state, player, resume, events = null, source = 'NORMAL') {
  openReactionWindow(
    state,
    {
      trigger: 'EPIC_DRAW_MODIFIER',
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
  pushEvent(events, 'CARD_PLAYED', { playerId, cardId, triskel: true });

  const pausedForChoice = applyWindowTriskelEffect(state, player, cardId, payload, w, events);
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
 * Executes a Triskel effect inside a reaction window. Returns true if a sub-choice/nested reaction paused flow.
 */
function applyWindowTriskelEffect(state, player, cardId, payload, w, events) {
  switch (cardId) {
    case 'action.binding_spell':
    case 'epic.ukko_the_thunderer': {
      w.countered = true;
      return false;
    }

    case 'advantage.fells': {
      w.countered = true;
      return false;
    }

    case 'advantage.hay_field':
    case 'advantage.river_of_tuonela': {
      w.context.extraDraws = (w.context.extraDraws || 0) + 1;
      return false;
    }

    case 'advantage.rapids': {
      let target = payload.territoryId ? getTerritory(state, payload.territoryId) : null;
      if (!target || getClansIn(target, player.color) <= 0) {
        target = Object.values(state.territories)
          .filter((t) => getClansIn(t, player.color) > 0)
          .sort((a, b) => getClansIn(a, player.color) - getClansIn(b, player.color) || a.id.localeCompare(b.id))[0];
      }
      if (target) placeClans(state, player, target, 1, events);
      return false;
    }

    case 'advantage.archipelago':
    case 'epic.the_bleeding_brush': {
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

    case 'advantage.tar_kiln': {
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

    case 'advantage.hidden_lake': {
      const vale = getTerritoryByDef(state, 'territory.hidden_lake');
      if (!vale) return false;
      const sources = findLostValeSources(state);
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
      deltaClansIn(fromT, chosen.color, -1);
      deltaClansIn(vale, chosen.color, 1);
      const owner = getPlayerByColor(state, chosen.color);
      addLog(
        state,
        'CLANS',
        `Hidden Lake pulled 1 settler of ${owner ? owner.name : chosen.color} into Hidden Lake (no feud).`
      );
      pushEvent(events, 'CLANS_MOVED', {
        playerId: owner?.id || null,
        fromTerritoryId: fromT.id,
        toTerritoryId: vale.id,
        amount: 1,
      });
      return false;
    }

    case 'advantage.spruce_wood': {
      drawEpicWithModifiers(state, player, { kind: 'CONTINUE_REACTION' }, events);
      return true;
    }

    case 'advantage.rock_paintings': {
      const sc = getTerritoryByDef(state, 'territory.rock_paintings');
      if (sc && getClansIn(sc, player.color) > 0) {
        removeClan(state, sc, player.color, events);
        const idx = state.epicDiscard.indexOf(w.subjectCardId);
        if (idx >= 0) {
          state.epicDiscard.splice(idx, 1);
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
      const idx = state.epicDiscard.indexOf(w.subjectCardId);
      if (idx >= 0) {
        state.epicDiscard.splice(idx, 1);
        const recipient =
          (payload.targetPlayerId &&
            state.players.find((o) => o.id === payload.targetPlayerId && o.id !== player.id)) ||
          state.players[nextSeatIndex(state, getPlayerIndex(state, player.id))];
        recipient.hand.push(w.subjectCardId);
        addLog(
          state,
          'CARD',
          `${player.name} gifted ${getCardDef(w.subjectCardId).name} to ${recipient.name} via Forge Hand.`
        );
        pushEvent(events, 'CARD_GIVEN', {
          playerId: player.id,
          toPlayerId: recipient.id,
          cardId: w.subjectCardId,
        });
      }
      gainDeed(state, player, events);
      return false;
    }

    case 'epic.ilmarinen_the_smith': {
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

    case 'epic.joukahainens_challenge': {
      w.nextTurnPlayerId = player.id;
      addLog(state, 'CARD', `${player.name} will take the next turn via Joukahainen’s Challenge!`);
      return false;
    }

    case 'epic.lemminkainens_boast':
    case 'action.kantele_player': {
      gainDeed(state, player, events);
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
      } else if (state.clash && getExposedCount(state, state.clash, victim.color) > 0) {
        const t = getTerritory(state, state.clash.territoryId);
        removeClan(state, t, victim.color, events);
      }
      return false;
    }

    case 'epic.kullervos_rage': {
      const clash = state.clash;
      if (!clash) return false;
      clash.sheltered = {};
      addLog(state, 'CLASH', 'Kullervo’s Rage forces all sheltered settlers out of Hillforts!');
      pushEvent(events, 'SHELTER_BROKEN', { territoryId: clash.territoryId });
      w.queue = [];
      return false;
    }

    case 'advantage.esker': {
      const clash = state.clash;
      if (!clash) return false;
      const chosen =
        (payload.targetPlayerId &&
          state.players.find(
            (o) => o.id === payload.targetPlayerId && getExposedCount(state, clash, o.color) > 0
          )) ||
        (getExposedCount(state, clash, player.color) > 0
          ? player
          : state.players.find((o) => getExposedCount(state, clash, o.color) > 0));
      if (chosen) {
        clash.nextManeuverPlayerId = chosen.id;
        addLog(state, 'CLASH', `Esker Homestead: ${chosen.name} makes the first maneuver.`);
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
      const mode = payload.choice || 'REMOVE_CLAN';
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
      } else if (mode === 'REMOVE_CLAN') {
        removeClan(state, territory, player.color, events);
        addLog(state, 'TERRITORY', `Fells toll: ${player.name} removed 1 moving settler.`);
        pushEvent(events, 'FELLS_TOLL', {
          playerId,
          territoryId: territory.id,
          paid: 'CLAN',
        });
      } else {
        throw new Error(`Invalid Fells toll choice: ${mode}`);
      }
      const resume = choice.resume;
      state.pendingChoice = null;
      continueReactionOrResume(state, resume, events);
      return;
    }

    case 'CHOOSE_EPIC_KEEP': {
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
      pushEvent(events, 'DREW_EPIC', { playerId, cardId: cid });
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

    case 'ZERO_CLANS_RECOVERY': {
      const territory = getTerritory(state, payload.territoryId);
      if (!territory) {
        throw new Error('Must choose a valid territory to place your recovery settler.');
      }
      placeClans(state, player, territory, 1, events);
      const rem = choice.remaining - 1;
      if (rem > 0 && player.clanReserve > 0) {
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
