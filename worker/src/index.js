/**
 * Cloudflare Worker + Durable Object authoritative server for Finnish (`worker/src/index.js`).
 *
 * One SQLite-backed Durable Object (`InisRoom`) per room code:
 * - Authoritative Finnish rules engine & hidden-information redaction per connected WebSocket.
 * - WebSocket Hibernation API + auto-response for keep-alive pings (rooms sleep between moves).
 * - Server-side AI bot turns driven by Durable Object Alarms.
 * - Automatic idle room cleanup so abandoned lobbies/games don't linger in storage.
 */

import {
  CLOSE_NOT_FOUND,
  EMOTES,
  EMOTE_COOLDOWN_MS,
  MAX_MESSAGE_BYTES,
  PROTOCOL_VERSION,
  normalizeRoomCode,
  playerIdForSeat,
  randomRoomCode,
} from '../../src/mp/protocol.js';
import {
  applyRoomAction,
  cleanSpectatorName,
  createRoom,
  dropOutdatedGame,
  freeSeat,
  getBotDelayMs,
  handSeatToBot,
  joinSeat,
  leaveSeat,
  maybeStartRematch,
  needsBotMove,
  rematchRoomGame,
  renameSeat,
  returnRoomToLobby,
  setSeatConnected,
  startRoomGame,
  stepRoomBot,
  toPlayerPayload,
  toRoomView,
  updateConfig,
} from '../../src/mp/room.js';

const ROOM_KEY = 'room';
const LOBBY_IDLE_MS = 2 * 60 * 60 * 1000; // 2 hours for empty unstarted lobby
const GAME_IDLE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days for empty active/finished game

function isOriginAllowed(origin, allowedCsv) {
  if (!origin || !allowedCsv || allowedCsv.trim() === '*') return true;
  try {
    const parsed = new URL(origin);
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return true;
  } catch {
    return false;
  }
  const rules = allowedCsv
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const rule of rules) {
    if (rule === '*' || rule === origin) return true;
    if (rule.includes('*')) {
      const escaped = rule.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]+');
      if (new RegExp(`^${escaped}$`).test(origin)) return true;
    }
  }
  return false;
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin');
  const allowed = env?.ALLOWED_ORIGINS;
  const allowOrigin =
    allowed && allowed.trim() !== '*' && origin && isOriginAllowed(origin, allowed)
      ? origin
      : '*';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

function jsonResponse(body, status = 200, request = null, env = null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...(request ? corsHeaders(request, env) : { 'Access-Control-Allow-Origin': '*' }),
    },
  });
}

function makeWebSocketPair() {
  /* global WebSocketPair */
  return new WebSocketPair();
}

