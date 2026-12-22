/**
 * Finnish Clash (combat) resolution state machine.
 *
 * Flow:
 * 1. Juhannus penalty (if territory.hasFestival && !territory.festivalUsed): instigator removes 1 clan.
 * 2. Check if clash is still contested (>= 2 players present).
 * 3. Citadels Shelter step: defenders (excluding instigator) in turn order shelter up to 1 clan per Citadel.
 * 4. Check Last Exposed Clan rule: if <= 1 player has exposed clans, clash ends immediately!
 * 5. Resolution Start reaction window (Esker Advantage).
 * 6. Maneuver loop (Attack, Withdraw, Clash Triskel, Propose Peace).
 * 7. After every maneuver/attack/reaction, check Last Exposed Clan rule (<= 1 exposed player -> end clash!).
 * 8. End Clash: Lemminkäinen’s Mother returns up to 3 clans; process queued clashes (e.g. Slash and Burn); else finish Season turn.
 */

import { getCardDef } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';
import {
  addLog,
  deltaClansIn,
  discardCardToZone,
  getActionCardsInHand,
  getAdjacentChieftainTerritories,
  getAdjacentTerritories,
  getClansIn,
  getPlayer,
  getPlayerIndex,
  getTerritory,
  getTotalCitadels,
  getTurnOrderIds,
  placeClans,
  pushEvent,
  removeCardFromHand,
  removeClan,
} from './gameState.js';
import { getChieftainColor } from './victory.js';
import {
  openReactionWindow,
  handleMountainsEntry,
  continueReactionOrResume,
} from './interrupts.js';
import { finishSeasonTurn } from './season.js';

export function getShelteredTotal(clash) {
  let sum = 0;
  for (const v of Object.values(clash.sheltered || {})) {
    sum += v || 0;
  }
  return sum;
}

export function getExposedCount(state, clash, color) {
  const territory = getTerritory(state, clash.territoryId);
  if (!territory) return 0;
  return Math.max(0, getClansIn(territory, color) - (clash.sheltered[color] || 0));
}

export function getExposedPlayers(state, clash) {
  return state.players.filter((p) => getExposedCount(state, clash, p.color) > 0);
}

/**
 * Starts a clash in `territoryId` instigated by `instigatorId`, or queues it if a clash is already active.
 * `queuedTerritories` lists further territories (same instigator) to clash in after this one ends, e.g.
 * when one Slash and Burn enters several contested territories. They must be queued on the clash itself so a
 * clash that ends instantly (Juhannus penalty) hands off to the next one instead of ending the turn.
 */
export function startClash(state, territoryId, instigatorId, events = null, queuedTerritories = []) {
  if (state.clash) {
    if (
      state.clash.territoryId !== territoryId &&
      !state.clash.queuedTerritories.includes(territoryId)
    ) {
      state.clash.queuedTerritories.push(territoryId);
    }
    return;
  }

  const territory = getTerritory(state, territoryId);
  const instigator = getPlayer(state, instigatorId);
  if (!territory || !instigator) return;

  const presentPlayers = state.players.filter((p) => getClansIn(territory, p.color) > 0);
  if (presentPlayers.length < 2) return;

  const instigatorIdx = getPlayerIndex(state, instigatorId);
  const order = getTurnOrderIds(state, instigatorIdx);

  const clash = {
    territoryId,
    instigatorId,
    order,
    stage: 'SHELTER',
    cursor: 0,
    sheltered: {},
    agreedToEnd: [],
    noTriskels: false,
    cauldronColor: null,
    cauldronCount: 0,
    nextManeuverPlayerId: null,
    pendingAttack: null,
    queuedTerritories: queuedTerritories.filter((tid) => tid !== territoryId),
    maneuversMade: 0,
  };

  state.clash = clash;
  state.phase = 'CLASH';

  const tName = getTerritoryDef(territory.defId)?.name || territory.id;
  addLog(state, 'CLASH', `A feud breaks out in ${tName}, started by ${instigator.name}!`);
  pushEvent(events, 'CLASH_STARTED', { territoryId, instigatorId });

  // Juhannus marker penalty: instigator of first clash here this Season loses 1 clan before Citadels step
  if (territory.hasFestival && !territory.festivalUsed) {
    territory.festivalUsed = true;
    addLog(
      state,
      'CLASH',
      `Juhannus in ${tName}: aggressor ${instigator.name} loses 1 settler before the feud.`
    );
    pushEvent(events, 'FESTIVAL_PENALTY', { territoryId, playerId: instigatorId });
    removeClan(state, territory, instigator.color, events);

    // Check if clash is still contested after Juhannus loss
    const stillPresent = state.players.filter((p) => getClansIn(territory, p.color) > 0);
    if (stillPresent.length < 2) {
      endClash(state, events);
      return;
    }
  }

  beginCitadelShelter(state, events);
}

