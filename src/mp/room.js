/**
 * Authoritative Online Room State Machine (`src/mp/room.js`).
 *
 * Pure ES module with zero DOM or Cloudflare runtime dependencies:
 * - Manages lobby seats (2–4 players, any mix of humans & AI bots), host controls,
 *   seat-claim tokens for seamless reconnection, and spectator mode.
 * - Executes all gameplay mutations through the authoritative Finnish engine (`applyAction`)
 *   and produces strictly per-viewer redacted views (`getPlayerView` + `redactEvents`).
 * - Runs identically inside a Cloudflare Durable Object and in Node.js unit tests.
 */

import { applyAction, createGame, getPlayerView, redactEvents } from '../engine/index.js';
import { PLAYER_COLORS } from '../engine/gameState.js';
import { runBotTurn } from '../ai/runBot.js';
import {
  DEFAULT_BOT_NAMES,
  PROTOCOL_VERSION,
  MP_BOT_SPEED_DELAYS,
  hashSeedString,
  playerIdForSeat,
  randomToken,
} from './protocol.js';

const MAX_NAME = 16;

function cleanName(raw, fallback) {
  const trimmed = typeof raw === 'string' ? raw.trim().slice(0, MAX_NAME) : '';
  return trimmed || fallback;
}

function cleanHumanName(raw, fallback) {
  const trimmed = typeof raw === 'string' ? raw.trim().slice(0, MAX_NAME) : '';
  return !trimmed || trimmed.toLowerCase() === 'you' ? fallback : trimmed;
}

