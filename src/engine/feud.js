/**
 * Finnish Feud (combat) resolution state machine.
 *
 * Flow:
 * 1. Juhannus penalty (if territory.hasJuhannus && !territory.juhannusUsed): instigator removes 1 settler.
 * 2. Check if feud is still contested (>= 2 players present).
 * 3. Hillforts Shelter step: defenders (excluding instigator) in turn order shelter up to 1 settler per Hillfort.
 * 4. Check Last Exposed Settler rule: if <= 1 player has exposed settlers, feud ends immediately!
 * 5. Resolution Start reaction window (Esker Homestead).
 * 6. Maneuver loop (Strike, Retreat, Feud Knot, Propose Peace).
 * 7. After every maneuver/strike/reaction, check Last Exposed Settler rule (<= 1 exposed player -> end feud!).
 * 8. End Feud: Lemminkäinen’s Mother returns up to 3 settlers; process queued feudes (e.g. Slash and Burn); else finish Summer turn.
 */

import { getCardDef } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';
import {
  addLog,
  deltaSettlersIn,
  discardCardToZone,
  getActionCardsInHand,
  getAdjacentLeaderTerritories,
  getAdjacentTerritories,
  getSettlersIn,
  getPlayer,
  getPlayerIndex,
  getTerritory,
  getTotalHillforts,
  getTurnOrderIds,
  placeSettlers,
  pushEvent,
  removeCardFromHand,
  removeSettler,
} from './gameState.js';
import { getLeaderColor } from './victory.js';
import {
  openReactionWindow,
  handleFellsEntry,
  continueReactionOrResume,
} from './interrupts.js';
import { finishSummerTurn } from './summer.js';

export function getShelteredTotal(feud) {
  let sum = 0;
  for (const v of Object.values(feud.sheltered || {})) {
    sum += v || 0;
  }
  return sum;
}

export function getExposedCount(state, feud, color) {
  const territory = getTerritory(state, feud.territoryId);
  if (!territory) return 0;
  return Math.max(0, getSettlersIn(territory, color) - (feud.sheltered[color] || 0));
}

export function getExposedPlayers(state, feud) {
  return state.players.filter((p) => getExposedCount(state, feud, p.color) > 0);
}

/**
 * Starts a feud in `territoryId` instigated by `instigatorId`, or queues it if a feud is already active.
 * `queuedTerritories` lists further territories (same instigator) to feud in after this one ends, e.g.
 * when one Slash and Burn enters several contested territories. They must be queued on the feud itself so a
 * feud that ends instantly (Juhannus penalty) hands off to the next one instead of ending the turn.
 */
export function startFeud(state, territoryId, instigatorId, events = null, queuedTerritories = []) {
  if (state.feud) {
    if (
      state.feud.territoryId !== territoryId &&
      !state.feud.queuedTerritories.includes(territoryId)
    ) {
      state.feud.queuedTerritories.push(territoryId);
    }
    return;
  }

  const territory = getTerritory(state, territoryId);
  const instigator = getPlayer(state, instigatorId);
  if (!territory || !instigator) return;

  const presentPlayers = state.players.filter((p) => getSettlersIn(territory, p.color) > 0);
  if (presentPlayers.length < 2) return;

  const instigatorIdx = getPlayerIndex(state, instigatorId);
  const order = getTurnOrderIds(state, instigatorIdx);

  const feud = {
    territoryId,
    instigatorId,
    order,
    stage: 'SHELTER',
    cursor: 0,
    sheltered: {},
    agreedToEnd: [],
    noKnots: false,
    rescueColor: null,
    rescueCount: 0,
    nextManeuverPlayerId: null,
    pendingStrike: null,
    queuedTerritories: queuedTerritories.filter((tid) => tid !== territoryId),
    maneuversMade: 0,
  };

  state.feud = feud;
  state.phase = 'FEUD';

  const tName = getTerritoryDef(territory.defId)?.name || territory.id;
  addLog(state, 'FEUD', `A feud breaks out in ${tName}, started by ${instigator.name}!`);
  pushEvent(events, 'FEUD_STARTED', { territoryId, instigatorId });

  // Juhannus marker penalty: instigator of first feud here this Summer loses 1 settler before Hillforts step
  if (territory.hasJuhannus && !territory.juhannusUsed) {
    territory.juhannusUsed = true;
    addLog(
      state,
      'FEUD',
      `Juhannus in ${tName}: aggressor ${instigator.name} loses 1 settler before the feud.`
    );
    pushEvent(events, 'JUHANNUS_PENALTY', { territoryId, playerId: instigatorId });
    removeSettler(state, territory, instigator.color, events);

    // Check if feud is still contested after Juhannus loss
    const stillPresent = state.players.filter((p) => getSettlersIn(territory, p.color) > 0);
    if (stillPresent.length < 2) {
      endFeud(state, events);
      return;
    }
  }

  beginHillfortShelter(state, events);
}