export class InisRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.room = null;
    // In-memory only: losing it on hibernation just resets the emote cooldown
    this.lastEmoteAt = new WeakMap();
    /* global WebSocketRequestResponsePair */
    if (
      typeof WebSocketRequestResponsePair !== 'undefined' &&
      typeof ctx.setWebSocketAutoResponse === 'function'
    ) {
      ctx.setWebSocketAutoResponse(
        new WebSocketRequestResponsePair('{"type":"ping"}', '{"type":"pong"}')
      );
    }
  }

  async loadRoom() {
    if (!this.room) {
      this.room = (await this.ctx.storage.get(ROOM_KEY)) || null;
      dropOutdatedGame(this.room);
    }
    return this.room;
  }

  async saveRoom(room) {
    this.room = room;
    await this.ctx.storage.put(ROOM_KEY, room);
  }

  send(ws, msg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // Socket already closed
    }
  }

  getAttachment(ws) {
    try {
      const att = ws.deserializeAttachment();
      if (att && typeof att === 'object') {
        return {
          seat: typeof att.seat === 'number' ? att.seat : null,
          joined: Boolean(att.joined),
          name: typeof att.name === 'string' ? att.name : '',
          spectate: Boolean(att.spectate),
        };
      }
    } catch {
      // Ignore attachment errors
    }
    return { seat: null, joined: false, name: '', spectate: false };
  }

  setAttachment(ws, patch) {
    try {
      ws.serializeAttachment({ ...this.getAttachment(ws), ...patch });
    } catch {
      // Socket already closed
    }
  }

  /** Open sockets, minus one that is closing right now (the runtime may still list it). */
  liveSockets(exclude = null) {
    return this.ctx.getWebSockets().filter((ws) => ws !== exclude);
  }

  /** Names of everyone watching without a seat. */
  spectatorNames(exclude = null) {
    const names = [];
    for (const ws of this.liveSockets(exclude)) {
      const att = this.getAttachment(ws);
      if (att.joined && att.seat === null) names.push(att.name || 'Spectator');
    }
    return names;
  }

  /**
   * Reconciles attached seats after lobby config changes (e.g. player count reduced or seat toggled
   * to bot, or the host removed a player). A socket that loses its seat is told why.
   */
  reconcileSockets(room, message = 'The host changed the seats, so you are now watching. You can take an open seat from the lobby.') {
    for (const ws of this.liveSockets()) {
      const att = this.getAttachment(ws);
      if (att.seat !== null) {
        const seatObj = room.seats[att.seat];
        if (!seatObj || seatObj.kind !== 'human' || !seatObj.token) {
          this.setAttachment(ws, { seat: null, spectate: true });
          this.send(ws, {
            type: 'notice',
            code: 'seat-removed',
            message,
          });
        }
      }
    }
  }

  broadcast(room, events = [], exclude = null) {
    const spectators = this.spectatorNames(exclude);
    for (const ws of this.liveSockets(exclude)) {
      const att = this.getAttachment(ws);
      const payload = toPlayerPayload(room, att.seat, events, { spectators });
      this.send(ws, {
        type: 'state',
        room: payload.room,
        view: payload.view,
        events: payload.events,
      });
    }
  }

  async scheduleAlarmIfNeeded(room, exclude = null) {
    const sockets = this.liveSockets(exclude);
    // Bots only play while someone is watching; the next visitor's join restarts them
    if (needsBotMove(room) && sockets.length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + getBotDelayMs(room));
      return;
    }
    if (sockets.length === 0) {
      const ttl = room.state ? GAME_IDLE_MS : LOBBY_IDLE_MS;
      await this.ctx.storage.setAlarm(Date.now() + ttl);
    } else if (typeof this.ctx.storage.deleteAlarm === 'function') {
      await this.ctx.storage.deleteAlarm();
    }
  }

  async fetch(request) {
    const url = new URL(request.url);
    const code = normalizeRoomCode(url.searchParams.get('code') || '') || 'ROOM';

    if (request.method === 'POST' && url.pathname.endsWith('/init')) {
      const existing = await this.loadRoom();
      if (existing) {
        return jsonResponse({ exists: true, room: toRoomView(existing, null) }, 409, request, this.env);
      }
      const body = await request.json().catch(() => ({}));
      const room = createRoom(code, {
        playerCount: body?.playerCount,
        seats: body?.seats,
        // Fixed seeds would let the room creator predict every deal; only allowed for local testing
        seed: this.env?.ALLOW_FIXED_SEEDS === 'true' ? body?.seed : undefined,
        botSpeed: body?.botSpeed,
      });
      await this.saveRoom(room);
      await this.ctx.storage.setAlarm(Date.now() + LOBBY_IDLE_MS);
      return jsonResponse({ code: room.code, room: toRoomView(room, null) }, 201, request, this.env);
    }

    if (request.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const existing = await this.loadRoom();
      const pair = makeWebSocketPair();
      const client = pair[0];
      const server = pair[1];

      if (!existing) {
        server.accept();
        this.send(server, { type: 'error', message: `Room ${code} not found.` });
        server.close(CLOSE_NOT_FOUND, 'Room not found');
        return new Response(null, { status: 101, webSocket: client });
      }

      this.ctx.acceptWebSocket(server);
      server.serializeAttachment({ seat: null, joined: false, name: '', spectate: false });
      return new Response(null, { status: 101, webSocket: client });
    }

    const room = await this.loadRoom();
    if (!room) {
      return jsonResponse({ exists: false, error: `Room ${code} not found.` }, 404, request, this.env);
    }
    return jsonResponse({ exists: true, room: toRoomView(room, null) }, 200, request, this.env);
  }

  async webSocketMessage(ws, message) {
    let text;
    if (typeof message === 'string') {
      if (message.length > MAX_MESSAGE_BYTES) {
        this.send(ws, { type: 'error', message: 'Message too large.' });
        return;
      }
      text = message;
    } else if (message instanceof ArrayBuffer) {
      if (message.byteLength > MAX_MESSAGE_BYTES) {
        this.send(ws, { type: 'error', message: 'Message too large.' });
        return;
      }
      text = new TextDecoder().decode(message);
    } else {
      this.send(ws, { type: 'error', message: 'Unsupported message format.' });
      return;
    }

    let msg;
    try {
      msg = JSON.parse(text);
    } catch {
      this.send(ws, { type: 'error', message: 'Invalid JSON message.' });
      return;
    }
    if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') {
      this.send(ws, { type: 'error', message: 'Malformed message.' });
      return;
    }

    if (msg.type === 'ping') {
      this.send(ws, { type: 'pong' });
      return;
    }

    const room = await this.loadRoom();
    if (!room) {
      this.send(ws, { type: 'error', message: 'Room no longer exists.' });
      try {
        ws.close(CLOSE_NOT_FOUND, 'Room not found');
      } catch {
        // Ignore close error
      }
      return;
    }

    const att = this.getAttachment(ws);

    if (msg.type === 'join') {
      if (att.seat !== null) {
        // One seat per connection: stops a single visitor from claiming every open seat
        this.send(ws, { type: 'error', message: 'This connection already holds a seat.' });
        return;
      }
      const name = typeof msg.name === 'string' ? msg.name : '';
      const spectate = Boolean(msg.spectate);
      const joined = joinSeat(room, {
        name,
        token: typeof msg.token === 'string' ? msg.token : undefined,
        seat: Number.isInteger(msg.seat) ? msg.seat : undefined,
        spectate,
      });
      const seatName = joined.seat !== null ? room.seats[joined.seat].name : cleanSpectatorName(name);
      this.setAttachment(ws, { seat: joined.seat, joined: true, name: seatName, spectate });
      await this.saveRoom(room);

      const payload = toPlayerPayload(room, joined.seat, [], { spectators: this.spectatorNames() });
      this.send(ws, {
        type: 'welcome',
        protocolVersion: PROTOCOL_VERSION,
        seat: joined.seat,
        playerId: playerIdForSeat(joined.seat),
        token: joined.token,
        seatLost: joined.seatLost,
        room: payload.room,
        view: payload.view,
      });
      this.broadcast(room, []);
      await this.scheduleAlarmIfNeeded(room);
      return;
    }

    if (msg.type === 'emote') {
      if (att.seat === null) {
        this.send(ws, { type: 'error', message: 'Only players can send reactions.' });
        return;
      }
      if (!EMOTES.includes(msg.emote)) {
        this.send(ws, { type: 'error', message: 'Unknown reaction.' });
        return;
      }
      const now = Date.now();
      if (now - (this.lastEmoteAt.get(ws) || 0) < EMOTE_COOLDOWN_MS) return;
      this.lastEmoteAt.set(ws, now);
      for (const other of this.liveSockets()) {
        this.send(other, { type: 'emote', seat: att.seat, emote: msg.emote });
      }
      return;
    }

    let err = null;
    let events = [];

    switch (msg.type) {
      case 'config':
        err = updateConfig(room, att.seat, {
          seats: msg.seats,
          playerCount: msg.playerCount,
          seed: this.env?.ALLOW_FIXED_SEEDS === 'true' ? msg.seed : undefined,
          botSpeed: msg.botSpeed,
        });
        if (!err) this.reconcileSockets(room);
        break;

      case 'kick':
        err = freeSeat(room, att.seat, msg.seat);
        if (!err) this.reconcileSockets(room, 'The host removed you from your seat. You are now watching.');
        break;

      case 'botify':
        err = handSeatToBot(room, att.seat, msg.seat);
        break;

      case 'rename':
        err = renameSeat(room, att.seat, msg.name);
        break;

      case 'start':
        err = startRoomGame(room, att.seat);
        break;

      case 'action': {
        const res = applyRoomAction(room, att.seat, msg.action);
        if (!res.ok) err = res.error;
        else events = res.events;
        break;
      }

      case 'rematch':
        err = rematchRoomGame(room, att.seat, { ready: msg.ready !== false, force: Boolean(msg.force) });
        break;

      case 'lobby':
        err = returnRoomToLobby(room, att.seat);
        break;

      case 'leave':
        err = leaveSeat(room, att.seat);
        if (!err) {
          // Covers other tabs holding the same seat too, so none of them keeps playing it
          for (const other of this.liveSockets()) {
            if (this.getAttachment(other).seat === att.seat) {
              this.setAttachment(other, { seat: null, spectate: true });
            }
          }
          maybeStartRematch(room);
        }
        break;

      default:
        err = `Unknown message type: ${msg.type}`;
        break;
    }

    if (err) {
      this.send(ws, { type: 'error', message: err });
      return;
    }

    await this.saveRoom(room);
    this.broadcast(room, events);
    await this.scheduleAlarmIfNeeded(room);
  }

  async webSocketClose(ws) {
    const att = this.getAttachment(ws);
    const room = await this.loadRoom();
    if (!room) return;

    let changed = false;
    if (att.seat !== null) {
      const stillHere = this.liveSockets(ws).some((other) => this.getAttachment(other).seat === att.seat);
      if (!stillHere && setSeatConnected(room, att.seat, false)) {
        // Whoever was holding up a rematch is gone: the others may be ready now
        maybeStartRematch(room);
        changed = true;
      }
    }
    if (changed) {
      await this.saveRoom(room);
      this.broadcast(room, [], ws);
    } else if (att.joined && att.seat === null) {
      // A spectator left: refresh the watcher list
      this.broadcast(room, [], ws);
    }

    await this.scheduleAlarmIfNeeded(room, ws);
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }

  async alarm() {
    const room = await this.loadRoom();
    if (!room) return;

    if (needsBotMove(room) && this.liveSockets().length > 0) {
      try {
        const res = stepRoomBot(room);
        if (res.ok) {
          await this.saveRoom(room);
          this.broadcast(room, res.events);
        }
      } catch (err) {
        // Broadcast error to connected clients so no room fails silently
        for (const ws of this.ctx.getWebSockets()) {
          this.send(ws, { type: 'error', message: `Bot error: ${err?.message || 'unknown'}` });
        }
        // Retry later instead of leaving the room stalled forever
        await this.ctx.storage.setAlarm(Date.now() + 5000);
        return;
      }
      await this.scheduleAlarmIfNeeded(room);
      return;
    }

    // Idle room garbage collection
    const sockets = this.liveSockets();
    if (sockets.length === 0) {
      const ttl = room.state ? GAME_IDLE_MS : LOBBY_IDLE_MS;
      const idleElapsed = Date.now() - (room.updatedAt || room.createdAt || 0);
      if (idleElapsed >= ttl - 1000) {
        this.room = null;
        if (typeof this.ctx.storage.deleteAll === 'function') {
          await this.ctx.storage.deleteAll();
        } else if (typeof this.ctx.storage.delete === 'function') {
          await this.ctx.storage.delete(ROOM_KEY);
        }
      } else {
        await this.ctx.storage.setAlarm((room.updatedAt || Date.now()) + ttl);
      }
    }
  }
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    const origin = request.headers.get('Origin');
    if (origin && env?.ALLOWED_ORIGINS && !isOriginAllowed(origin, env.ALLOWED_ORIGINS)) {
      return jsonResponse({ error: 'Origin not allowed.' }, 403, request, env);
    }

    const url = new URL(request.url);
    const parts = url.pathname.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);

    // POST /api/rooms — allocate a fresh 4-char room code and initialize its Durable Object
    if (request.method === 'POST' && parts.length === 2 && parts[0] === 'api' && parts[1] === 'rooms') {
      const bodyText = await request.text();
      if (bodyText.length > MAX_MESSAGE_BYTES) {
        return jsonResponse({ error: 'Request body too large.' }, 413, request, env);
      }
      for (let attempt = 0; attempt < 6; attempt++) {
        const code = randomRoomCode(4);
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        const res = await stub.fetch(
          new Request(`https://room.internal/init?code=${code}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: bodyText || '{}',
          })
        );
        if (res.status !== 409) {
          const data = await res.text();
          return new Response(data, {
            status: res.status,
            headers: { 'Content-Type': 'application/json', ...corsHeaders(request, env) },
          });
        }
      }
      return jsonResponse({ error: 'Could not allocate a room code. Please try again.' }, 503, request, env);
    }

    // GET /api/rooms/:code or GET /api/rooms/:code/ws
    if (parts[0] === 'api' && parts[1] === 'rooms' && parts[2]) {
      const code = normalizeRoomCode(parts[2]);
      if (!code) {
        return jsonResponse({ error: 'Invalid room code.' }, 400, request, env);
      }
      const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
      const fwd = new URL(request.url);
      fwd.searchParams.set('code', code);
      return stub.fetch(new Request(fwd.toString(), request));
    }

    return jsonResponse({ ok: true, service: 'inis-mp' }, 200, request, env);
  },
};
