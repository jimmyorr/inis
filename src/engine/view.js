/**
 * Authoritative State Redaction (`getPlayerView`) & Legal-Options Projection.
 *
 * Security / Anti-Cheat Boundary (ready for Cloudflare Durable Objects):
 * - NEVER leaks opponents' Action or Epic Tale card IDs.
 * - NEVER leaks face-down draft packs, leftover draft deck, or set-aside Action card ID.
 * - NEVER leaks deck order (`epicDeck`, `unexploredTerritories`) or `rngState`.
 * - NEVER leaks another player's `pendingChoice` drawn Epic Tales or private `revealedInfo`.
 * - Both the UI and the heuristic AI consume EXCLUSIVELY `getPlayerView(state, playerId)`.
 */

import { CARD_TYPE, getCardDef } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';
import {
  getActionCardsInHand,
  getAdjacentChieftainTerritories,
  getAdvantageCardsInHand,
  getClansIn,
  getEpicCardsInHand,
  getPlayer,
  getTerritory,
  getTotalCitadels,
  getValidExploreHexes,
} from './gameState.js';
import { getChieftainColor, getPlayerVictoryProgress, meetsAnyVictory } from './victory.js';
import { canPlayCardAsSeason } from './cardResolver.js';
import {
  getDefenceTriskels,
  getExposedCount,
  getExposedPlayers,
  getManeuverTriskels,
  getShelteredTotal,
} from './clash.js';
import { getLegalReactionCards } from './interrupts.js';

/**
 * Produces a strictly redacted JSON-serializable view of `state` for `viewerId`.
 */