function beginHillfortShelter(state, events) {
  const feud = state.feud;
  feud.stage = 'SHELTER';
  feud.cursor = 0;
  promptNextShelter(state, events);
}

function promptNextShelter(state, events) {
  const feud = state.feud;
  const territory = getTerritory(state, feud.territoryId);
  const totalHillforts = getTotalHillforts(territory);

  while (feud.cursor < feud.order.length) {
    const pid = feud.order[feud.cursor];
    if (pid !== feud.instigatorId && getShelteredTotal(feud) < totalHillforts) {
      const player = getPlayer(state, pid);
      if (player && getExposedCount(state, feud, player.color) > 0) {
        state.pending = { kind: 'FEUD_SHELTER', playerId: pid };
        return;
      }
    }
    feud.cursor += 1;
  }

  endHillfortsStep(state, events);
}

/**
 * End of the Hillforts step: anyone in the feud may now break sheltered settlers out
 * (Kullervo’s Rage) before the feud checks whether it continues.
 */
function endHillfortsStep(state, events) {
  const feud = state.feud;
  const territory = getTerritory(state, feud.territoryId);
  const canFrenzy =
    !feud.noKnots &&
    getShelteredTotal(feud) > 0 &&
    state.players.some(
      (p) => p.hand.includes('song.kullervos_rage') && getSettlersIn(territory, p.color) > 0
    );
  if (canFrenzy) {
    feud.stage = 'HILLFORTS_END';
    openReactionWindow(
      state,
      {
        trigger: 'HILLFORTS_END',
        queue: [...feud.order],
        subjectPlayerId: feud.instigatorId,
        subjectCardId: null,
      },
      events
    );
    return;
  }
  beginFeudResolution(state, events);
}

/**
 * Handles `{ type: 'FEUD_SHELTER', payload: { shelter: true|false, count?: number } }`
 */
export function applyFeudShelter(state, playerId, payload = {}, events = null) {
  const feud = state.feud;
  if (!feud || state.pending?.kind !== 'FEUD_SHELTER') {
    throw new Error('Not currently in Hillfort shelter step.');
  }
  if (state.pending.playerId !== playerId) {
    throw new Error(`It is not ${playerId}'s turn to shelter.`);
  }

  const territory = getTerritory(state, feud.territoryId);
  const player = getPlayer(state, playerId);
  const freeHillforts = getTotalHillforts(territory) - getShelteredTotal(feud);
  const exposed = getExposedCount(state, feud, player.color);
  const maxCanShelter = Math.min(freeHillforts, exposed);

  const wantShelter = payload.shelter !== false && (payload.count === undefined || payload.count > 0);
  if (wantShelter && maxCanShelter > 0) {
    const count = payload.count !== undefined ? Number(payload.count) : 1;
    if (!Number.isInteger(count) || count < 1 || count > maxCanShelter) {
      throw new Error(`Invalid shelter count ${count} (max ${maxCanShelter}).`);
    }
    feud.sheltered[player.color] = (feud.sheltered[player.color] || 0) + count;
    const tName = getTerritoryDef(territory.defId)?.name || territory.id;
    addLog(
      state,
      'FEUD',
      `${player.name} sheltered ${count} settler${count > 1 ? 's' : ''} in Hillfort(s) in ${tName}.`
    );
    pushEvent(events, 'SETTLER_SHELTERED', {
      playerId,
      territoryId: territory.id,
      count,
    });
    // If payload.count was explicitly specified, advance to next defender; if single-step (count omitted), allow sheltering again if free hillforts remain
    if (payload.count !== undefined || getShelteredTotal(feud) >= getTotalHillforts(territory) || getExposedCount(state, feud, player.color) === 0) {
      feud.cursor += 1;
    }
    promptNextShelter(state, events);
  } else {
    feud.cursor += 1;
    promptNextShelter(state, events);
  }
}

