/**
 * Game state factory, hex-grid board topology, and shared pure state helpers.
 * Entire state is strictly plain JSON-serializable (no classes, Maps, Sets, or functions).
 */

import { TERRITORIES, getTerritoryDef } from '../data/territories.js';
import { CARD_TYPE, getCardDef, getEpicDeckIds } from '../data/cards.js';
import { normalizeSeed, nextInt, shuffleInPlace } from './prng.js';
import { getChieftainColor } from './victory.js';

export const PLAYER_COLORS = Object.freeze(['crimson', 'cobalt', 'ochre', 'emerald']);

export const COLOR_META = Object.freeze({
  crimson: { label: 'Crimson', hex: '#d14b4b', soft: '#5e1e1e' },
  cobalt: { label: 'Cobalt', hex: '#4a8fe7', soft: '#1b385e' },
  ochre: { label: 'Ochre', hex: '#e0a938', soft: '#5b4314' },
  emerald: { label: 'Emerald', hex: '#46b87b', soft: '#17482f' },
});

export const HEX_DIRECTIONS = Object.freeze([
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [0, 1],
]);

export function hexKey(q, r) {
  return `${q},${r}`;
}

export function hexDistance(q1, r1, q2, r2) {
  const dq = q1 - q2;
  const dr = r1 - r2;
  return (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
}

export function hexNeighbors(q, r) {
  return HEX_DIRECTIONS.map(([dq, dr]) => ({ q: q + dq, r: r + dr }));
}

/**
 * Returns all legal empty hex coordinates for placing a new territory tile.
 * Finnish placement rule: if >= 2 territories exist, a new tile MUST touch at least 2 existing territories.
 * If `anchorId` is specified, the hex must also be adjacent to that anchor territory.
 */
export function getValidExploreHexes(state, anchorId = null) {
  const placed = Object.values(state.territories);
  if (placed.length === 0) return [{ q: 0, r: 0, touching: 0 }];

  const occupied = new Set(placed.map((t) => hexKey(t.q, t.r)));
  const candidates = new Map();
  const sources = anchorId && state.territories[anchorId] ? [state.territories[anchorId]] : placed;

  for (const t of sources) {
    for (const n of hexNeighbors(t.q, t.r)) {
      const k = hexKey(n.q, n.r);
      if (!occupied.has(k) && !candidates.has(k)) {
        let touching = 0;
        for (const nn of hexNeighbors(n.q, n.r)) {
          if (occupied.has(hexKey(nn.q, nn.r))) touching += 1;
        }
        candidates.set(k, { q: n.q, r: n.r, touching });
      }
    }
  }

  const minTouch = placed.length >= 2 ? 2 : 1;
  let valid = [...candidates.values()].filter((c) => c.touching >= minTouch);
  if (valid.length === 0) {
    valid = [...candidates.values()];
  }
  valid.sort(
    (a, b) =>
      b.touching - a.touching ||
      hexDistance(a.q, a.r, 0, 0) - hexDistance(b.q, b.r, 0, 0) ||
      a.q - b.q ||
      a.r - b.r
  );
  return valid;
}

/**
 * Places a territory tile with `defId` at axial hex `(q, r)` and links all adjacent neighbors.
 * Also reveals its matching Advantage card into `availableAdvantages`.
 */
export function placeHexTerritory(state, defId, q, r) {
  const existing = Object.values(state.territories);
  const id = `T${existing.length}`;
  const def = getTerritoryDef(defId);
  const territory = {
    id,
    defId,
    q,
    r,
    adjacent: [],
    hasCapital: false,
    citadels: 0,
    sanctuaries: 0,
    hasFestival: false,
    festivalUsed: false,
    clans: {},
  };

  for (const other of existing) {
    if (hexDistance(other.q, other.r, q, r) === 1) {
      territory.adjacent.push(other.id);
      if (!other.adjacent.includes(id)) {
        other.adjacent.push(id);
        other.adjacent.sort();
      }
    }
  }
  territory.adjacent.sort();
  state.territories[id] = territory;

  if (def && def.advantageCardId) {
    if (
      !state.availableAdvantages.includes(def.advantageCardId) &&
      !state.playedAdvantages.includes(def.advantageCardId) &&
      !state.players.some((p) => p.hand.includes(def.advantageCardId))
    ) {
      state.availableAdvantages.push(def.advantageCardId);
    }
  }

  // River of Tuonela begins with 1 Sanctuary (if any remain in supply)
  if (def && def.startsWithSanctuary && state.sanctuariesRemaining > 0) {
    territory.sanctuaries += 1;
    state.sanctuariesRemaining -= 1;
  }

  return territory;
}

/**
 * Creates a fresh, deterministic Finnish game state (2–4 players).
 */
export function createInitialState({
  playerCount = 3,
  seed = Date.now(),
  humanName = 'You',
  botNames = ['Aino', 'Eero', 'Helmi'],
  allBots = false,
  seats = null,
  gameId = null,
} = {}) {
  const effectiveCount = Array.isArray(seats) && seats.length > 0 ? seats.length : playerCount;
  if (effectiveCount < 2 || effectiveCount > 4) {
    throw new Error(`Finnish supports 2 to 4 players (got ${effectiveCount}).`);
  }

  const normalizedSeed = normalizeSeed(seed);
  const players = [];
  for (let i = 0; i < effectiveCount; i++) {
    let isBot;
    let name;
    if (Array.isArray(seats) && seats.length > 0) {
      isBot = Boolean(seats[i]?.isBot);
      name =
        (seats[i]?.name && String(seats[i].name).trim()) ||
        (isBot ? botNames[i] || `Bot ${i + 1}` : `Player ${i + 1}`);
    } else {
      isBot = allBots ? true : i > 0;
      name = !isBot ? humanName : botNames[i - (allBots ? 0 : 1)] || `Bot ${i + 1}`;
    }
    players.push({
      id: `p${i}`,
      name,
      color: PLAYER_COLORS[i],
      isBot,
      clanReserve: 12,
      deeds: 0,
      hasPretender: false,
      hasPassed: false,
      hand: [],
      revealedInfo: [],
    });
  }
  playerCount = effectiveCount;

  const state = {
    version: 1,
    gameId: gameId || `finnish-${normalizedSeed}`,
    seed: normalizedSeed,
    rngState: normalizedSeed,
    round: 1,
    phase: 'SETUP_CAPITAL',
    setup: {
      clanRound: 0,
      turnOrder: [],
      cursor: 0,
    },
    players,
    brennIndex: 0,
    direction: 1,
    currentPlayerIndex: 0,
    brennHasOpened: false,
    consecutivePasses: 0,
    citadelsRemaining: 10,
    sanctuariesRemaining: 10,
    deedsRemaining: 8,
    pretendersRemaining: playerCount,
    territories: {},
    capitalTerritoryId: null,
    unexploredTerritories: [],
    actionDiscard: [],
    setAsideActionCard: null,
    epicDeck: [],
    epicDiscard: [],
    playedAdvantages: [],
    availableAdvantages: [],
    draft: null,
    lastSeasonPlay: null,
    resolvingCardId: null,
    clash: null,
    reaction: null,
    reactionStack: [],
    pendingChoice: null,
    pending: null,
    winnerId: null,
    winReason: null,
    log: [],
    nextLogId: 1,
    turnCount: 0,
  };

  // Shuffle Epic Tale deck
  state.epicDeck = shuffleInPlace(state, getEpicDeckIds());

  // Shuffle Territory tiles and place 1 per player
  const tilePool = shuffleInPlace(
    state,
    TERRITORIES.map((t) => t.id)
  );
  // Ensure at least one non-Swamp starting territory (always true since Swamp is 1 of 16 and playerCount >= 2)
  for (let i = 0; i < playerCount; i++) {
    const defId = tilePool.shift();
    const valid = getValidExploreHexes(state);
    const spot = valid[0];
    placeHexTerritory(state, defId, spot.q, spot.r);
  }
  state.unexploredTerritories = tilePool;

  // Assign random Brenn & flip Cranes for setup clan placement
  state.brennIndex = nextInt(state, playerCount);
  state.direction = nextInt(state, 2) === 0 ? 1 : -1;
  state.currentPlayerIndex = state.brennIndex;

  const brenn = state.players[state.brennIndex];
  addLog(
    state,
    'SYSTEM',
    `A new ${playerCount}-player game begins. ${brenn.name} is chosen as the first Elder.`
  );

  state.pending = {
    kind: 'SETUP_CAPITAL',
    playerId: brenn.id,
  };

  return state;
}

// ---------------------------------------------------------------------------
// Core query & mutation helpers
// ---------------------------------------------------------------------------

export function cloneState(state) {
  return JSON.parse(JSON.stringify(state));
}

export function getPlayer(state, playerId) {
  return state.players.find((p) => p.id === playerId) || null;
}

export function getPlayerIndex(state, playerId) {
  return state.players.findIndex((p) => p.id === playerId);
}

export function getPlayerByColor(state, color) {
  return state.players.find((p) => p.color === color) || null;
}

export function getTerritory(state, territoryId) {
  return territoryId ? state.territories[territoryId] || null : null;
}

export function getTerritoryByDef(state, defId) {
  return Object.values(state.territories).find((t) => t.defId === defId) || null;
}

export function getTotalCitadels(territory) {
  return (territory.citadels || 0) + (territory.hasCapital ? 1 : 0);
}

export function getClansIn(territory, color) {
  return (territory.clans && territory.clans[color]) || 0;
}

export function getTotalClansIn(territory) {
  let sum = 0;
  for (const cnt of Object.values(territory.clans || {})) {
    if (cnt > 0) sum += cnt;
  }
  return sum;
}

export function getPlayerTotalBoardClans(state, color) {
  let sum = 0;
  for (const t of Object.values(state.territories)) {
    sum += getClansIn(t, color);
  }
  return sum;
}

export function getOpponentsIn(state, territory, color) {
  return state.players.filter((p) => p.color !== color && getClansIn(territory, p.color) > 0);
}

export function hasOpponentsIn(territory, color) {
  for (const [c, cnt] of Object.entries(territory.clans || {})) {
    if (c !== color && cnt > 0) return true;
  }
  return false;
}

export function getPresentTerritories(state, color) {
  return Object.values(state.territories)
    .filter((t) => getClansIn(t, color) > 0)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function getAdjacentTerritories(state, territory) {
  return territory.adjacent
    .map((id) => state.territories[id])
    .filter(Boolean)
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function getAdjacentChieftainTerritories(state, player, fromTerritory) {
  return getAdjacentTerritories(state, fromTerritory).filter(
    (t) => getChieftainColor(t) === player.color
  );
}

export function mod(n, m) {
  return ((n % m) + m) % m;
}

export function nextSeatIndex(state, seatIndex) {
  return mod(seatIndex + state.direction, state.players.length);
}

export function getTurnOrderIndices(state, startIndex = state.brennIndex) {
  const n = state.players.length;
  const order = [];
  let idx = startIndex;
  for (let i = 0; i < n; i++) {
    order.push(idx);
    idx = nextSeatIndex(state, idx);
  }
  return order;
}

export function getTurnOrderIds(state, startIndex = state.brennIndex) {
  return getTurnOrderIndices(state, startIndex).map((i) => state.players[i].id);
}

export function getActionCardsInHand(player) {
  return player.hand.filter((cid) => getCardDef(cid)?.type === CARD_TYPE.ACTION);
}

export function getEpicCardsInHand(player) {
  return player.hand.filter((cid) => getCardDef(cid)?.type === CARD_TYPE.EPIC_TALE);
}

export function getAdvantageCardsInHand(player) {
  return player.hand.filter((cid) => getCardDef(cid)?.type === CARD_TYPE.ADVANTAGE);
}

export function addLog(state, type, text, visibleTo = null) {
  state.log.push({
    id: state.nextLogId++,
    round: state.round,
    type,
    text,
    visibleTo,
  });
  if (state.log.length > 250) {
    state.log.splice(0, state.log.length - 250);
  }
}

export function pushEvent(events, type, payload = {}) {
  if (events) {
    events.push({ type, ...payload });
  }
}

export function setClansIn(territory, color, count) {
  if (count <= 0) {
    delete territory.clans[color];
  } else {
    territory.clans[color] = count;
  }
}

export function deltaClansIn(territory, color, delta) {
  const next = getClansIn(territory, color) + delta;
  setClansIn(territory, color, next);
}

/**
 * Places up to `amount` clans from player's reserve onto `territory`.
 * Placing NEVER triggers Fells toll or Clashes.
 */
export function placeClans(state, player, territory, amount, events = null) {
  const actual = Math.min(amount, player.clanReserve);
  if (actual <= 0) return 0;
  deltaClansIn(territory, player.color, actual);
  player.clanReserve -= actual;
  const tName = getTerritoryDef(territory.defId)?.name || territory.id;
  addLog(state, 'CLANS', `${player.name} placed ${actual} settler${actual > 1 ? 's' : ''} in ${tName}.`);
  pushEvent(events, 'CLANS_PLACED', {
    playerId: player.id,
    territoryId: territory.id,
    amount: actual,
  });
  return actual;
}

/**
 * Removes 1 clan of `color` from `territory`, honoring Lemminkäinen’s Mother if active in a clash.
 */
export function removeClan(state, territory, color, events = null) {
  if (getClansIn(territory, color) <= 0) return false;
  deltaClansIn(territory, color, -1);
  const owner = getPlayerByColor(state, color);
  const tName = getTerritoryDef(territory.defId)?.name || territory.id;

  // Adjust sheltered clans if necessary
  if (state.clash && state.clash.territoryId === territory.id) {
    const remaining = getClansIn(territory, color);
    if ((state.clash.sheltered[color] || 0) > remaining) {
      state.clash.sheltered[color] = remaining;
    }
    if (state.clash.cauldronColor === color) {
      state.clash.cauldronCount += 1;
      addLog(
        state,
        'CLASH',
        `${owner ? owner.name : color}'s settler in ${tName} was saved by Lemminkäinen’s Mother.`
      );
      pushEvent(events, 'CLAN_REMOVED', {
        playerId: owner?.id || null,
        territoryId: territory.id,
        cauldron: true,
      });
      return true;
    }
  }

  if (owner) {
    owner.clanReserve += 1;
  }
  addLog(state, 'CLANS', `${owner ? owner.name : color} lost 1 settler in ${tName}.`);
  pushEvent(events, 'CLAN_REMOVED', {
    playerId: owner?.id || null,
    territoryId: territory.id,
  });
  return true;
}

export function buildCitadel(state, territory, events = null) {
  const def = getTerritoryDef(territory.defId);
  if (state.citadelsRemaining <= 0 || (def && !def.canBuildCitadel)) return false;
  territory.citadels += 1;
  state.citadelsRemaining -= 1;
  addLog(state, 'BUILD', `A Hillfort was built in ${def ? def.name : territory.id}.`);
  pushEvent(events, 'CITADEL_BUILT', { territoryId: territory.id });
  return true;
}

export function buildSanctuary(state, territory, events = null) {
  if (state.sanctuariesRemaining <= 0) return false;
  const def = getTerritoryDef(territory.defId);
  territory.sanctuaries += 1;
  state.sanctuariesRemaining -= 1;
  addLog(state, 'BUILD', `A Sacred Grove was built in ${def ? def.name : territory.id}.`);
  pushEvent(events, 'SANCTUARY_BUILT', { territoryId: territory.id });
  return true;
}

export function gainDeed(state, player, events = null) {
  if (state.deedsRemaining <= 0) return false;
  player.deeds += 1;
  state.deedsRemaining -= 1;
  addLog(state, 'DEED', `${player.name} gained a Verse (${player.deeds} total).`);
  pushEvent(events, 'DEED_GAINED', { playerId: player.id, deeds: player.deeds });
  return true;
}

export function discardCardToZone(state, cardId) {
  const def = getCardDef(cardId);
  if (!def) return;
  if (def.type === CARD_TYPE.ACTION) {
    if (!state.actionDiscard.includes(cardId)) state.actionDiscard.push(cardId);
  } else if (def.type === CARD_TYPE.EPIC_TALE) {
    if (!state.epicDiscard.includes(cardId)) state.epicDiscard.push(cardId);
  } else if (def.type === CARD_TYPE.ADVANTAGE) {
    if (!state.playedAdvantages.includes(cardId)) state.playedAdvantages.push(cardId);
  }
}

export function removeCardFromHand(player, cardId) {
  const idx = player.hand.indexOf(cardId);
  if (idx === -1) return false;
  player.hand.splice(idx, 1);
  return true;
}

/**
 * Draws 1 raw Epic Tale card ID from `epicDeck` (reshuffling `epicDiscard` if empty).
 * A card whose effect is still resolving stays in the discard pile, so it can never draw itself.
 */
export function drawRawEpicCard(state, events = null) {
  if (state.epicDeck.length === 0) {
    const held = state.epicDiscard.filter((cid) => cid === state.resolvingCardId);
    const pool = state.epicDiscard.filter((cid) => cid !== state.resolvingCardId);
    if (pool.length === 0) return null;
    state.epicDeck = shuffleInPlace(state, pool);
    state.epicDiscard = held;
    addLog(state, 'SYSTEM', 'Rune Song discard pile reshuffled into a new deck.');
    pushEvent(events, 'EPIC_DECK_RESHUFFLED', {});
  }
  return state.epicDeck.shift() || null;
}

/**
 * Deterministic 32-bit FNV-1a hash of the serialized game state for replay verification.
 */
export function computeStateHash(state) {
  const json = JSON.stringify(state);
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
