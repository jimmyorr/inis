/**
 * Authoritative State Redaction (`getPlayerView`) & Legal-Options Projection.
 *
 * Security / Anti-Cheat Boundary (ready for Cloudflare Durable Objects):
 * - NEVER leaks opponents' Action or Song Tale card IDs.
 * - NEVER leaks face-down draft packs, leftover draft deck, or set-aside Action card ID.
 * - NEVER leaks deck order (`songDeck`, `unexploredTerritories`) or `rngState`.
 * - NEVER leaks another player's `pendingChoice` drawn Song Tales or private `revealedInfo`.
 * - Both the UI and the heuristic AI consume EXCLUSIVELY `getPlayerView(state, playerId)`.
 */

import { CARD_TYPE, getCardDef } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';
import {
  getActionCardsInHand,
  getAdjacentLeaderTerritories,
  getHomesteadCardsInHand,
  getSettlersIn,
  getSongCardsInHand,
  getPlayer,
  getTerritory,
  getTotalHillforts,
  getValidExploreHexes,
} from './gameState.js';
import { getLeaderColor, getPlayerVictoryProgress, meetsAnyVictory } from './victory.js';
import { canPlayCardAsSummer } from './cardResolver.js';
import {
  getDefenceKnots,
  getExposedCount,
  getExposedPlayers,
  getManeuverKnots,
  getShelteredTotal,
} from './feud.js';
import { getLegalReactionCards } from './interrupts.js';

/**
 * Produces a strictly redacted JSON-serializable view of `state` for `viewerId`.
 */