export function beginFeudResolution(state, events) {
  const feud = state.feud;
  // Critical rule: Feud immediately ends as soon as <= 1 player has exposed settlers remaining!
  if (getExposedPlayers(state, feud).length <= 1) {
    endFeud(state, events);
    return;
  }

  feud.stage = 'RESOLUTION_START';
  feud.cursor = 0;
  feud.agreedToEnd = [];

  const territory = getTerritory(state, feud.territoryId);
  if (!feud.noKnots && territory.defId === 'territory.esker') {
    openReactionWindow(
      state,
      {
        trigger: 'RESOLUTION_START',
        queue: [...feud.order],
        subjectPlayerId: feud.instigatorId,
        subjectCardId: null,
      },
      events
    );
    return;
  }

  feud.stage = 'MANEUVER';
  promptNextManeuver(state, events);
}

/**
 * Checks the Last Exposed Settler rule and prompts the next player in maneuver order.
 */
export function promptNextManeuver(state, events = null) {
  const feud = state.feud;
  if (!feud) return;

  feud.stage = 'MANEUVER';

  // Critical rule: Feud ends IMMEDIATELY as soon as <= 1 player has exposed settlers!
  const exposedPlayers = getExposedPlayers(state, feud);
  if (exposedPlayers.length <= 1) {
    endFeud(state, events);
    return;
  }

  // Esker / Sword Bearer / Kullervo’s Rage / Sung into the Swamp forced next player
  if (feud.nextManeuverPlayerId) {
    const forcedId = feud.nextManeuverPlayerId;
    feud.nextManeuverPlayerId = null;
    const fp = getPlayer(state, forcedId);
    if (fp && getExposedCount(state, feud, fp.color) > 0) {
      const idx = feud.order.indexOf(forcedId);
      if (idx >= 0) feud.cursor = idx;
      state.pending = { kind: 'FEUD_MANEUVER', playerId: forcedId };
      return;
    }
  }

  for (let step = 0; step < feud.order.length; step++) {
    const idx = (feud.cursor + step) % feud.order.length;
    const pid = feud.order[idx];
    const p = getPlayer(state, pid);
    if (p && getExposedCount(state, feud, p.color) > 0) {
      feud.cursor = idx;
      state.pending = { kind: 'FEUD_MANEUVER', playerId: pid };
      return;
    }
  }

  endFeud(state, events);
}

export function afterManeuver(state, events = null) {
  const feud = state.feud;
  if (!feud) return;
  feud.cursor = (feud.cursor + 1) % feud.order.length;
  promptNextManeuver(state, events);
}

/**
 * Lists Feud Knot cards legal for `player` at their maneuver prompt.
 */
export function getManeuverKnots(state, player, feud) {
  if (!feud || feud.noKnots) return [];
  const territory = getTerritory(state, feud.territoryId);
  const myExposed = getExposedCount(state, feud, player.color);
  const opponentsExposed = state.players.some(
    (p) => p.id !== player.id && getExposedCount(state, feud, p.color) > 0
  );
  const list = [];
  const offer = (cardId, cond = true) => {
    if (cond && player.hand.includes(cardId) && !list.includes(cardId)) {
      list.push(cardId);
    }
  };

  offer('song.vainamoinens_word', true);
  offer('song.lemminkainens_duel', myExposed === 1 && opponentsExposed);
  offer(
    'song.the_theft_of_the_mill',
    territory.adjacent.some((id) => getSettlersIn(state.territories[id], player.color) > 0) ||
      player.settlerReserve > 0
  );
  offer('song.lemminkainens_skis', getSettlersIn(territory, player.color) > 0 && territory.adjacent.length > 0);
  offer('action.sword_bearer', player.settlerReserve > 0);
  offer('song.sung_into_the_swamp', true);
  return list;
}