function beginCitadelShelter(state, events) {
  const clash = state.clash;
  clash.stage = 'SHELTER';
  clash.cursor = 0;
  promptNextShelter(state, events);
}

function promptNextShelter(state, events) {
  const clash = state.clash;
  const territory = getTerritory(state, clash.territoryId);
  const totalCitadels = getTotalCitadels(territory);

  while (clash.cursor < clash.order.length) {
    const pid = clash.order[clash.cursor];
    if (pid !== clash.instigatorId && getShelteredTotal(clash) < totalCitadels) {
      const player = getPlayer(state, pid);
      if (player && getExposedCount(state, clash, player.color) > 0) {
        state.pending = { kind: 'CLASH_SHELTER', playerId: pid };
        return;
      }
    }
    clash.cursor += 1;
  }

  endCitadelsStep(state, events);
}

/**
 * End of the Citadels step: anyone in the clash may now break sheltered clans out
 * (Kullervo’s Rage) before the clash checks whether it continues.
 */
function endCitadelsStep(state, events) {
  const clash = state.clash;
  const territory = getTerritory(state, clash.territoryId);
  const canFrenzy =
    !clash.noTriskels &&
    getShelteredTotal(clash) > 0 &&
    state.players.some(
      (p) => p.hand.includes('epic.kullervos_rage') && getClansIn(territory, p.color) > 0
    );
  if (canFrenzy) {
    clash.stage = 'CITADELS_END';
    openReactionWindow(
      state,
      {
        trigger: 'CITADELS_END',
        queue: [...clash.order],
        subjectPlayerId: clash.instigatorId,
        subjectCardId: null,
      },
      events
    );
    return;
  }
  beginClashResolution(state, events);
}

/**
 * Handles `{ type: 'CLASH_SHELTER', payload: { shelter: true|false, count?: number } }`
 */
export function applyClashShelter(state, playerId, payload = {}, events = null) {
  const clash = state.clash;
  if (!clash || state.pending?.kind !== 'CLASH_SHELTER') {
    throw new Error('Not currently in Hillfort shelter step.');
  }
  if (state.pending.playerId !== playerId) {
    throw new Error(`It is not ${playerId}'s turn to shelter.`);
  }

  const territory = getTerritory(state, clash.territoryId);
  const player = getPlayer(state, playerId);
  const freeCitadels = getTotalCitadels(territory) - getShelteredTotal(clash);
  const exposed = getExposedCount(state, clash, player.color);
  const maxCanShelter = Math.min(freeCitadels, exposed);

  const wantShelter = payload.shelter !== false && (payload.count === undefined || payload.count > 0);
  if (wantShelter && maxCanShelter > 0) {
    const count = payload.count !== undefined ? Number(payload.count) : 1;
    if (!Number.isInteger(count) || count < 1 || count > maxCanShelter) {
      throw new Error(`Invalid shelter count ${count} (max ${maxCanShelter}).`);
    }
    clash.sheltered[player.color] = (clash.sheltered[player.color] || 0) + count;
    const tName = getTerritoryDef(territory.defId)?.name || territory.id;
    addLog(
      state,
      'CLASH',
      `${player.name} sheltered ${count} settler${count > 1 ? 's' : ''} in Hillfort(s) in ${tName}.`
    );
    pushEvent(events, 'CLAN_SHELTERED', {
      playerId,
      territoryId: territory.id,
      count,
    });
    // If payload.count was explicitly specified, advance to next defender; if single-step (count omitted), allow sheltering again if free citadels remain
    if (payload.count !== undefined || getShelteredTotal(clash) >= getTotalCitadels(territory) || getExposedCount(state, clash, player.color) === 0) {
      clash.cursor += 1;
    }
    promptNextShelter(state, events);
  } else {
    clash.cursor += 1;
    promptNextShelter(state, events);
  }
}

