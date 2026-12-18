/**
 * Safe bot turn runner shared by the local session and the online room (`src/ai/runBot.js`).
 *
 * The bot only ever sees its own redacted PlayerView. If its chosen action is rejected by the
 * engine (a bot bug), we fall back to simple always-legal moves so a game can never stall on a bot.
 */

import { applyAction, getPlayerView } from '../engine/index.js';
import { chooseBotAction } from './bot.js';

/**
 * Simple fallback actions for the bot's pending decision, most conservative first.
 */
export function getFallbackBotActions(view) {
  const kind = view?.pending?.kind;
  const legal = view?.legal || {};
  const me = view?.players?.find((p) => p.id === view.viewerId);
  const territoryIds = Object.keys(view?.territories || {});
  const out = [];

  switch (kind) {
    case 'SETUP_CAPITAL':
    case 'SETUP_CLAN':
      for (const tid of legal.validTerritories || territoryIds) out.push({ type: kind, payload: { territoryId: tid } });
      break;
    case 'DRAFT': {
      const pack = view.draft?.myPack || [];
      const n = view.draft?.keepCount || 1;
      out.push({ type: 'DRAFT_PICK', payload: { cardIds: pack.slice(0, n) } });
      break;
    }
    case 'SEASON_TURN':
      out.push({ type: 'PASS', payload: {} });
      for (const cid of legal.playableSeasonCards || []) out.push({ type: 'PLAY_CARD', payload: { cardId: cid } });
      break;
    case 'CLASH_SHELTER':
      out.push({ type: 'CLASH_SHELTER', payload: { shelter: false } });
      break;
    case 'CLASH_MANEUVER':
      out.push({ type: 'CLASH_PEACE', payload: {} });
      for (const pid of legal.attackTargets || []) {
        out.push({ type: 'CLASH_ATTACK', payload: { targetPlayerId: pid } });
      }
      break;
    case 'ATTACK_RESPONSE':
      out.push({ type: 'ATTACK_RESPONSE', payload: { choice: 'REMOVE_CLAN' } });
      for (const cid of legal.actionCards || []) {
        out.push({ type: 'ATTACK_RESPONSE', payload: { choice: 'DISCARD_ACTION', cardId: cid } });
      }
      break;
    case 'REACTION':
      out.push({ type: 'REACT', payload: { pass: true } });
      break;
    case 'CHOICE': {
      const ch = view.pendingChoice || {};
      out.push({ type: 'RESOLVE_CHOICE', payload: { choice: 'REMOVE_CLAN' } });
      for (const cid of [...(ch.cards || []), ...(ch.actionCardIds || [])]) {
        out.push({ type: 'RESOLVE_CHOICE', payload: { cardId: cid } });
        out.push({ type: 'RESOLVE_CHOICE', payload: { choice: 'DISCARD_ACTION', cardId: cid } });
      }
      for (const tid of territoryIds) out.push({ type: 'RESOLVE_CHOICE', payload: { territoryId: tid } });
      for (const p of view.players || []) {
        if (me && p.id !== me.id) out.push({ type: 'RESOLVE_CHOICE', payload: { targetPlayerId: p.id } });
      }
      out.push({ type: 'RESOLVE_CHOICE', payload: {} });
      break;
    }
    default:
      break;
  }
  return out;
}

/**
 * Chooses and applies one bot decision for `actorId`.
 * Returns `{ state, events, action, fellBack, error }`. Throws only if no candidate is legal.
 */
export function runBotTurn(state, actorId) {
  const view = getPlayerView(state, actorId);
  let firstError = null;
  try {
    const action = chooseBotAction(view);
    const res = applyAction(state, actorId, action);
    return { ...res, action, fellBack: false, error: null };
  } catch (err) {
    firstError = err;
  }
  for (const action of getFallbackBotActions(view)) {
    try {
      const res = applyAction(state, actorId, action);
      return { ...res, action, fellBack: true, error: firstError };
    } catch {
      // try the next fallback
    }
  }
  throw firstError || new Error('Bot has no legal action.');
}