/**
 * Lists Defensive Knots legal for `target` when answering a Strike.
 */
export function getDefenceKnots(state, target, feud) {
  if (!feud || feud.noKnots) return [];
  const territory = getTerritory(state, feud.territoryId);
  const list = [];
  const offer = (cardId, cond = true) => {
    if (cond && target.hand.includes(cardId) && !list.includes(cardId)) {
      list.push(cardId);
    }
  };

  offer('homestead.birch_hill', territory.defId === 'territory.birch_hill');
  offer('song.ilmarinens_armour', true);
  offer(
    'song.lemminkainens_escape',
    Object.values(state.territories).some(
      (t) => t.id !== territory.id && getSettlersIn(t, target.color) > 0
    )
  );
  offer('song.lemminkainens_mother', feud.rescueColor === null);
  return list;
}

/**
 * Handles maneuver actions during `FEUD_MANEUVER`:
 * - `FEUD_STRIKE`: `{ targetPlayerId, useBogIron?: boolean }`
 * - `FEUD_RETREAT`: `{ toTerritoryId, amount?: number }`
 * - `FEUD_KNOT`: `{ cardId, targetPlayerId?, toTerritoryId?, fromTerritoryId?, moves? }`
 * - `FEUD_PEACE`: `{}`
 */
export function applyFeudManeuver(state, playerId, action, events = null) {
  const feud = state.feud;
  if (!feud || state.pending?.kind !== 'FEUD_MANEUVER') {
    throw new Error('Not currently waiting for a feud maneuver.');
  }
  if (state.pending.playerId !== playerId) {
    throw new Error(`It is not ${playerId}'s turn to maneuver.`);
  }

  const player = getPlayer(state, playerId);
  const territory = getTerritory(state, feud.territoryId);
  const payload = action.payload || {};

  switch (action.type) {
    case 'FEUD_PEACE': {
      if (!feud.agreedToEnd.includes(playerId)) {
        feud.agreedToEnd.push(playerId);
      }
      addLog(state, 'FEUD', `${player.name} proposed peace.`);
      pushEvent(events, 'PEACE_PROPOSED', { playerId, territoryId: territory.id });

      const involved = getExposedPlayers(state, feud).map((p) => p.id);
      if (involved.every((id) => feud.agreedToEnd.includes(id))) {
        addLog(state, 'FEUD', 'All involved players agreed to peace. The feud ends.');
        endFeud(state, events);
        return;
      }
      afterManeuver(state, events);
      return;
    }

    case 'FEUD_STRIKE': {
      const target = getPlayer(state, payload.targetPlayerId);
      if (!target || target.id === playerId || getExposedCount(state, feud, target.color) <= 0) {
        throw new Error('Invalid Strike target: target must be an opponent with exposed settlers.');
      }

      let bogIron = false;
      if (payload.useBogIron) {
        if (feud.noKnots || !player.hand.includes('homestead.bog_iron_works')) {
          throw new Error('Cannot use Bog Iron Works Homestead on this strike.');
        }
        removeCardFromHand(player, 'homestead.bog_iron_works');
        discardCardToZone(state, 'homestead.bog_iron_works');
        bogIron = true;
        addLog(state, 'CARD', `${player.name} triggered Bog Iron Works Homestead on the strike!`);
        pushEvent(events, 'CARD_PLAYED', {
          playerId,
          cardId: 'homestead.bog_iron_works',
          knot: true,
        });
      }

      // Any strike resets Peace proposals
      feud.agreedToEnd = [];
      feud.pendingStrike = {
        strikerId: playerId,
        targetId: target.id,
        bogIron,
      };
      addLog(
        state,
        'FEUD',
        `${player.name} struck ${target.name}${bogIron ? ' (with Bog Iron Works!)' : ''}.`
      );
      pushEvent(events, 'STRIKE_DECLARED', {
        strikerId: playerId,
        targetId: target.id,
        territoryId: territory.id,
        bogIron,
      });

      const canDiscard = !bogIron && getActionCardsInHand(target).length > 0;
      const defKnots = getDefenceKnots(state, target, feud);
      if (canDiscard || defKnots.length > 0) {
        feud.stage = 'STRIKE_RESPONSE';
        state.pending = { kind: 'STRIKE_RESPONSE', playerId: target.id };
        return;
      }

      // No choice (no Action card / Bog Iron Works and no defence Knots) -> resolve immediately
      resolveStrikeOutcome(state, target, { choice: 'REMOVE_SETTLER' }, events);
      return;
    }

    case 'FEUD_RETREAT': {
      const legalDests = getAdjacentLeaderTerritories(state, player, territory);
      if (legalDests.length === 0) {
        throw new Error('Cannot Retreat: you are not Leader of any adjacent territory.');
      }
      const to = payload.toTerritoryId
        ? legalDests.find((t) => t.id === payload.toTerritoryId)
        : legalDests[0];
      if (!to) {
        throw new Error(
          'Invalid Retreat destination: must be an adjacent territory where you are Leader.'
        );
      }

      const exposed = getExposedCount(state, feud, player.color);
      const amount = payload.amount !== undefined ? Number(payload.amount) : exposed;
      if (!Number.isInteger(amount) || amount < 1 || amount > exposed) {
        throw new Error(`Invalid Retreat amount ${amount} (must be 1..${exposed}).`);
      }

      feud.agreedToEnd = [];
      deltaSettlersIn(territory, player.color, -amount);
      deltaSettlersIn(to, player.color, amount);
      const toName = getTerritoryDef(to.defId)?.name || to.id;
      addLog(state, 'FEUD', `${player.name} pulled back ${amount} settler${amount > 1 ? 's' : ''} to ${toName}.`);
      pushEvent(events, 'FEUD_RETREAT', {
        playerId,
        fromTerritoryId: territory.id,
        toTerritoryId: to.id,
        amount,
      });
      feud.maneuversMade += 1;

      // Fells toll applies even on Retreat if retreating into Fells
      if (to.defId === 'territory.fells') {
        handleFellsEntry(
          state,
          player,
          to,
          amount,
          { kind: 'AFTER_FEUD_MANEUVER' },
          events
        );
        return;
      }

      afterManeuver(state, events);
      return;
    }

    case 'FEUD_KNOT': {
      const cardId = payload.cardId;
      const legal = getManeuverKnots(state, player, feud);
      if (!cardId || !legal.includes(cardId)) {
        throw new Error(`Card ${cardId} cannot be played as a feud Knot right now.`);
      }
      applyFeudKnotCard(state, player, cardId, payload, events);
      return;
    }

    default:
      throw new Error(`Illegal feud maneuver action: ${action.type}`);
  }
}