export function beginClashResolution(state, events) {
  const clash = state.clash;
  // Critical rule: Clash immediately ends as soon as <= 1 player has exposed clans remaining!
  if (getExposedPlayers(state, clash).length <= 1) {
    endClash(state, events);
    return;
  }

  clash.stage = 'RESOLUTION_START';
  clash.cursor = 0;
  clash.agreedToEnd = [];

  const territory = getTerritory(state, clash.territoryId);
  if (!clash.noTriskels && territory.defId === 'territory.esker') {
    openReactionWindow(
      state,
      {
        trigger: 'RESOLUTION_START',
        queue: [...clash.order],
        subjectPlayerId: clash.instigatorId,
        subjectCardId: null,
      },
      events
    );
    return;
  }

  clash.stage = 'MANEUVER';
  promptNextManeuver(state, events);
}

/**
 * Checks the Last Exposed Clan rule and prompts the next player in maneuver order.
 */
export function promptNextManeuver(state, events = null) {
  const clash = state.clash;
  if (!clash) return;

  clash.stage = 'MANEUVER';

  // Critical rule: Clash ends IMMEDIATELY as soon as <= 1 player has exposed clans!
  const exposedPlayers = getExposedPlayers(state, clash);
  if (exposedPlayers.length <= 1) {
    endClash(state, events);
    return;
  }

  // Esker / Sword Bearer / Kullervo’s Rage / Sung into the Swamp forced next player
  if (clash.nextManeuverPlayerId) {
    const forcedId = clash.nextManeuverPlayerId;
    clash.nextManeuverPlayerId = null;
    const fp = getPlayer(state, forcedId);
    if (fp && getExposedCount(state, clash, fp.color) > 0) {
      const idx = clash.order.indexOf(forcedId);
      if (idx >= 0) clash.cursor = idx;
      state.pending = { kind: 'CLASH_MANEUVER', playerId: forcedId };
      return;
    }
  }

  for (let step = 0; step < clash.order.length; step++) {
    const idx = (clash.cursor + step) % clash.order.length;
    const pid = clash.order[idx];
    const p = getPlayer(state, pid);
    if (p && getExposedCount(state, clash, p.color) > 0) {
      clash.cursor = idx;
      state.pending = { kind: 'CLASH_MANEUVER', playerId: pid };
      return;
    }
  }

  endClash(state, events);
}

export function afterManeuver(state, events = null) {
  const clash = state.clash;
  if (!clash) return;
  clash.cursor = (clash.cursor + 1) % clash.order.length;
  promptNextManeuver(state, events);
}

/**
 * Lists Clash Triskel cards legal for `player` at their maneuver prompt.
 */
export function getManeuverTriskels(state, player, clash) {
  if (!clash || clash.noTriskels) return [];
  const territory = getTerritory(state, clash.territoryId);
  const myExposed = getExposedCount(state, clash, player.color);
  const opponentsExposed = state.players.some(
    (p) => p.id !== player.id && getExposedCount(state, clash, p.color) > 0
  );
  const list = [];
  const offer = (cardId, cond = true) => {
    if (cond && player.hand.includes(cardId) && !list.includes(cardId)) {
      list.push(cardId);
    }
  };

  offer('epic.vainamoinens_word', true);
  offer('epic.lemminkainens_duel', myExposed === 1 && opponentsExposed);
  offer(
    'epic.theft_of_the_sampo',
    territory.adjacent.some((id) => getClansIn(state.territories[id], player.color) > 0) ||
      player.clanReserve > 0
  );
  offer('epic.lemminkainens_skis', getClansIn(territory, player.color) > 0 && territory.adjacent.length > 0);
  offer('action.sword_bearer', player.clanReserve > 0);
  offer('epic.sung_into_the_swamp', true);
  return list;
}

/**
 * Lists Defensive Triskels legal for `target` when answering an Attack.
 */
export function getDefenceTriskels(state, target, clash) {
  if (!clash || clash.noTriskels) return [];
  const territory = getTerritory(state, clash.territoryId);
  const list = [];
  const offer = (cardId, cond = true) => {
    if (cond && target.hand.includes(cardId) && !list.includes(cardId)) {
      list.push(cardId);
    }
  };

  offer('advantage.birch_hill', territory.defId === 'territory.birch_hill');
  offer('epic.ilmarinens_armour', true);
  offer(
    'epic.lemminkainens_escape',
    Object.values(state.territories).some(
      (t) => t.id !== territory.id && getClansIn(t, target.color) > 0
    )
  );
  offer('epic.lemminkainens_mother', clash.cauldronColor === null);
  return list;
}