function uniqueSeatName(room, seatIndex, raw) {
  const base = cleanHumanName(raw, `Player ${seatIndex + 1}`);
  const taken = new Set(
    room.seats
      .filter((s, i) => i !== seatIndex && (s.kind === 'bot' || s.token !== null))
      .map((s) => s.name.toLowerCase())
  );
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n <= 9; n++) {
    const suffix = ` (${n})`;
    const candidate = `${base.slice(0, MAX_NAME - suffix.length)}${suffix}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
  return `Player ${seatIndex + 1}`;
}

function defaultBotName(index, takenSet) {
  for (const candidate of DEFAULT_BOT_NAMES) {
    if (!takenSet.has(candidate.toLowerCase())) {
      takenSet.add(candidate.toLowerCase());
      return candidate;
    }
  }
  return `Bot ${index + 1}`;
}

function makeSeat(cfg, index, takenBotNames = new Set()) {
  if (cfg?.kind === 'bot') {
    const name = cleanName(cfg.name, defaultBotName(index, takenBotNames));
    takenBotNames.add(name.toLowerCase());
    return {
      kind: 'bot',
      name,
      token: null,
      connected: true,
    };
  }
  return {
    kind: 'human',
    name: cleanHumanName(cfg?.name, `Player ${index + 1}`),
    token: null,
    connected: false,
  };
}

function normalizeSeatSpec(rawSeats, playerCount) {
  if (Array.isArray(rawSeats) && rawSeats.length >= 2 && rawSeats.length <= 4) {
    return rawSeats.map((s, i) => ({
      kind: i === 0 ? 'human' : s?.kind === 'bot' ? 'bot' : 'human',
      name: s?.name,
    }));
  }
  const count = Number.isInteger(playerCount) && playerCount >= 2 && playerCount <= 4 ? playerCount : 3;
  const spec = [];
  for (let i = 0; i < count; i++) {
    spec.push({ kind: 'human' });
  }
  return spec;
}

/**
 * Creates a fresh lobby room ready to be persisted in Durable Object storage.
 */
export function createRoom(code, opts = {}) {
  const spec = normalizeSeatSpec(opts.seats, opts.playerCount);
  const takenBots = new Set();
  const botSpeed = MP_BOT_SPEED_DELAYS[opts.botSpeed] !== undefined ? opts.botSpeed : '1x';
  const seed = hashSeedString(opts.seed);
  const now = Date.now();
  return {
    version: 1,
    code,
    seats: spec.map((cfg, i) => makeSeat(cfg, i, takenBots)),
    seed,
    botSpeed,
    state: null,
    seq: 0,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Returns true when all human seats are claimed and the game has not started yet.
 */
export function canStartRoom(room) {
  if (!room || room.state !== null) return false;
  if (!Array.isArray(room.seats) || room.seats.length < 2 || room.seats.length > 4) return false;
  return room.seats.every((s) => s.kind === 'bot' || s.token !== null);
}

/**
 * Seat that holds host powers right now. Seat 1 (index 0) is the host, but if they drop out, the
 * lowest connected human seat stands in so a lobby or game is never stuck without anyone in charge.
 */
export function hostSeatOf(room) {
  const seats = Array.isArray(room?.seats) ? room.seats : [];
  const s0 = seats[0];
  if (s0 && s0.kind === 'human' && s0.connected) return 0;
  const idx = seats.findIndex((s) => s.kind === 'human' && s.token && s.connected);
  return idx >= 0 ? idx : 0;
}

export function isHostSeat(room, seat) {
  return Number.isInteger(seat) && seat === hostSeatOf(room);
}

/**
 * Joins a client to a room:
 * 1. If `token` matches an existing human seat, reclaims that seat (reconnect / reload).
 * 2. Otherwise, if in lobby and an open human seat exists, claims the requested or first open seat.
 * 3. Otherwise joins as a read-only spectator (`seat: null`).
 * With `spectate: true`, step 2 is skipped so a visitor can watch without taking an open seat.
 * It is also skipped for a token that no longer matches: someone the host removed must ask for a seat.
 * `seatLost` is true when a token was offered but no longer matches any seat (removed by the host).
 */
export function joinSeat(room, opts = {}) {
  const rawName = typeof opts.name === 'string' ? opts.name : '';
  const token = typeof opts.token === 'string' && opts.token ? opts.token : null;
  const result = joinSeatInner(room, rawName, token, Boolean(opts.spectate), opts.seat);
  return { ...result, seatLost: Boolean(token) && result.seat === null };
}

function joinSeatInner(room, rawName, token, spectate, requested) {

  if (token) {
    // A seat the host handed to the AI mid-game keeps its owner's token so they can take it back
    const covered = room.state
      ? room.seats.findIndex((s) => s.kind === 'bot' && s.coveredForHuman && s.token === token)
      : -1;
    if (covered >= 0) {
      const seatObj = room.seats[covered];
      seatObj.kind = 'human';
      seatObj.coveredForHuman = false;
      seatObj.connected = true;
      const gp = room.state.players[covered];
      if (gp) gp.isBot = false;
      room.seq += 1;
      room.updatedAt = Date.now();
      return { seat: covered, token, reclaimed: true };
    }
    const existing = room.seats.findIndex((s) => s.kind === 'human' && s.token === token);
    if (existing >= 0) {
      room.seats[existing].connected = true;
      if (!room.state && rawName.trim()) {
        room.seats[existing].name = uniqueSeatName(room, existing, rawName);
      }
      room.updatedAt = Date.now();
      return { seat: existing, token: room.seats[existing].token, reclaimed: true };
    }
  }

  if (!room.state && !spectate && !token) {
    const preferred =
      Number.isInteger(requested) &&
      room.seats[requested]?.kind === 'human' &&
      !room.seats[requested].token
        ? requested
        : room.seats.findIndex((s) => s.kind === 'human' && !s.token);
    if (preferred >= 0) {
      const minted = randomToken();
      room.seats[preferred].token = minted;
      room.seats[preferred].name = uniqueSeatName(room, preferred, rawName);
      room.seats[preferred].connected = true;
      room.seq += 1;
      room.updatedAt = Date.now();
      return { seat: preferred, token: minted, reclaimed: false };
    }
  }

  return { seat: null, token: null, reclaimed: false };
}

export function cleanSpectatorName(raw) {
  return cleanName(raw, 'Spectator');
}

export function setSeatConnected(room, seat, connected) {
  if (seat === null || seat === undefined) return false;
  const s = room.seats[seat];
  if (!s || s.kind !== 'human') return false;
  if (s.connected === connected) return false;
  s.connected = connected;
  room.updatedAt = Date.now();
  return true;
}

export function leaveSeat(room, seat) {
  if (seat === null || seat === undefined || !room.seats[seat] || room.seats[seat].kind !== 'human') {
    return 'You are not seated in this room.';
  }
  const seatObj = room.seats[seat];
  if (room.state && room.state.phase === 'GAME_OVER') {
    // Walking away from the results screen: just stop counting them for a rematch
    seatObj.connected = false;
    room.rematchVotes = (room.rematchVotes || []).filter((i) => i !== seat);
    room.seq += 1;
    room.updatedAt = Date.now();
    return null;
  }
  if (room.state) {
    // Leaving mid-game hands the seat to the AI so nobody waits on them; the token lets them return
    seatObj.kind = 'bot';
    seatObj.coveredForHuman = Boolean(seatObj.token);
    seatObj.connected = true;
    const gp = room.state.players[seat];
    if (gp) gp.isBot = true;
    room.seq += 1;
    room.updatedAt = Date.now();
    return null;
  }
  if (seat === 0) {
    return 'The host cannot vacate seat 1.';
  }
  seatObj.token = null;
  seatObj.connected = false;
  seatObj.name = `Player ${seat + 1}`;
  room.seq += 1;
  room.updatedAt = Date.now();
  return null;
}

/**
 * Lets the AI play every claimed seat whose owner is away, so a new game never opens waiting on
 * someone who isn't there. Owners keep their token and take the seat back by returning.
 */
function coverAbsentSeats(room) {
  for (const s of room.seats) {
    if (s.kind === 'human' && s.token && !s.connected) {
      s.kind = 'bot';
      s.coveredForHuman = true;
      s.connected = true;
    }
  }
}

/**
 * Host-only: during a game, hand a disconnected human's seat to the AI so the game can go on.
 * The seat keeps its owner's token, so if they come back they reclaim it automatically.
 */
export function handSeatToBot(room, seat, targetSeat) {
  if (!isHostSeat(room, seat)) return 'Only the host can hand a seat to the AI.';
  if (!room.state || room.state.phase === 'GAME_OVER') return 'No game in progress.';
  const target = room.seats[targetSeat];
  if (!Number.isInteger(targetSeat) || !target || target.kind !== 'human') {
    return 'That seat is not a human player.';
  }
  if (targetSeat === seat) return 'You cannot hand your own seat to the AI.';
  if (target.connected) return 'That player is still connected.';
  target.kind = 'bot';
  target.coveredForHuman = Boolean(target.token);
  target.connected = true;
  const gp = room.state.players[targetSeat];
  if (gp) gp.isBot = true;
  room.seq += 1;
  room.updatedAt = Date.now();
  return null;
}

/**
 * Host-only, lobby only: frees a claimed human seat (e.g. someone grabbed it uninvited).
 */
export function freeSeat(room, seat, targetSeat) {
  if (!isHostSeat(room, seat)) return 'Only the host can remove players.';
  if (room.state) return 'Players can only be removed in the lobby.';
  const target = room.seats[targetSeat];
  if (!Number.isInteger(targetSeat) || targetSeat === 0 || !target || target.kind !== 'human') {
    return 'That seat cannot be freed.';
  }
  target.token = null;
  target.connected = false;
  target.name = `Player ${targetSeat + 1}`;
  room.seq += 1;
  room.updatedAt = Date.now();
  return null;
}

export function renameSeat(room, seat, name) {
  if (seat === null || seat === undefined || !room.seats[seat] || room.seats[seat].kind !== 'human') {
    return 'Only seated players can change their name.';
  }
  if (room.state) {
    return 'Cannot rename after the game has started.';
  }
  room.seats[seat].name = uniqueSeatName(room, seat, name);
  room.seq += 1;
  room.updatedAt = Date.now();
  return null;
}

export function updateConfig(room, seat, patch = {}) {
  if (!isHostSeat(room, seat)) {
    return 'Only the host can change room settings.';
  }

  // Bot speed can be adjusted even during an active game
  if (patch.botSpeed !== undefined) {
    if (MP_BOT_SPEED_DELAYS[patch.botSpeed] === undefined) {
      return `Invalid bot speed: ${patch.botSpeed}`;
    }
    room.botSpeed = patch.botSpeed;
    if (room.state) {
      room.seq += 1;
      room.updatedAt = Date.now();
      return null;
    }
  }

  if (room.state) {
    if (patch.seats !== undefined || patch.playerCount !== undefined || patch.seed !== undefined) {
      return 'Cannot change room configuration after the game has started.';
    }
    return null;
  }

  if (patch.seed !== undefined) {
    room.seed = hashSeedString(patch.seed);
  }

  let nextSpec = null;
  if (Array.isArray(patch.seats)) {
    if (patch.seats.length < 2 || patch.seats.length > 4) {
      return 'A game needs 2 to 4 players.';
    }
    if (patch.seats.some((s) => !s || typeof s !== 'object')) {
      return 'Invalid seat list.';
    }
    if (patch.seats[0].kind !== 'human') {
      return 'Seat 1 must remain human (host).';
    }
    nextSpec = patch.seats;
  } else if (patch.playerCount !== undefined) {
    const count = Number(patch.playerCount);
    if (!Number.isInteger(count) || count < 2 || count > 4) {
      return 'A game needs 2 to 4 players.';
    }
    nextSpec = [];
    for (let i = 0; i < count; i++) {
      const existing = room.seats[i];
      nextSpec.push(existing ? { kind: existing.kind, name: existing.name } : { kind: 'human' });
    }
  }

  if (nextSpec) {
    const takenBots = new Set();
    for (let i = 0; i < nextSpec.length; i++) {
      const prev = room.seats[i];
      if (nextSpec[i].kind === 'bot' && prev?.kind === 'bot') {
        takenBots.add(prev.name.toLowerCase());
      }
    }
    room.seats = nextSpec.map((cfg, i) => {
      const prev = room.seats[i];
      if (cfg.kind === 'human' && prev?.kind === 'human') {
        return { ...prev };
      }
      if (cfg.kind === 'bot' && prev?.kind === 'bot') {
        return { ...prev };
      }
      return makeSeat(cfg, i, takenBots);
    });
  }

  room.seq += 1;
  room.updatedAt = Date.now();
  return null;
}

/**
 * Unpredictable 32-bit game seed. The engine is deterministic, so anyone who learns the seed can
 * predict every shuffle and deal: it must never be sent to clients.
 */
function secureRandomSeed() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] || 1;
  }
  return (Math.floor(Date.now() % 100000000) ^ Math.floor(Math.random() * 0x7fffffff)) || 1;
}

function startFreshGame(room, { useRoomSeed = true } = {}) {
  coverAbsentSeats(room);
  const seed =
    useRoomSeed && room.seed !== null && room.seed !== undefined ? room.seed : secureRandomSeed();
  const gameSeats = room.seats.map((s) => ({
    name: s.name,
    isBot: s.kind === 'bot',
  }));
  room.state = createGame({
    seats: gameSeats,
    seed,
    gameId: `finnish-${room.code}-${room.seq + 1}`,
  });
  room.protocolVersion = PROTOCOL_VERSION;
  room.rematchVotes = [];
  room.seq += 1;
  room.updatedAt = Date.now();
  return null;
}

export function startRoomGame(room, seat) {
  if (!isHostSeat(room, seat)) return 'Only the host can start the game.';
  if (room.state) return 'Game has already started.';
  if (!canStartRoom(room)) return 'Waiting for all human seats to be filled.';
  return startFreshGame(room, { useRoomSeed: true });
}

/** Seats whose vote a rematch waits for: humans who are here right now. */
export function rematchVoters(room) {
  return room.seats
    .map((s, i) => (s.kind === 'human' && s.token && s.connected ? i : -1))
    .filter((i) => i >= 0);
}

/**
 * Starts the rematch once every connected human has asked for one. Called after each vote and
 * whenever someone drops out, so one absent player never blocks the others.
 */
export function maybeStartRematch(room) {
  if (!room.state || room.state.phase !== 'GAME_OVER') return false;
  const votes = room.rematchVotes || [];
  const voters = rematchVoters(room);
  if (votes.length === 0 || voters.length === 0) return false;
  if (!voters.every((i) => votes.includes(i))) return false;
  startRematchNow(room);
  return true;
}

function startRematchNow(room) {
  for (const s of room.seats) {
    // Rematch keeps the AI covering an absent player; they can still reclaim with their token
    if (s.kind === 'bot' && s.coveredForHuman) s.connected = true;
  }
  startFreshGame(room, { useRoomSeed: false });
}

/**
 * A seated player asks for (or withdraws from) a rematch. The new game starts when every connected
 * human is ready. The host can pass `force` to start right away without waiting for the others.
 */
export function rematchRoomGame(room, seat, opts = {}) {
  if (seat === null || seat === undefined || room.seats[seat]?.kind !== 'human') {
    return 'Only seated players can start a rematch.';
  }
  if (!room.state || room.state.phase !== 'GAME_OVER') return 'Game is not finished yet.';
  if (opts.force) {
    if (!isHostSeat(room, seat)) return 'Only the host can start the rematch early.';
    startRematchNow(room);
    return null;
  }
  const ready = opts.ready !== false;
  const votes = new Set(room.rematchVotes || []);
  if (ready) votes.add(seat);
  else votes.delete(seat);
  room.rematchVotes = [...votes].sort((a, b) => a - b);
  room.seq += 1;
  room.updatedAt = Date.now();
  maybeStartRematch(room);
  return null;
}

function clearGame(room) {
  room.state = null;
  room.rematchVotes = [];
  for (const s of room.seats) {
    if (s.kind === 'bot' && s.coveredForHuman) {
      s.kind = 'human';
      s.coveredForHuman = false;
      s.connected = false;
    }
  }
  room.seq += 1;
  room.updatedAt = Date.now();
}

/**
 * A stored game from an older protocol can hold card ids this version doesn't know,
 * so the room goes back to its lobby instead. Returns true if a game was dropped.
 */
export function dropOutdatedGame(room) {
  if (!room?.state || room.protocolVersion === PROTOCOL_VERSION) return false;
  clearGame(room);
  return true;
}

export function returnRoomToLobby(room, seat) {
  if (!isHostSeat(room, seat)) return 'Only the host can return the room to the lobby.';
  if (!room.state) return 'Already in the lobby.';
  if (room.state.phase !== 'GAME_OVER') return 'Finish the current game before returning to the lobby.';
  clearGame(room);
  return null;
}

/**
 * Validates and applies a player's Finnish engine action.
 * Returns `{ ok: true, events }` or `{ ok: false, error }`.
 */
export function applyRoomAction(room, seat, action) {
  if (!room.state) {
    return { ok: false, error: 'Game has not started yet.' };
  }
  if (room.state.phase === 'GAME_OVER') {
    return { ok: false, error: 'The game is already over.' };
  }
  const playerId = playerIdForSeat(seat);
  if (!playerId) {
    return { ok: false, error: 'Spectators cannot perform game actions.' };
  }
  if (room.seats[seat]?.kind !== 'human') {
    return { ok: false, error: 'The AI is playing this seat. Rejoin the room to take it back.' };
  }
  try {
    const { state: nextState, events } = applyAction(room.state, playerId, action);
    room.state = nextState;
    room.seq += 1;
    room.updatedAt = Date.now();
    return { ok: true, events };
  } catch (err) {
    return { ok: false, error: err?.message || 'Illegal action.' };
  }
}

export function needsBotMove(room) {
  if (!room || !room.state || room.state.phase === 'GAME_OVER') return false;
  const pending = room.state.pending;
  if (!pending) return false;
  const actor = room.state.players.find((p) => p.id === pending.playerId);
  return Boolean(actor && actor.isBot);
}

export function getBotDelayMs(room) {
  return MP_BOT_SPEED_DELAYS[room?.botSpeed] ?? 600;
}

/**
 * Advances one AI bot decision using ONLY the bot's strictly redacted PlayerView.
 */
export function stepRoomBot(room) {
  if (!needsBotMove(room)) return { ok: false, events: [] };
  const actorId = room.state.pending.playerId;
  // Falls back to always-legal moves if the bot's choice is rejected, so a room never stalls on a bot
  const { state: nextState, events } = runBotTurn(room.state, actorId);
  room.state = nextState;
  room.seq += 1;
  room.updatedAt = Date.now();
  return { ok: true, events };
}

/**
 * Produces a public, token-free lobby/room metadata view for a specific seat (or null for spectator).
 */
export function toRoomView(room, mySeat, extras = {}) {
  const hostSeat = hostSeatOf(room);
  const seats = room.seats.map((s, index) => ({
    index,
    playerId: `p${index}`,
    color: PLAYER_COLORS[index] || 'crimson',
    kind: s.kind,
    name: s.name,
    claimed: s.kind === 'bot' || s.token !== null,
    connected: Boolean(s.connected),
    coveredByBot: Boolean(s.kind === 'bot' && s.coveredForHuman),
  }));
  return {
    code: room.code,
    seats,
    // Never expose the seed itself: knowing it reveals every future deal
    hasFixedSeed: room.seed !== null && room.seed !== undefined,
    botSpeed: room.botSpeed,
    started: room.state !== null,
    phase: room.state ? room.state.phase : 'LOBBY',
    seq: room.seq,
    mySeat: typeof mySeat === 'number' ? mySeat : null,
    myPlayerId: playerIdForSeat(mySeat),
    isHost: typeof mySeat === 'number' && mySeat === hostSeat,
    hostSeat,
    rematchVotes: room.state && room.state.phase === 'GAME_OVER' ? [...(room.rematchVotes || [])] : [],
    rematchVoters: room.state && room.state.phase === 'GAME_OVER' ? rematchVoters(room) : [],
    spectators: Array.isArray(extras.spectators) ? extras.spectators.slice(0, 20) : [],
    canStart: canStartRoom(room),
    hasBots: room.seats.some((s) => s.kind === 'bot'),
    updatedAt: room.updatedAt,
  };
}

/**
 * Produces the complete per-socket payload with strictly redacted PlayerView and Events.
 */
export function toPlayerPayload(room, mySeat, events = [], extras = {}) {
  const viewerId = playerIdForSeat(mySeat);
  return {
    room: toRoomView(room, mySeat, extras),
    view: room.state ? getPlayerView(room.state, viewerId) : null,
    events: room.state ? redactEvents(events, viewerId) : [],
  };
}