function applyFeudKnotCard(state, player, cardId, payload, events) {
  const feud = state.feud;
  const territory = getTerritory(state, feud.territoryId);
  const def = getCardDef(cardId);

  removeCardFromHand(player, cardId);
  discardCardToZone(state, cardId);
  feud.agreedToEnd = [];
  addLog(state, 'CARD', `${player.name} played ${def.name} (Knot) in the feud.`);
  pushEvent(events, 'CARD_PLAYED', { playerId: player.id, cardId, knot: true });

  switch (cardId) {
    case 'song.vainamoinens_word': {
      addLog(state, 'FEUD', "Väinämöinen’s Word immediately ends the feud!");
      endFeud(state, events);
      return;
    }

    case 'song.lemminkainens_duel': {
      let removedAny = false;
      for (let k = 0; k < 2; k++) {
        let victim = null;
        if (k === 0 && payload.targetPlayerId) {
          const named = getPlayer(state, payload.targetPlayerId);
          if (named && named.id !== player.id && getExposedCount(state, feud, named.color) > 0) {
            victim = named;
          }
        }
        if (!victim) {
          victim = state.players
            .filter((o) => o.id !== player.id && getExposedCount(state, feud, o.color) > 0)
            .sort((a, b) => getExposedCount(state, feud, b.color) - getExposedCount(state, feud, a.color))[0];
        }
        if (!victim) break;
        removeSettler(state, territory, victim.color, events);
        removedAny = true;
      }
      feud.maneuversMade += 1;
      // Kantele Player Knot can trigger if Lemminkäinen’s Duel removed opposing settler(s)!
      if (removedAny && !feud.noKnots && player.hand.includes('action.kantele_player') && state.versesRemaining > 0) {
        openReactionWindow(
          state,
          {
            trigger: 'AFTER_DUEL',
            queue: [player.id],
            subjectPlayerId: player.id,
            subjectCardId: cardId,
            removedOpposing: true,
          },
          events
        );
        return;
      }
      afterManeuver(state, events);
      return;
    }

    case 'song.the_theft_of_the_mill': {
      const adjList = getAdjacentTerritories(state, territory);
      let moved = 0;
      if (Array.isArray(payload.moves) && payload.moves.length > 0) {
        for (const mv of payload.moves) {
          const src = adjList.find((a) => a.id === mv.fromTerritoryId);
          if (!src) continue;
          const n = Math.min(Number(mv.amount) || 0, getSettlersIn(src, player.color));
          if (n <= 0) continue;
          deltaSettlersIn(src, player.color, -n);
          deltaSettlersIn(territory, player.color, n);
          moved += n;
        }
      } else {
        for (const src of adjList) {
          if (payload.fromTerritoryId && src.id !== payload.fromTerritoryId) continue;
          const have = getSettlersIn(src, player.color);
          if (have <= 0) continue;
          const n = getLeaderColor(src) === player.color ? Math.max(0, have - 1) : have;
          if (n <= 0) continue;
          deltaSettlersIn(src, player.color, -n);
          deltaSettlersIn(territory, player.color, n);
          moved += n;
        }
      }
      if (moved > 0) {
        addLog(state, 'FEUD', `${player.name} brought ${moved} settler${moved > 1 ? 's' : ''} into the battle.`);
      }
      placeSettlers(state, player, territory, 1, events);
      feud.maneuversMade += 1;
      afterManeuver(state, events);
      return;
    }

    case 'song.lemminkainens_skis': {
      const adjList = getAdjacentTerritories(state, territory);
      let dest = payload.toTerritoryId
        ? adjList.find((t) => t.id === payload.toTerritoryId)
        : null;
      if (!dest) {
        dest = [...adjList].sort(
          (a, b) =>
            (getLeaderColor(b) === player.color ? 1 : 0) -
              (getLeaderColor(a) === player.color ? 1 : 0) ||
            getSettlersIn(b, player.color) - getSettlersIn(a, player.color) ||
            a.id.localeCompare(b.id)
        )[0];
      }
      if (dest) {
        const totalMine = getSettlersIn(territory, player.color);
        const amount = payload.amount !== undefined ? Math.min(Number(payload.amount), totalMine) : totalMine;
        if (amount > 0) {
          deltaSettlersIn(territory, player.color, -amount);
          deltaSettlersIn(dest, player.color, amount);
          const rem = getSettlersIn(territory, player.color);
          if ((feud.sheltered[player.color] || 0) > rem) {
            feud.sheltered[player.color] = rem;
          }
          const destName = getTerritoryDef(dest.defId)?.name || dest.id;
          addLog(state, 'FEUD', `${player.name} moved ${amount} settler(s) to ${destName} via Lemminkäinen’s Skis (no feud).`);
          pushEvent(events, 'SETTLERS_MOVED', {
            playerId: player.id,
            fromTerritoryId: territory.id,
            toTerritoryId: dest.id,
            amount,
          });
        }
      }
      feud.maneuversMade += 1;
      afterManeuver(state, events);
      return;
    }

    case 'action.sword_bearer': {
      placeSettlers(state, player, territory, 1, events);
      const chosen = payload.targetPlayerId ? getPlayer(state, payload.targetPlayerId) : null;
      if (chosen && getExposedCount(state, feud, chosen.color) > 0) {
        feud.nextManeuverPlayerId = chosen.id;
      } else {
        feud.nextManeuverPlayerId = player.id;
      }
      promptNextManeuver(state, events);
      return;
    }

    case 'song.sung_into_the_swamp': {
      feud.noKnots = true;
      addLog(state, 'FEUD', "Sung into the Swamp forbids all Knot cards for the rest of this feud!");
      pushEvent(events, 'KNOTS_LOCKED', { territoryId: territory.id });
      feud.nextManeuverPlayerId = player.id;
      promptNextManeuver(state, events);
      return;
    }

    default:
      afterManeuver(state, events);
  }
}