export function getPlayerView(state, viewerId) {
  const viewer = getPlayer(state, viewerId);
  const viewerHoldsDruid = Boolean(viewer && viewer.hand.includes('action.sage'));

  // Territories with computed Leader and metadata
  const territories = {};
  for (const [tid, t] of Object.entries(state.territories)) {
    const leaderColor = getLeaderColor(t);
    const leaderPlayer = leaderColor
      ? state.players.find((p) => p.color === leaderColor)
      : null;
    territories[tid] = {
      id: t.id,
      defId: t.defId,
      q: t.q,
      r: t.r,
      adjacent: [...t.adjacent],
      hasHearth: Boolean(t.hasHearth),
      hillforts: t.hillforts || 0,
      totalHillforts: getTotalHillforts(t),
      groves: t.groves || 0,
      hasJuhannus: Boolean(t.hasJuhannus),
      juhannusUsed: Boolean(t.juhannusUsed),
      settlers: { ...t.settlers },
      leaderColor,
      leaderPlayerId: leaderPlayer ? leaderPlayer.id : null,
    };
  }

  // Players (strictly redact opponent hands & private revealed info)
  const players = state.players.map((p, idx) => {
    const isSelf = p.id === viewerId;
    const actionCount = getActionCardsInHand(p).length;
    const songCount = getSongCardsInHand(p).length;
    const homesteadCards = getHomesteadCardsInHand(p);
    const progress = getPlayerVictoryProgress(state, p.id);

    return {
      id: p.id,
      name: p.name,
      color: p.color,
      isBot: Boolean(p.isBot),
      isElder: idx === state.elderIndex,
      isCurrent: idx === state.currentPlayerIndex,
      settlerReserve: p.settlerReserve,
      verses: p.verses,
      hasSeeker: Boolean(p.hasSeeker),
      hasPassed: Boolean(p.hasPassed),
      handCount: p.hand.length,
      actionCount,
      songCount,
      homesteadCount: homesteadCards.length,
      publicHomesteads: [...homesteadCards],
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

  // Feud view (public battlefield state)
  let feudView = null;
  if (state.feud) {
    const c = state.feud;
    const exposedByPlayer = {};
    for (const p of state.players) {
      exposedByPlayer[p.id] = getExposedCount(state, c, p.color);
    }
    feudView = {
      territoryId: c.territoryId,
      instigatorId: c.instigatorId,
      order: [...c.order],
      stage: c.stage,
      sheltered: { ...c.sheltered },
      shelteredTotal: getShelteredTotal(c),
      agreedToEnd: [...c.agreedToEnd],
      noKnots: Boolean(c.noKnots),
      rescueColor: c.rescueColor,
      rescueCount: c.rescueCount,
      pendingStrike: c.pendingStrike ? { ...c.pendingStrike } : null,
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

  // Pending choice view (NEVER leak another player's drawn Song Tales or secret choices)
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
    elderIndex: state.elderIndex,
    elderId: state.players[state.elderIndex]?.id || null,
    direction: state.direction,
    currentPlayerIndex: state.currentPlayerIndex,
    currentPlayerId: state.players[state.currentPlayerIndex]?.id || null,
    elderHasOpened: Boolean(state.elderHasOpened),
    consecutivePasses: state.consecutivePasses,
    hillfortsRemaining: state.hillfortsRemaining,
    grovesRemaining: state.grovesRemaining,
    versesRemaining: state.versesRemaining,
    seekersRemaining: state.seekersRemaining,
    hearthTerritoryId: state.hearthTerritoryId,
    territories,
    unexploredCount: state.unexploredTerritories.length,
    validExploreHexes: getValidExploreHexes(state),
    songDeckCount: state.songDeck.length,
    songDiscard: [...state.songDiscard],
    actionDiscardCount: state.actionDiscard.length,
    actionDiscard: viewerHoldsDruid ? [...state.actionDiscard] : null,
    hasSetAsideActionCard: Boolean(state.setAsideActionCard),
    availableHomesteads: [...state.availableHomesteads],
    playedHomesteads: [...state.playedHomesteads],
    players,
    draft: draftView,
    feud: feudView,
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
    case 'SETUP_HEARTH': {
      const validTerritories = Object.values(state.territories)
        .filter((t) => getTerritoryDef(t.defId)?.canBuildHillfort)
        .map((t) => t.id);
      return { ...base, validTerritories };
    }

    case 'SETUP_SETTLER': {
      return { ...base, validTerritories: Object.keys(state.territories) };
    }

    case 'DRAFT': {
      return {
        ...base,
        keepCount: state.draft.keepCounts[state.draft.step],
        pack: [...state.draft.hands[viewer.id]],
      };
    }

    case 'SUMMER_TURN': {
      const playableSummerCards = viewer.hand.filter((cid) => canPlayCardAsSummer(state, viewer, cid));
      const canPlayHeath = viewer.hand.includes('homestead.pine_heath');
      const isElderOpening =
        viewer.id === state.players[state.elderIndex].id && !state.elderHasOpened;
      const mustPlaySummerCard = isElderOpening && playableSummerCards.length > 0;
      const canPass = !mustPlaySummerCard;
      const canClaimSeeker =
        !mustPlaySummerCard &&
        !viewer.hasSeeker &&
        state.seekersRemaining > 0 &&
        meetsAnyVictory(state, viewer.id);
      return {
        ...base,
        playableSummerCards,
        canPlayHeath,
        canPass,
        canClaimSeeker,
        mustPlaySummerCard,
      };
    }

    case 'FEUD_SHELTER': {
      const feud = state.feud;
      const t = getTerritory(state, feud.territoryId);
      const freeHillforts = getTotalHillforts(t) - getShelteredTotal(feud);
      const exposed = getExposedCount(state, feud, viewer.color);
      return {
        ...base,
        territoryId: t.id,
        maxShelter: Math.min(freeHillforts, exposed),
      };
    }

    case 'FEUD_MANEUVER': {
      const feud = state.feud;
      const t = getTerritory(state, feud.territoryId);
      const strikeTargets = getExposedPlayers(state, feud)
        .filter((p) => p.id !== viewer.id)
        .map((p) => p.id);
      const canUseBogIron = !feud.noKnots && viewer.hand.includes('homestead.bog_iron_works');
      const retreatTargets = getAdjacentLeaderTerritories(state, viewer, t).map((x) => x.id);
      const knotCards = getManeuverKnots(state, viewer, feud);
      return {
        ...base,
        territoryId: t.id,
        myExposed: getExposedCount(state, feud, viewer.color),
        strikeTargets,
        canUseBogIron,
        retreatTargets,
        knotCards,
        canProposePeace: true,
      };
    }

    case 'STRIKE_RESPONSE': {
      const feud = state.feud;
      const bogIron = Boolean(feud.pendingStrike?.bogIron);
      const actionCards = getActionCardsInHand(viewer);
      const canDiscardAction = !bogIron && actionCards.length > 0;
      const defenceKnots = getDefenceKnots(state, viewer, feud);
      return {
        ...base,
        territoryId: feud.territoryId,
        bogIron,
        canRemoveSettler: true,
        canDiscardAction,
        actionCards,
        defenceKnots,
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
      (ev.type === 'DREW_SONG' ||
        ev.type === 'TOOK_SET_ASIDE' ||
        ev.type === 'SET_ASIDE' ||
        ev.type === 'DISCARDED_TO_STRIKE' ||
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