/**
 * Handles maneuver actions during `CLASH_MANEUVER`:
 * - `CLASH_ATTACK`: `{ targetPlayerId, useIronMine?: boolean }`
 * - `CLASH_WITHDRAW`: `{ toTerritoryId, amount?: number }`
 * - `CLASH_TRISKEL`: `{ cardId, targetPlayerId?, toTerritoryId?, fromTerritoryId?, moves? }`
 * - `CLASH_PEACE`: `{}`
 */
export function applyClashManeuver(state, playerId, action, events = null) {
  const clash = state.clash;
  if (!clash || state.pending?.kind !== 'CLASH_MANEUVER') {
    throw new Error('Not currently waiting for a feud maneuver.');
  }
  if (state.pending.playerId !== playerId) {
    throw new Error(`It is not ${playerId}'s turn to maneuver.`);
  }

  const player = getPlayer(state, playerId);
  const territory = getTerritory(state, clash.territoryId);
  const payload = action.payload || {};

  switch (action.type) {
    case 'CLASH_PEACE': {
      if (!clash.agreedToEnd.includes(playerId)) {
        clash.agreedToEnd.push(playerId);
      }
      addLog(state, 'CLASH', `${player.name} proposed peace.`);
      pushEvent(events, 'PEACE_PROPOSED', { playerId, territoryId: territory.id });

      const involved = getExposedPlayers(state, clash).map((p) => p.id);
      if (involved.every((id) => clash.agreedToEnd.includes(id))) {
        addLog(state, 'CLASH', 'All involved players agreed to peace. The feud ends.');
        endClash(state, events);
        return;
      }
      afterManeuver(state, events);
      return;
    }

    case 'CLASH_ATTACK': {
      const target = getPlayer(state, payload.targetPlayerId);
      if (!target || target.id === playerId || getExposedCount(state, clash, target.color) <= 0) {
        throw new Error('Invalid Strike target: target must be an opponent with exposed settlers.');
      }

      let ironMine = false;
      if (payload.useIronMine) {
        if (clash.noTriskels || !player.hand.includes('advantage.bog_iron_works')) {
          throw new Error('Cannot use Bog Iron Works Homestead on this strike.');
        }
        removeCardFromHand(player, 'advantage.bog_iron_works');
        discardCardToZone(state, 'advantage.bog_iron_works');
        ironMine = true;
        addLog(state, 'CARD', `${player.name} triggered Bog Iron Works Homestead on the strike!`);
        pushEvent(events, 'CARD_PLAYED', {
          playerId,
          cardId: 'advantage.bog_iron_works',
          triskel: true,
        });
      }

      // Any attack resets Peace proposals
      clash.agreedToEnd = [];
      clash.pendingAttack = {
        attackerId: playerId,
        targetId: target.id,
        ironMine,
      };
      addLog(
        state,
        'CLASH',
        `${player.name} struck ${target.name}${ironMine ? ' (with Bog Iron Works!)' : ''}.`
      );
      pushEvent(events, 'ATTACK_DECLARED', {
        attackerId: playerId,
        targetId: target.id,
        territoryId: territory.id,
        ironMine,
      });

      const canDiscard = !ironMine && getActionCardsInHand(target).length > 0;
      const defTriskels = getDefenceTriskels(state, target, clash);
      if (canDiscard || defTriskels.length > 0) {
        clash.stage = 'ATTACK_RESPONSE';
        state.pending = { kind: 'ATTACK_RESPONSE', playerId: target.id };
        return;
      }

      // No choice (no Action card / Bog Iron Works and no defence Triskels) -> resolve immediately
      resolveAttackOutcome(state, target, { choice: 'REMOVE_CLAN' }, events);
      return;
    }

    case 'CLASH_WITHDRAW': {
      const legalDests = getAdjacentChieftainTerritories(state, player, territory);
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

      const exposed = getExposedCount(state, clash, player.color);
      const amount = payload.amount !== undefined ? Number(payload.amount) : exposed;
      if (!Number.isInteger(amount) || amount < 1 || amount > exposed) {
        throw new Error(`Invalid Retreat amount ${amount} (must be 1..${exposed}).`);
      }

      clash.agreedToEnd = [];
      deltaClansIn(territory, player.color, -amount);
      deltaClansIn(to, player.color, amount);
      const toName = getTerritoryDef(to.defId)?.name || to.id;
      addLog(state, 'CLASH', `${player.name} pulled back ${amount} settler${amount > 1 ? 's' : ''} to ${toName}.`);
      pushEvent(events, 'CLASH_WITHDRAW', {
        playerId,
        fromTerritoryId: territory.id,
        toTerritoryId: to.id,
        amount,
      });
      clash.maneuversMade += 1;

      // Fells toll applies even on Withdrawal if withdrawing into Fells
      if (to.defId === 'territory.fells') {
        handleMountainsEntry(
          state,
          player,
          to,
          amount,
          { kind: 'AFTER_CLASH_MANEUVER' },
          events
        );
        return;
      }

      afterManeuver(state, events);
      return;
    }

    case 'CLASH_TRISKEL': {
      const cardId = payload.cardId;
      const legal = getManeuverTriskels(state, player, clash);
      if (!cardId || !legal.includes(cardId)) {
        throw new Error(`Card ${cardId} cannot be played as a feud Knot right now.`);
      }
      applyClashTriskelCard(state, player, cardId, payload, events);
      return;
    }

    default:
      throw new Error(`Illegal feud maneuver action: ${action.type}`);
  }
}