/**
 * Handles `{ type: 'STRIKE_RESPONSE', payload: { choice: 'REMOVE_SETTLER' | 'DISCARD_ACTION' | 'PLAY_KNOT', cardId?, territoryId? } }`
 */
export function applyStrikeResponse(state, playerId, payload = {}, events = null) {
  const feud = state.feud;
  if (!feud || state.pending?.kind !== 'STRIKE_RESPONSE' || !feud.pendingStrike) {
    throw new Error('Not currently waiting for a Strike response.');
  }
  if (state.pending.playerId !== playerId) {
    throw new Error(`It is not ${playerId}'s turn to respond to the Strike.`);
  }
  const target = getPlayer(state, playerId);
  resolveStrikeOutcome(state, target, payload, events);
}

function resolveStrikeOutcome(state, target, payload, events) {
  const feud = state.feud;
  const territory = getTerritory(state, feud.territoryId);
  const { strikerId, bogIron } = feud.pendingStrike;
  const striker = getPlayer(state, strikerId);

  const choice = payload.choice || 'REMOVE_SETTLER';
  let removedOpposing = false;

  const discardTargetAction = (preferredCardId) => {
    const actions = getActionCardsInHand(target);
    if (actions.length === 0) return false;
    let cid = preferredCardId && actions.includes(preferredCardId) ? preferredCardId : null;
    if (!cid && preferredCardId) {
      throw new Error(`Card ${preferredCardId} is not a Village card in your hand.`);
    }
    if (!cid) cid = actions[0];
    removeCardFromHand(target, cid);
    discardCardToZone(state, cid);
    addLog(state, 'FEUD', `${target.name} discarded a Village card to defend.`);
    pushEvent(events, 'DISCARDED_TO_STRIKE', { playerId: target.id, cardId: cid });
    return true;
  };

  if (choice === 'PLAY_KNOT') {
    const cardId = payload.cardId;
    const legalDef = getDefenceKnots(state, target, feud);
    if (!cardId || !legalDef.includes(cardId)) {
      throw new Error(`Card ${cardId} cannot be played to defend this strike.`);
    }
    const def = getCardDef(cardId);
    removeCardFromHand(target, cardId);
    discardCardToZone(state, cardId);
    addLog(state, 'CARD', `${target.name} played ${def.name} (Knot) to answer the strike!`);
    pushEvent(events, 'CARD_PLAYED', { playerId: target.id, cardId, knot: true });

    if (cardId === 'homestead.birch_hill' || cardId === 'song.ilmarinens_armour') {
      addLog(state, 'FEUD', `${target.name} ignored the strike!`);
      pushEvent(events, 'STRIKE_IGNORED', { playerId: target.id, territoryId: territory.id });
    } else if (cardId === 'song.lemminkainens_escape') {
      const validDests = Object.values(state.territories).filter(
        (t) => t.id !== territory.id && getSettlersIn(t, target.color) > 0
      );
      const dest =
        (payload.territoryId && validDests.find((t) => t.id === payload.territoryId)) ||
        validDests.sort((a, b) => getSettlersIn(b, target.color) - getSettlersIn(a, target.color))[0];
      if (dest) {
        deltaSettlersIn(territory, target.color, -1);
        deltaSettlersIn(dest, target.color, 1);
        removedOpposing = true;
        const dName = getTerritoryDef(dest.defId)?.name || dest.id;
        addLog(
          state,
          'FEUD',
          `${target.name}'s settler escaped to ${dName} via Lemminkäinen’s Escape (no feud).`
        );
        pushEvent(events, 'SETTLERS_MOVED', {
          playerId: target.id,
          fromTerritoryId: territory.id,
          toTerritoryId: dest.id,
          amount: 1,
        });
      }
      if (bogIron) discardTargetAction(payload.discardCardId);
    } else if (cardId === 'song.lemminkainens_mother') {
      feud.rescueColor = target.color;
      removeSettler(state, territory, target.color, events);
      removedOpposing = true;
      if (bogIron) discardTargetAction(payload.discardCardId);
    }
  } else if (choice === 'DISCARD_ACTION') {
    if (bogIron) {
      throw new Error('Bog Iron Works forces removing a settler AND discarding a Village card.');
    }
    if (getActionCardsInHand(target).length === 0) {
      throw new Error('You have no Village cards to discard.');
    }
    discardTargetAction(payload.cardId);
  } else if (choice === 'REMOVE_SETTLER') {
    removeSettler(state, territory, target.color, events);
    removedOpposing = true;
    if (bogIron) {
      discardTargetAction(payload.cardId);
    }
  } else {
    throw new Error(`Invalid strike response choice: ${choice}`);
  }

  feud.pendingStrike = null;
  feud.maneuversMade += 1;

  if (!feud.noKnots) {
    openReactionWindow(
      state,
      {
        trigger: 'AFTER_STRIKE',
        queue: [striker.id],
        subjectPlayerId: striker.id,
        subjectCardId: null,
        removedOpposing,
        targetPlayerId: target.id,
      },
      events
    );
    return;
  }

  afterManeuver(state, events);
}