export function getPlayerView(state, viewerId) {
  const viewer = getPlayer(state, viewerId);
  const viewerHoldsDruid = Boolean(viewer && viewer.hand.includes('action.sage'));

  // Territories with computed Chieftain and metadata
  const territories = {};
  for (const [tid, t] of Object.entries(state.territories)) {
    const chieftainColor = getChieftainColor(t);
    const chieftainPlayer = chieftainColor
      ? state.players.find((p) => p.color === chieftainColor)
      : null;
    territories[tid] = {
      id: t.id,
      defId: t.defId,
      q: t.q,
      r: t.r,
      adjacent: [...t.adjacent],
      hasCapital: Boolean(t.hasCapital),
      citadels: t.citadels || 0,
      totalCitadels: getTotalCitadels(t),
      sanctuaries: t.sanctuaries || 0,
      hasFestival: Boolean(t.hasFestival),
      festivalUsed: Boolean(t.festivalUsed),
      clans: { ...t.clans },
      chieftainColor,
      chieftainPlayerId: chieftainPlayer ? chieftainPlayer.id : null,
    };
  }

  // Players (strictly redact opponent hands & private revealed info)
  const players = state.players.map((p, idx) => {
    const isSelf = p.id === viewerId;
    const actionCount = getActionCardsInHand(p).length;
    const epicCount = getEpicCardsInHand(p).length;
    const advantageCards = getAdvantageCardsInHand(p);
    const progress = getPlayerVictoryProgress(state, p.id);

    return {
      id: p.id,
      name: p.name,
      color: p.color,
      isBot: Boolean(p.isBot),
      isBrenn: idx === state.brennIndex,
      isCurrent: idx === state.currentPlayerIndex,
      clanReserve: p.clanReserve,
      deeds: p.deeds,
      hasPretender: Boolean(p.hasPretender),
      hasPassed: Boolean(p.hasPassed),
      handCount: p.hand.length,
      actionCount,
      epicCount,
      advantageCount: advantageCards.length,
      publicAdvantages: [...advantageCards],
      hand: isSelf ? [...p.hand] : [],
      revealedInfo: isSelf ? JSON.parse(JSON.stringify(p.revealedInfo || [])) : [],
      progress,
    };
  });

  // Draft view (strictly redact all other players' packs and leftoverDeck)
  let draftView = null;
  if (state.draft) {
    const d = state.draft;
    const packCounts = {};
    for (const p of state.players) {
      packCounts[p.id] = (d.hands[p.id] || []).length;
    }
    draftView = {
      subDraft: d.subDraft,
      subDraftCount: d.subDraftCount,
      step: d.step,
      totalSteps: d.keepCounts.length,
      keepCount: d.keepCounts[d.step],
      pickerId: state.pending?.playerId || null,
      pickedIds: [...(d.picked || [])],
      waitingIds: d.order.filter((pid) => !(d.picked || []).includes(pid)),
      myPack: viewer ? [...(d.hands[viewerId] || [])] : [],
      myHeld: viewer ? [...(d.held[viewerId] || [])] : [],
      myAccumulatedCount: viewer ? (d.accumulated[viewerId] || []).length : 0,
      packCounts,
    };
  }

  // Clash view (public battlefield state)
  let clashView = null;
  if (state.clash) {
    const c = state.clash;
    const exposedByPlayer = {};
    for (const p of state.players) {
      exposedByPlayer[p.id] = getExposedCount(state, c, p.color);
    }
    clashView = {
      territoryId: c.territoryId,
      instigatorId: c.instigatorId,
      order: [...c.order],
      stage: c.stage,
      sheltered: { ...c.sheltered },
      shelteredTotal: getShelteredTotal(c),
      agreedToEnd: [...c.agreedToEnd],
      noTriskels: Boolean(c.noTriskels),
      cauldronColor: c.cauldronColor,
      cauldronCount: c.cauldronCount,
      pendingAttack: c.pendingAttack ? { ...c.pendingAttack } : null,
      queuedCount: c.queuedTerritories.length,
      exposedByPlayer,
      maneuversMade: c.maneuversMade,
    };
  }

  // Reaction view (only expose legalCardIds to the active reactor)
  let reactionView = null;
  if (state.reaction) {
    const r = state.reaction;
    const activeId = r.queue[0] || null;
    reactionView = {
      trigger: r.trigger,
      activePlayerId: activeId,
      subjectPlayerId: r.subjectPlayerId,
      subjectCardId: r.subjectCardId,
      declaredSummary: r.declaredSummary,
      targetPlayerId: r.targetPlayerId,
      removedOpposing: Boolean(r.removedOpposing),
      legalCardIds:
        viewer && activeId === viewerId ? getLegalReactionCards(state, viewer) : [],
    };
  }

  // Pending choice view (NEVER leak another player's drawn Epic Tales or secret choices)
  let choiceView = null;
  if (state.pendingChoice) {
    const ch = state.pendingChoice;
    if (ch.playerId === viewerId) {
      choiceView = {
        kind: ch.kind,
        playerId: ch.playerId,
        territoryId: ch.territoryId || null,
        sourceName: ch.sourceName || null,
        mode: ch.mode || null,
        targetPlayerId: ch.targetPlayerId || null,
        remaining: ch.remaining || null,
        cards: ch.cards ? [...ch.cards] : null,
        actionCardIds: ch.actionCardIds ? [...ch.actionCardIds] : null,
        recipientIds: ch.recipientIds ? [...ch.recipientIds] : null,
      };
    } else {
      choiceView = {
        kind: ch.kind,
        playerId: ch.playerId,
      };
    }
  }

  // Filtered log (omit private entries belonging to other players)
  const log = state.log
    .filter((entry) => !entry.visibleTo || entry.visibleTo === viewerId)
    .map((entry) => ({
      id: entry.id,
      round: entry.round,
      type: entry.type,
      text: entry.text,
      private: Boolean(entry.visibleTo),
    }));

  // Legal action summary for viewerId (strictly derived for viewerId only)
  const legal = computeViewerLegalSummary(state, viewer);

  return {
    version: state.version,
    gameId: state.gameId,
    viewerId,
    round: state.round,
    phase: state.phase,
    brennIndex: state.brennIndex,
    brennId: state.players[state.brennIndex]?.id || null,
    direction: state.direction,
    currentPlayerIndex: state.currentPlayerIndex,
    currentPlayerId: state.players[state.currentPlayerIndex]?.id || null,
    brennHasOpened: Boolean(state.brennHasOpened),
    consecutivePasses: state.consecutivePasses,
    citadelsRemaining: state.citadelsRemaining,
    sanctuariesRemaining: state.sanctuariesRemaining,
    deedsRemaining: state.deedsRemaining,
    pretendersRemaining: state.pretendersRemaining,
    capitalTerritoryId: state.capitalTerritoryId,
    territories,
    unexploredCount: state.unexploredTerritories.length,
    validExploreHexes: getValidExploreHexes(state),
    epicDeckCount: state.epicDeck.length,
    epicDiscard: [...state.epicDiscard],
    actionDiscardCount: state.actionDiscard.length,
    actionDiscard: viewerHoldsDruid ? [...state.actionDiscard] : null,
    hasSetAsideActionCard: Boolean(state.setAsideActionCard),
    availableAdvantages: [...state.availableAdvantages],
    playedAdvantages: [...state.playedAdvantages],
    players,
    draft: draftView,
    clash: clashView,
    reaction: reactionView,
    pendingChoice: choiceView,
    pending: state.pending ? { ...state.pending } : null,
    winnerId: state.winnerId,
    winReason: state.winReason,
    log,
    legal,
  };
}