function applyClashTriskelCard(state, player, cardId, payload, events) {
  const clash = state.clash;
  const territory = getTerritory(state, clash.territoryId);
  const def = getCardDef(cardId);

  removeCardFromHand(player, cardId);
  discardCardToZone(state, cardId);
  clash.agreedToEnd = [];
  addLog(state, 'CARD', `${player.name} played ${def.name} (Knot) in the feud.`);
  pushEvent(events, 'CARD_PLAYED', { playerId: player.id, cardId, triskel: true });

  switch (cardId) {
    case 'epic.vainamoinens_word': {
      addLog(state, 'CLASH', "Väinämöinen’s Word immediately ends the feud!");
      endClash(state, events);
      return;
    }

    case 'epic.lemminkainens_duel': {
      let removedAny = false;
      for (let k = 0; k < 2; k++) {
        let victim = null;
        if (k === 0 && payload.targetPlayerId) {
          const named = getPlayer(state, payload.targetPlayerId);
          if (named && named.id !== player.id && getExposedCount(state, clash, named.color) > 0) {
            victim = named;
          }
        }
        if (!victim) {
          victim = state.players
            .filter((o) => o.id !== player.id && getExposedCount(state, clash, o.color) > 0)
            .sort((a, b) => getExposedCount(state, clash, b.color) - getExposedCount(state, clash, a.color))[0];
        }
        if (!victim) break;
        removeClan(state, territory, victim.color, events);
        removedAny = true;
      }
      clash.maneuversMade += 1;
      // Kantele Player Triskel can trigger if Lemminkäinen’s Duel removed opposing clan(s)!
      if (removedAny && !clash.noTriskels && player.hand.includes('action.kantele_player') && state.deedsRemaining > 0) {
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

    case 'epic.theft_of_the_sampo': {
      const adjList = getAdjacentTerritories(state, territory);
      let moved = 0;
      if (Array.isArray(payload.moves) && payload.moves.length > 0) {
        for (const mv of payload.moves) {
          const src = adjList.find((a) => a.id === mv.fromTerritoryId);
          if (!src) continue;
          const n = Math.min(Number(mv.amount) || 0, getClansIn(src, player.color));
          if (n <= 0) continue;
          deltaClansIn(src, player.color, -n);
          deltaClansIn(territory, player.color, n);
          moved += n;
        }
      } else {
        for (const src of adjList) {
          if (payload.fromTerritoryId && src.id !== payload.fromTerritoryId) continue;
          const have = getClansIn(src, player.color);
          if (have <= 0) continue;
          const n = getChieftainColor(src) === player.color ? Math.max(0, have - 1) : have;
          if (n <= 0) continue;
          deltaClansIn(src, player.color, -n);
          deltaClansIn(territory, player.color, n);
          moved += n;
        }
      }
      if (moved > 0) {
        addLog(state, 'CLASH', `${player.name} brought ${moved} settler${moved > 1 ? 's' : ''} into the battle.`);
      }
      placeClans(state, player, territory, 1, events);
      clash.maneuversMade += 1;
      afterManeuver(state, events);
      return;
    }

    case 'epic.lemminkainens_skis': {
      const adjList = getAdjacentTerritories(state, territory);
      let dest = payload.toTerritoryId
        ? adjList.find((t) => t.id === payload.toTerritoryId)
        : null;
      if (!dest) {
        dest = [...adjList].sort(
          (a, b) =>
            (getChieftainColor(b) === player.color ? 1 : 0) -
              (getChieftainColor(a) === player.color ? 1 : 0) ||
            getClansIn(b, player.color) - getClansIn(a, player.color) ||
            a.id.localeCompare(b.id)
        )[0];
      }
      if (dest) {
        const totalMine = getClansIn(territory, player.color);
        const amount = payload.amount !== undefined ? Math.min(Number(payload.amount), totalMine) : totalMine;
        if (amount > 0) {
          deltaClansIn(territory, player.color, -amount);
          deltaClansIn(dest, player.color, amount);
          const rem = getClansIn(territory, player.color);
          if ((clash.sheltered[player.color] || 0) > rem) {
            clash.sheltered[player.color] = rem;
          }
          const destName = getTerritoryDef(dest.defId)?.name || dest.id;
          addLog(state, 'CLASH', `${player.name} moved ${amount} settler(s) to ${destName} via Lemminkäinen’s Skis (no feud).`);
          pushEvent(events, 'CLANS_MOVED', {
            playerId: player.id,
            fromTerritoryId: territory.id,
            toTerritoryId: dest.id,
            amount,
          });
        }
      }
      clash.maneuversMade += 1;
      afterManeuver(state, events);
      return;
    }

    case 'action.sword_bearer': {
      placeClans(state, player, territory, 1, events);
      const chosen = payload.targetPlayerId ? getPlayer(state, payload.targetPlayerId) : null;
      if (chosen && getExposedCount(state, clash, chosen.color) > 0) {
        clash.nextManeuverPlayerId = chosen.id;
      } else {
        clash.nextManeuverPlayerId = player.id;
      }
      promptNextManeuver(state, events);
      return;
    }

    case 'epic.sung_into_the_swamp': {
      clash.noTriskels = true;
      addLog(state, 'CLASH', "Sung into the Swamp forbids all Knot cards for the rest of this feud!");
      pushEvent(events, 'TRISKELS_LOCKED', { territoryId: territory.id });
      clash.nextManeuverPlayerId = player.id;
      promptNextManeuver(state, events);
      return;
    }

    default:
      afterManeuver(state, events);
  }
}

/**
 * Handles `{ type: 'ATTACK_RESPONSE', payload: { choice: 'REMOVE_CLAN' | 'DISCARD_ACTION' | 'PLAY_TRISKEL', cardId?, territoryId? } }`
 */
export function applyAttackResponse(state, playerId, payload = {}, events = null) {
  const clash = state.clash;
  if (!clash || state.pending?.kind !== 'ATTACK_RESPONSE' || !clash.pendingAttack) {
    throw new Error('Not currently waiting for a Strike response.');
  }
  if (state.pending.playerId !== playerId) {
    throw new Error(`It is not ${playerId}'s turn to respond to the Strike.`);
  }
  const target = getPlayer(state, playerId);
  resolveAttackOutcome(state, target, payload, events);
}

function resolveAttackOutcome(state, target, payload, events) {
  const clash = state.clash;
  const territory = getTerritory(state, clash.territoryId);
  const { attackerId, ironMine } = clash.pendingAttack;
  const attacker = getPlayer(state, attackerId);

  const choice = payload.choice || 'REMOVE_CLAN';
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
    addLog(state, 'CLASH', `${target.name} discarded a Village card to defend.`);
    pushEvent(events, 'DISCARDED_TO_ATTACK', { playerId: target.id, cardId: cid });
    return true;
  };

  if (choice === 'PLAY_TRISKEL') {
    const cardId = payload.cardId;
    const legalDef = getDefenceTriskels(state, target, clash);
    if (!cardId || !legalDef.includes(cardId)) {
      throw new Error(`Card ${cardId} cannot be played to defend this strike.`);
    }
    const def = getCardDef(cardId);
    removeCardFromHand(target, cardId);
    discardCardToZone(state, cardId);
    addLog(state, 'CARD', `${target.name} played ${def.name} (Knot) to answer the strike!`);
    pushEvent(events, 'CARD_PLAYED', { playerId: target.id, cardId, triskel: true });

    if (cardId === 'advantage.birch_hill' || cardId === 'epic.ilmarinens_armour') {
      addLog(state, 'CLASH', `${target.name} ignored the strike!`);
      pushEvent(events, 'ATTACK_IGNORED', { playerId: target.id, territoryId: territory.id });
    } else if (cardId === 'epic.lemminkainens_escape') {
      const validDests = Object.values(state.territories).filter(
        (t) => t.id !== territory.id && getClansIn(t, target.color) > 0
      );
      const dest =
        (payload.territoryId && validDests.find((t) => t.id === payload.territoryId)) ||
        validDests.sort((a, b) => getClansIn(b, target.color) - getClansIn(a, target.color))[0];
      if (dest) {
        deltaClansIn(territory, target.color, -1);
        deltaClansIn(dest, target.color, 1);
        removedOpposing = true;
        const dName = getTerritoryDef(dest.defId)?.name || dest.id;
        addLog(
          state,
          'CLASH',
          `${target.name}'s settler escaped to ${dName} via Lemminkäinen’s Escape (no feud).`
        );
        pushEvent(events, 'CLANS_MOVED', {
          playerId: target.id,
          fromTerritoryId: territory.id,
          toTerritoryId: dest.id,
          amount: 1,
        });
      }
      if (ironMine) discardTargetAction(payload.discardCardId);
    } else if (cardId === 'epic.lemminkainens_mother') {
      clash.cauldronColor = target.color;
      removeClan(state, territory, target.color, events);
      removedOpposing = true;
      if (ironMine) discardTargetAction(payload.discardCardId);
    }
  } else if (choice === 'DISCARD_ACTION') {
    if (ironMine) {
      throw new Error('Bog Iron Works forces removing a settler AND discarding a Village card.');
    }
    if (getActionCardsInHand(target).length === 0) {
      throw new Error('You have no Village cards to discard.');
    }
    discardTargetAction(payload.cardId);
  } else if (choice === 'REMOVE_CLAN') {
    removeClan(state, territory, target.color, events);
    removedOpposing = true;
    if (ironMine) {
      discardTargetAction(payload.cardId);
    }
  } else {
    throw new Error(`Invalid strike response choice: ${choice}`);
  }

  clash.pendingAttack = null;
  clash.maneuversMade += 1;

  if (!clash.noTriskels) {
    openReactionWindow(
      state,
      {
        trigger: 'AFTER_ATTACK',
        queue: [attacker.id],
        subjectPlayerId: attacker.id,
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
 * Ends the active clash, resolves Lemminkäinen’s Mother, launches any queued clashes, or finishes the Season turn.
 */
export function endClash(state, events = null) {
  const clash = state.clash;
  if (!clash) return;

  const territory = getTerritory(state, clash.territoryId);
  if (clash.cauldronColor && clash.cauldronCount > 0) {
    const owner = state.players.find((p) => p.color === clash.cauldronColor);
    const back = Math.min(3, clash.cauldronCount);
    const excess = clash.cauldronCount - back;
    deltaClansIn(territory, clash.cauldronColor, back);
    if (owner) owner.clanReserve += excess;
    const tName = getTerritoryDef(territory.defId)?.name || territory.id;
    addLog(
      state,
      'CLASH',
      `Lemminkäinen’s Mother returned ${back} settler${back > 1 ? 's' : ''} of ${owner ? owner.name : clash.cauldronColor} to ${tName}.`
    );
    pushEvent(events, 'CAULDRON_RETURNED', {
      playerId: owner?.id || null,
      territoryId: territory.id,
      amount: back,
    });
  }

  const queued = [...clash.queuedTerritories];
  const instigatorId = clash.instigatorId;
  const tName = getTerritoryDef(territory.defId)?.name || territory.id;
  addLog(state, 'CLASH', `Feud in ${tName} ended.`);
  pushEvent(events, 'CLASH_ENDED', { territoryId: territory.id });
  state.clash = null;

  // Resolve any queued clashes (e.g. from Slash and Burn spreading into multiple enemy territories).
  // The rest of the queue travels with the new clash, so if it ends instantly its own endClash
  // carries on with the remaining territories before the turn finishes.
  while (queued.length > 0) {
    const nextTid = queued.shift();
    const nextT = getTerritory(state, nextTid);
    if (!nextT) continue;
    const presentCount = state.players.filter((p) => getClansIn(nextT, p.color) > 0).length;
    if (presentCount >= 2) {
      startClash(state, nextTid, instigatorId, events, queued);
      return;
    }
  }

  state.phase = 'SEASON';
  finishSeasonTurn(state, events);
}