/**
 * Ends the active feud, resolves Lemminkäinen’s Mother, launches any queued feudes, or finishes the Summer turn.
 */
export function endFeud(state, events = null) {
  const feud = state.feud;
  if (!feud) return;

  const territory = getTerritory(state, feud.territoryId);
  if (feud.rescueColor && feud.rescueCount > 0) {
    const owner = state.players.find((p) => p.color === feud.rescueColor);
    const back = Math.min(3, feud.rescueCount);
    const excess = feud.rescueCount - back;
    deltaSettlersIn(territory, feud.rescueColor, back);
    if (owner) owner.settlerReserve += excess;
    const tName = getTerritoryDef(territory.defId)?.name || territory.id;
    addLog(
      state,
      'FEUD',
      `Lemminkäinen’s Mother returned ${back} settler${back > 1 ? 's' : ''} of ${owner ? owner.name : feud.rescueColor} to ${tName}.`
    );
    pushEvent(events, 'RESCUE_RETURNED', {
      playerId: owner?.id || null,
      territoryId: territory.id,
      amount: back,
    });
  }

  const queued = [...feud.queuedTerritories];
  const instigatorId = feud.instigatorId;
  const tName = getTerritoryDef(territory.defId)?.name || territory.id;
  addLog(state, 'FEUD', `Feud in ${tName} ended.`);
  pushEvent(events, 'FEUD_ENDED', { territoryId: territory.id });
  state.feud = null;

  // Resolve any queued feudes (e.g. from Slash and Burn spreading into multiple enemy territories).
  // The rest of the queue travels with the new feud, so if it ends instantly its own endFeud
  // carries on with the remaining territories before the turn finishes.
  while (queued.length > 0) {
    const nextTid = queued.shift();
    const nextT = getTerritory(state, nextTid);
    if (!nextT) continue;
    const presentCount = state.players.filter((p) => getSettlersIn(nextT, p.color) > 0).length;
    if (presentCount >= 2) {
      startFeud(state, nextTid, instigatorId, events, queued);
      return;
    }
  }

  state.phase = 'SUMMER';
  finishSummerTurn(state, events);
}