function computeViewerLegalSummary(state, viewer) {
  const empty = {
    isMyTurn: false,
    pendingKind: state.pending?.kind || null,
  };
  // Simultaneous draft: every player who has not picked this step may pick now
  if (
    viewer &&
    state.pending?.kind === 'DRAFT' &&
    state.draft &&
    !(state.draft.picked || []).includes(viewer.id)
  ) {
    return {
      isMyTurn: true,
      pendingKind: 'DRAFT',
      keepCount: state.draft.keepCounts[state.draft.step],
      pack: [...state.draft.hands[viewer.id]],
    };
  }
  if (!viewer || !state.pending || state.pending.playerId !== viewer.id) {
    return empty;
  }

  const kind = state.pending.kind;
  const base = { isMyTurn: true, pendingKind: kind };

  switch (kind) {
    case 'SETUP_CAPITAL': {
      const validTerritories = Object.values(state.territories)
        .filter((t) => getTerritoryDef(t.defId)?.canBuildCitadel)
        .map((t) => t.id);
      return { ...base, validTerritories };
    }

    case 'SETUP_CLAN': {
      return { ...base, validTerritories: Object.keys(state.territories) };
    }

    case 'DRAFT': {
      return {
        ...base,
        keepCount: state.draft.keepCounts[state.draft.step],
        pack: [...state.draft.hands[viewer.id]],
      };
    }

    case 'SEASON_TURN': {
      const playableSeasonCards = viewer.hand.filter((cid) => canPlayCardAsSeason(state, viewer, cid));
      const canPlayMoor = viewer.hand.includes('advantage.pine_heath');
      const isBrennOpening =
        viewer.id === state.players[state.brennIndex].id && !state.brennHasOpened;
      const mustPlaySeasonCard = isBrennOpening && playableSeasonCards.length > 0;
      const canPass = !mustPlaySeasonCard;
      const canClaimPretender =
        !mustPlaySeasonCard &&
        !viewer.hasPretender &&
        state.pretendersRemaining > 0 &&
        meetsAnyVictory(state, viewer.id);
      return {
        ...base,
        playableSeasonCards,
        canPlayMoor,
        canPass,
        canClaimPretender,
        mustPlaySeasonCard,
      };
    }

    case 'CLASH_SHELTER': {
      const clash = state.clash;
      const t = getTerritory(state, clash.territoryId);
      const freeCitadels = getTotalCitadels(t) - getShelteredTotal(clash);
      const exposed = getExposedCount(state, clash, viewer.color);
      return {
        ...base,
        territoryId: t.id,
        maxShelter: Math.min(freeCitadels, exposed),
      };
    }

    case 'CLASH_MANEUVER': {
      const clash = state.clash;
      const t = getTerritory(state, clash.territoryId);
      const attackTargets = getExposedPlayers(state, clash)
        .filter((p) => p.id !== viewer.id)
        .map((p) => p.id);
      const canUseIronMine = !clash.noTriskels && viewer.hand.includes('advantage.bog_iron_works');
      const withdrawTargets = getAdjacentChieftainTerritories(state, viewer, t).map((x) => x.id);
      const triskelCards = getManeuverTriskels(state, viewer, clash);
      return {
        ...base,
        territoryId: t.id,
        myExposed: getExposedCount(state, clash, viewer.color),
        attackTargets,
        canUseIronMine,
        withdrawTargets,
        triskelCards,
        canProposePeace: true,
      };
    }

    case 'ATTACK_RESPONSE': {
      const clash = state.clash;
      const ironMine = Boolean(clash.pendingAttack?.ironMine);
      const actionCards = getActionCardsInHand(viewer);
      const canDiscardAction = !ironMine && actionCards.length > 0;
      const defenceTriskels = getDefenceTriskels(state, viewer, clash);
      return {
        ...base,
        territoryId: clash.territoryId,
        ironMine,
        canRemoveClan: true,
        canDiscardAction,
        actionCards,
        defenceTriskels,
      };
    }

    case 'REACTION': {
      return {
        ...base,
        trigger: state.reaction.trigger,
        legalCardIds: getLegalReactionCards(state, viewer),
      };
    }

    case 'CHOICE': {
      return {
        ...base,
        choiceKind: state.pendingChoice.kind,
      };
    }

    default:
      return base;
  }
}

/**
 * Redacts an event list for a specific viewer before transmission over WebSockets or to UI.
 */
export function redactEvents(events, viewerId) {
  return (events || []).map((ev) => {
    if (
      (ev.type === 'DREW_EPIC' ||
        ev.type === 'TOOK_SET_ASIDE' ||
        ev.type === 'SET_ASIDE' ||
        ev.type === 'DISCARDED_TO_ATTACK' ||
        ev.type === 'FELLS_TOLL') &&
      ev.playerId !== viewerId
    ) {
      const copy = { ...ev };
      delete copy.cardId;
      return copy;
    }
    if (ev.type === 'CARD_RECLAIMED' && ev.hidden && ev.playerId !== viewerId) {
      const copy = { ...ev };
      delete copy.cardId;
      return copy;
    }
    if (ev.type === 'REVEALED_HAND' && ev.viewerId !== viewerId) {
      return { ...ev, cardIds: [] };
    }
    if (
      (ev.type === 'CARD_TAKEN' || ev.type === 'CARD_GIVEN') &&
      ev.playerId !== viewerId &&
      ev.toPlayerId !== viewerId &&
      ev.fromPlayerId !== viewerId
    ) {
      const copy = { ...ev };
      delete copy.cardId;
      return copy;
    }
    return { ...ev };
  });
}
