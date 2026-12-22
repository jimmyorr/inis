/**
 * Multiplayer Protocol, Authoritative Room & Cloudflare Durable Object Tests (`tests/mp.test.js`).
 *
 * Runs in pure Node.js (`node --test tests/mp.test.js`) with zero external dependencies.
 * Verifies:
 * - Room creation, code normalization, 404 on unknown room, and WS close 4004
 * - Lobby seats (2–4p), host-only config, Human/AI Bot toggling, rename, leave seat
 * - Strict anti-cheat & hidden-information isolation across Player 0, Player 1, and Spectator
 * - Full multi-round online gameplay over Durable Object WebSockets with out-of-turn rejection
 * - Seat-token reconnection mid-game and persistence across simulated Durable Object hibernation/eviction
 * - Server-side AI bot turns via Durable Object Alarms
 * - Rematch & Return to Lobby after GAME_OVER
 * - Rematch votes, spectators, leaving mid-game, acting host, quick reactions, bots pausing when empty
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CLOSE_NOT_FOUND,
  CODE_ALPHABET,
  hashSeedString,
  normalizeRoomCode,
  playerIdForSeat,
  randomRoomCode,
} from '../src/mp/protocol.js';
import {
  applyRoomAction,
  canStartRoom,
  createRoom,
  joinSeat,
  needsBotMove,
  rematchRoomGame,
  returnRoomToLobby,
  startRoomGame,
  stepRoomBot,
  toPlayerPayload,
  updateConfig,
  dropOutdatedGame,
} from '../src/mp/room.js';
import { chooseBotAction } from '../src/ai/bot.js';
import workerDefault, { InisRoom } from '../worker/src/index.js';

// ---------------------------------------------------------------------------
// In-memory Cloudflare Durable Object + Hibernating WebSocket Harness
// ---------------------------------------------------------------------------

class MockSocket {
  constructor() {
    this.sent = [];
    this.closed = false;
    this.closeCode = null;
    this.closeReason = null;
    this._attachment = null;
    this.accepted = false;
  }
  accept() {
    this.accepted = true;
  }
  send(data) {
    if (this.closed) throw new Error('Socket closed');
    this.sent.push(JSON.parse(String(data)));
  }
  close(code = 1000, reason = '') {
    this.closed = true;
    this.closeCode = code;
    this.closeReason = reason;
  }
  serializeAttachment(val) {
    this._attachment = JSON.parse(JSON.stringify(val));
  }
  deserializeAttachment() {
    return this._attachment ? JSON.parse(JSON.stringify(this._attachment)) : null;
  }
  lastMsg() {
    return this.sent[this.sent.length - 1] || null;
  }
}

class MockDOStorage {
  constructor() {
    this.map = new Map();
    this.alarmAt = null;
  }
  async get(key) {
    const raw = this.map.get(key);
    return raw === undefined ? undefined : JSON.parse(raw);
  }
  async put(key, value) {
    this.map.set(key, JSON.stringify(value));
  }
  async delete(key) {
    this.map.delete(key);
  }
  async deleteAll() {
    this.map.clear();
    this.alarmAt = null;
  }
  async setAlarm(ts) {
    this.alarmAt = ts instanceof Date ? ts.getTime() : ts;
  }
  async deleteAlarm() {
    this.alarmAt = null;
  }
}

class MockDOContext {
  constructor(storage = new MockDOStorage()) {
    this.storage = storage;
    this._sockets = new Set();
  }
  acceptWebSocket(ws) {
    ws.accept();
    this._sockets.add(ws);
  }
  getWebSockets() {
    return [...this._sockets].filter((ws) => !ws.closed);
  }
  removeSocket(ws) {
    this._sockets.delete(ws);
  }
}

function createWorkerHarness() {
  const namespaces = new Map();

  // Provide minimal WebSocketPair global for InisRoom.fetch upgrade handling
  globalThis.WebSocketPair = class {
    constructor() {
      const server = new MockSocket();
      const client = server;
      this[0] = client;
      this[1] = server;
    }
  };

  // Node's Response rejects status 101, so mock upgrade helper on stub.fetch directly when needed
  const getOrCreateEntry = (name) => {
    if (!namespaces.has(name)) {
      const storage = new MockDOStorage();
      const ctx = new MockDOContext(storage);
      const instance = new InisRoom(ctx, env);
      namespaces.set(name, { storage, ctx, instance });
    }
    return namespaces.get(name);
  };

  const env = {
    ROOMS: {
      idFromName(name) {
        return name;
      },
      get(id) {
        return {
          async fetch(request) {
            const entry = getOrCreateEntry(id);
            return entry.instance.fetch(request);
          },
        };
      },
    },
  };

  async function connectSocket(code) {
    const entry = getOrCreateEntry(code);
    const ws = new MockSocket();
    const room = await entry.instance.loadRoom();
    if (!room) {
      ws.accept();
      ws.send(JSON.stringify({ type: 'error', message: `Room ${code} not found.` }));
      ws.close(CLOSE_NOT_FOUND, 'Room not found');
      return { ws, entry };
    }
    entry.ctx.acceptWebSocket(ws);
    ws.serializeAttachment({ seat: null });
    return { ws, entry };
  }

  function evictDO(code) {
    const entry = namespaces.get(code);
    if (!entry) return;
    // Simulate Cloudflare evicting the DO from memory while preserving SQLite storage & hibernated sockets
    entry.instance = new InisRoom(entry.ctx, env);
  }

  return { env, getOrCreateEntry, connectSocket, evictDO };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

test('Protocol helpers: room codes, normalization, seat IDs, and seed hashing', () => {
  const code = randomRoomCode(4);
  assert.equal(code.length, 4);
  for (const ch of code) {
    assert.ok(CODE_ALPHABET.includes(ch), `Unexpected char ${ch} in room code`);
  }
  assert.equal(normalizeRoomCode('  ab-cd  '), 'ABCD');
  assert.equal(normalizeRoomCode('x'), null);
  assert.equal(normalizeRoomCode(''), null);
  assert.equal(playerIdForSeat(0), 'p0');
  assert.equal(playerIdForSeat(3), 'p3');
  assert.equal(playerIdForSeat(null), null);
  assert.equal(hashSeedString(''), null);
  assert.equal(hashSeedString('42'), 42);
  assert.equal(hashSeedString('finnish'), hashSeedString('finnish'));
});

test('Worker HTTP API creates rooms, enforces 404 on missing rooms, and returns room info', async () => {
  const { env } = createWorkerHarness();

  // Health endpoint
  const healthRes = await workerDefault.fetch(new Request('https://inis-mp.test/api/health'), env);
  assert.equal(healthRes.status, 200);
  const health = await healthRes.json();
  assert.equal(health.ok, true);
  assert.equal(health.service, 'inis-mp');

  // Missing room -> 404
  const missRes = await workerDefault.fetch(new Request('https://inis-mp.test/api/rooms/ZZZZ'), env);
  assert.equal(missRes.status, 404);
  const missData = await missRes.json();
  assert.equal(missData.exists, false);

  // Create room -> 201
  const createRes = await workerDefault.fetch(
    new Request('https://inis-mp.test/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerCount: 2, seed: 12345 }),
    }),
    env
  );
  assert.equal(createRes.status, 201);
  const created = await createRes.json();
  assert.equal(created.code.length, 4);
  assert.equal(created.room.seats.length, 2);
  assert.equal(created.room.started, false);

  // GET existing room -> 200
  const getRes = await workerDefault.fetch(
    new Request(`https://inis-mp.test/api/rooms/${created.code}`),
    env
  );
  assert.equal(getRes.status, 200);
  const info = await getRes.json();
  assert.equal(info.exists, true);
  assert.equal(info.room.code, created.code);
});

test('Lobby permissions, seat claiming, spectator overflow, and zero hidden-info leakage over DO WebSockets', async () => {
  const { env, connectSocket } = createWorkerHarness();

  const createRes = await workerDefault.fetch(
    new Request('https://inis-mp.test/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerCount: 2, seed: 777 }),
    }),
    env
  );
  const { code } = await createRes.json();

  // Host (Player 0) connects and joins
  const { ws: ws0, entry } = await connectSocket(code);
  await entry.instance.webSocketMessage(ws0, JSON.stringify({ type: 'join', name: 'Ilta' }));
  const w0 = ws0.sent.find((m) => m.type === 'welcome');
  assert.equal(w0.seat, 0);
  assert.equal(w0.playerId, 'p0');
  assert.ok(w0.token);
  assert.equal(w0.room.isHost, true);
  assert.equal(w0.room.canStart, false);

  // Cannot start before Player 1 joins
  await entry.instance.webSocketMessage(ws0, JSON.stringify({ type: 'start' }));
  assert.equal(ws0.lastMsg().type, 'error');

  // Guest (Player 1) connects and joins
  const { ws: ws1 } = await connectSocket(code);
  await entry.instance.webSocketMessage(ws1, JSON.stringify({ type: 'join', name: 'Vilho' }));
  const w1 = ws1.sent.find((m) => m.type === 'welcome');
  assert.equal(w1.seat, 1);
  assert.equal(w1.playerId, 'p1');
  assert.ok(w1.token);
  assert.equal(w1.room.isHost, false);
  assert.equal(w1.room.canStart, true);

  // Non-host cannot change config or start game
  await entry.instance.webSocketMessage(ws1, JSON.stringify({ type: 'config', playerCount: 4 }));
  assert.equal(ws1.lastMsg().type, 'error');
  await entry.instance.webSocketMessage(ws1, JSON.stringify({ type: 'start' }));
  assert.equal(ws1.lastMsg().type, 'error');

  // Spectator connects (3rd visitor to 2-player room)
  const { ws: wsSpec } = await connectSocket(code);
  await entry.instance.webSocketMessage(wsSpec, JSON.stringify({ type: 'join', name: 'Watcher' }));
  const wSpec = wsSpec.sent.find((m) => m.type === 'welcome');
  assert.equal(wSpec.seat, null);
  assert.equal(wSpec.playerId, null);
  assert.equal(wSpec.token, null);

  // Verify room views NEVER leak seat tokens
  const serializedRoom = JSON.stringify(wSpec.room);
  assert.ok(!serializedRoom.includes(w0.token), 'Seat 0 token leaked in room view!');
  assert.ok(!serializedRoom.includes(w1.token), 'Seat 1 token leaked in room view!');

  // Host starts game
  await entry.instance.webSocketMessage(ws0, JSON.stringify({ type: 'start' }));
  assert.equal(ws0.lastMsg().type, 'state');
  assert.equal(ws1.lastMsg().type, 'state');
  assert.equal(wsSpec.lastMsg().type, 'state');

  // Play setup until Draft phase so both players have private packs!
  const socketsByPid = { p0: ws0, p1: ws1 };
  let guard = 0;
  while (ws0.lastMsg().view.phase !== 'ASSEMBLY_DRAFT' && guard < 30) {
    const pendingPid = ws0.lastMsg().view.pending.playerId;
    const actorWs = socketsByPid[pendingPid];
    const actorView = actorWs.lastMsg().view;
    const action = chooseBotAction(actorView);
    await entry.instance.webSocketMessage(actorWs, JSON.stringify({ type: 'action', action }));
    guard += 1;
  }
  assert.equal(ws0.lastMsg().view.phase, 'ASSEMBLY_DRAFT');

  // Strict hidden-info audit during Draft:
  const v0 = ws0.lastMsg().view;
  const v1 = ws1.lastMsg().view;
  const vSpec = wsSpec.lastMsg().view;
  assert.ok(v0.draft.myPack.length > 0, 'p0 should see own draft pack');
  assert.ok(v1.draft.myPack.length > 0, 'p1 should see own draft pack');
  assert.deepEqual(vSpec.draft.myPack, [], 'Spectator must NEVER see draft packs');

  // p0's JSON payload must NOT contain any card from p1's private draft pack!
  const rawV0 = JSON.stringify(v0);
  const rawV1 = JSON.stringify(v1);
  const rawSpec = JSON.stringify(vSpec);
  for (const cid of v1.draft.myPack) {
    assert.ok(!rawV0.includes(cid), `p0 view leaked p1 draft card ${cid}`);
    assert.ok(!rawSpec.includes(cid), `Spectator view leaked p1 draft card ${cid}`);
  }
  for (const cid of v0.draft.myPack) {
    assert.ok(!rawV1.includes(cid), `p1 view leaked p0 draft card ${cid}`);
    assert.ok(!rawSpec.includes(cid), `Spectator view leaked p0 draft card ${cid}`);
  }
  assert.ok(!('epicDeck' in v0), 'epicDeck order must never appear in view');
  assert.ok(!('rngState' in v0), 'rngState must never appear in view');
  assert.ok(!('setAsideActionCard' in v0), 'setAsideActionCard must never appear in view');
  assert.ok(!('unexploredTerritories' in v0), 'unexploredTerritories order must never appear in view');
  assert.ok(!('epicDeck' in vSpec), 'epicDeck order must never appear in spectator view');

  // Out-of-turn action is rejected cleanly
  const activePid = v0.pending.playerId;
  const wrongWs = activePid === 'p0' ? ws1 : ws0;
  await entry.instance.webSocketMessage(
    wrongWs,
    JSON.stringify({ type: 'action', action: { type: 'PASS', payload: {} } })
  );
  assert.equal(wrongWs.lastMsg().type, 'error');
  assert.match(wrongWs.lastMsg().message, /Out-of-turn/i);

  // Spectator cannot act
  await entry.instance.webSocketMessage(
    wsSpec,
    JSON.stringify({ type: 'action', action: { type: 'PASS', payload: {} } })
  );
  assert.equal(wsSpec.lastMsg().type, 'error');
  assert.match(wsSpec.lastMsg().message, /Spectators/i);
});

test('Reconnection with saved token and Durable Object hibernation/eviction preserve active game state', async () => {
  const { env, connectSocket, evictDO } = createWorkerHarness();

  const createRes = await workerDefault.fetch(
    new Request('https://inis-mp.test/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerCount: 2, seed: 2026 }),
    }),
    env
  );
  const { code } = await createRes.json();

  const { ws: ws0, entry } = await connectSocket(code);
  await entry.instance.webSocketMessage(ws0, JSON.stringify({ type: 'join', name: 'Host' }));
  const hostToken = ws0.sent.find((m) => m.type === 'welcome').token;

  const { ws: ws1 } = await connectSocket(code);
  await entry.instance.webSocketMessage(ws1, JSON.stringify({ type: 'join', name: 'Guest' }));
  const guestToken = ws1.sent.find((m) => m.type === 'welcome').token;

  await entry.instance.webSocketMessage(ws0, JSON.stringify({ type: 'start' }));

  // Advance into Season phase so both players hold private hands
  const byPid = { p0: ws0, p1: ws1 };
  let guard = 0;
  while (ws0.lastMsg().view.phase !== 'SEASON' && guard < 40) {
    const pid = ws0.lastMsg().view.pending.playerId;
    const act = chooseBotAction(byPid[pid].lastMsg().view);
    await entry.instance.webSocketMessage(byPid[pid], JSON.stringify({ type: 'action', action: act }));
    guard += 1;
  }
  assert.equal(ws0.lastMsg().view.phase, 'SEASON');
  const p1HandBefore = [...ws1.lastMsg().view.players.find((p) => p.id === 'p1').hand];
  assert.ok(p1HandBefore.length >= 4);

  // Guest disconnects
  ws1.close();
  await entry.instance.webSocketClose(ws1);
  assert.equal(ws0.lastMsg().room.seats[1].connected, false);

  // Simulate Cloudflare hibernating & evicting the Durable Object from RAM
  evictDO(code);

  // Guest reconnects on a brand new socket with their saved seat token
  const { ws: ws1Reconn } = await connectSocket(code);
  await entry.instance.webSocketMessage(
    ws1Reconn,
    JSON.stringify({ type: 'join', name: 'Guest', token: guestToken })
  );
  const wReconn = ws1Reconn.sent.find((m) => m.type === 'welcome');
  assert.equal(wReconn.seat, 1);
  assert.equal(wReconn.token, guestToken);
  assert.equal(wReconn.room.seats[1].connected, true);
  assert.deepEqual(
    wReconn.view.players.find((p) => p.id === 'p1').hand,
    p1HandBefore,
    'Reconnected player should recover their exact private hand after DO eviction'
  );
  // Host token still distinct and valid
  assert.notEqual(hostToken, guestToken);
});

test('Mixed Human + AI Bot online room executes bot turns via Durable Object Alarm', async () => {
  const { env, connectSocket } = createWorkerHarness();

  const createRes = await workerDefault.fetch(
    new Request('https://inis-mp.test/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerCount: 3, seed: 555 }),
    }),
    env
  );
  const { code } = await createRes.json();

  const { ws: ws0, entry } = await connectSocket(code);
  await entry.instance.webSocketMessage(ws0, JSON.stringify({ type: 'join', name: 'Jimmy' }));

  // Host configures seats: Host (human), Bot 1, Bot 2
  await entry.instance.webSocketMessage(
    ws0,
    JSON.stringify({
      type: 'config',
      seats: [{ kind: 'human' }, { kind: 'bot' }, { kind: 'bot' }],
      botSpeed: 'instant',
    })
  );
  assert.equal(ws0.lastMsg().room.canStart, true);
  assert.equal(ws0.lastMsg().room.hasBots, true);

  await entry.instance.webSocketMessage(ws0, JSON.stringify({ type: 'start' }));

  // Drive a full mix of human actions and DO alarm() bot turns into Season phase
  let botAlarmsRun = 0;
  let guard = 0;
  while (ws0.lastMsg().view.phase !== 'SEASON' && guard < 80) {
    const view = ws0.lastMsg().view;
    if (view.pending.playerId === 'p0') {
      const action = chooseBotAction(view);
      await entry.instance.webSocketMessage(ws0, JSON.stringify({ type: 'action', action }));
    } else {
      assert.ok(entry.storage.alarmAt !== null, 'DO alarm must be scheduled for bot turn');
      await entry.instance.alarm();
      botAlarmsRun += 1;
    }
    guard += 1;
  }

  assert.equal(ws0.lastMsg().view.phase, 'SEASON');
  assert.ok(botAlarmsRun >= 4, `Expected multiple server-side bot alarm steps, ran ${botAlarmsRun}`);
});

test('Full 2-player online game completion, Rematch, and Return to Lobby', () => {
  const room = createRoom('TEST', { playerCount: 2, seed: 99 });
  const j0 = joinSeat(room, { name: 'Alpha' });
  const j1 = joinSeat(room, { name: 'Beta' });
  assert.equal(j0.seat, 0);
  assert.equal(j1.seat, 1);
  assert.equal(canStartRoom(room), true);
  assert.equal(startRoomGame(room, 0), null);

  // Drive complete 2-player game to GAME_OVER through room API
  let steps = 0;
  while (room.state.phase !== 'GAME_OVER' && steps < 4000) {
    const pendingPid = room.state.pending.playerId;
    const seat = Number(pendingPid.slice(1));
    const payload = toPlayerPayload(room, seat);
    const action = chooseBotAction(payload.view);
    const res = applyRoomAction(room, seat, action);
    assert.equal(res.ok, true, res.error);
    steps += 1;
  }
  assert.equal(room.state.phase, 'GAME_OVER', `Game should finish within 4000 actions (ran ${steps})`);
  assert.ok(room.state.winnerId);

  const firstGameId = room.state.gameId;
  // Rematch waits until every connected player is ready, then starts a brand-new game
  assert.equal(rematchRoomGame(room, 1), null);
  assert.equal(room.state.phase, 'GAME_OVER', 'One vote of two does not start the rematch');
  assert.deepEqual(toPlayerPayload(room, 0).room.rematchVotes, [1]);
  assert.equal(rematchRoomGame(room, 0), null);
  assert.equal(room.state.phase, 'SETUP_CAPITAL');
  assert.notEqual(room.state.gameId, firstGameId);

  // Cannot return to lobby mid-game
  assert.ok(returnRoomToLobby(room, 0));

  // Finish or mark game over and return to lobby as host
  room.state.phase = 'GAME_OVER';
  assert.ok(returnRoomToLobby(room, 1)); // non-host refused
  assert.equal(returnRoomToLobby(room, 0), null); // host succeeds
  assert.equal(room.state, null);
  assert.equal(canStartRoom(room), true); // both seats still claimed!
  assert.equal(updateConfig(room, 0, { playerCount: 3 }), null);
  assert.equal(room.seats.length, 3);
  assert.equal(canStartRoom(room), false); // seat 3 open
  assert.equal(needsBotMove(room), false);
  assert.equal(stepRoomBot(room).ok, false);
});

// ---------------------------------------------------------------------------
// Audit regressions (Dec 2026)
// ---------------------------------------------------------------------------

test('Seed is never sent to clients and client seeds are ignored by the server', async () => {
  const { env, connectSocket } = createWorkerHarness();
  const createRes = await workerDefault.fetch(
    new Request('https://inis-mp.test/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerCount: 2, seed: 4242 }),
    }),
    env
  );
  const created = await createRes.json();
  assert.equal('seed' in created.room, false);
  const { ws, entry } = await connectSocket(created.code);
  await entry.instance.webSocketMessage(ws, JSON.stringify({ type: 'join', name: 'Host' }));
  const room = await entry.instance.loadRoom();
  assert.equal(room.seed, null, 'Client-supplied seed must be ignored');
  for (const m of ws.sent) {
    if (m.room) assert.equal('seed' in m.room, false);
  }
});

test('One seat per connection, host can free lobby seats', async () => {
  const { env, connectSocket } = createWorkerHarness();
  const createRes = await workerDefault.fetch(
    new Request('https://inis-mp.test/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerCount: 4 }),
    }),
    env
  );
  const { code } = await createRes.json();
  const { ws: host, entry } = await connectSocket(code);
  await entry.instance.webSocketMessage(host, JSON.stringify({ type: 'join', name: 'Host' }));
  const { ws: griefer } = await connectSocket(code);
  await entry.instance.webSocketMessage(griefer, JSON.stringify({ type: 'join', name: 'G' }));
  await entry.instance.webSocketMessage(griefer, JSON.stringify({ type: 'join', name: 'G' }));
  await entry.instance.webSocketMessage(griefer, JSON.stringify({ type: 'join', name: 'G' }));
  let room = await entry.instance.loadRoom();
  assert.equal(room.seats.filter((s) => s.token).length, 2, 'A second join on the same socket must not claim more seats');
  assert.equal(griefer.lastMsg().type, 'error');

  // Non-host cannot kick; host can
  await entry.instance.webSocketMessage(griefer, JSON.stringify({ type: 'kick', seat: 1 }));
  assert.equal(griefer.lastMsg().type, 'error');
  await entry.instance.webSocketMessage(host, JSON.stringify({ type: 'kick', seat: 1 }));
  room = await entry.instance.loadRoom();
  assert.equal(room.seats[1].token, null);
  assert.equal(entry.instance.getAttachment(griefer).seat, null, 'Kicked socket loses its seat');
});

test('Host can let the AI play a disconnected seat, and the player can take it back', async () => {
  const { env, connectSocket } = createWorkerHarness();
  const createRes = await workerDefault.fetch(
    new Request('https://inis-mp.test/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ playerCount: 2 }),
    }),
    env
  );
  const { code } = await createRes.json();
  const { ws: ws0, entry } = await connectSocket(code);
  await entry.instance.webSocketMessage(ws0, JSON.stringify({ type: 'join', name: 'Host' }));
  const { ws: ws1 } = await connectSocket(code);
  await entry.instance.webSocketMessage(ws1, JSON.stringify({ type: 'join', name: 'Guest' }));
  const guestToken = ws1.sent.find((m) => m.type === 'welcome').token;
  await entry.instance.webSocketMessage(ws0, JSON.stringify({ type: 'start' }));

  // Cannot botify a connected player
  await entry.instance.webSocketMessage(ws0, JSON.stringify({ type: 'botify', seat: 1 }));
  assert.equal(ws0.lastMsg().type, 'error');

  ws1.close();
  await entry.instance.webSocketClose(ws1);
  await entry.instance.webSocketMessage(ws0, JSON.stringify({ type: 'botify', seat: 1 }));
  let room = await entry.instance.loadRoom();
  assert.equal(room.seats[1].kind, 'bot');
  assert.equal(room.state.players[1].isBot, true);
  assert.equal(ws0.lastMsg().room.seats[1].coveredByBot, true);

  // Drive the game: host acts on their turns, alarm runs the AI seat
  for (let i = 0; i < 60 && room.state.phase !== 'SEASON'; i++) {
    room = await entry.instance.loadRoom();
    if (room.state.pending.playerId === 'p0') {
      const act = chooseBotAction(ws0.lastMsg().view);
      await entry.instance.webSocketMessage(ws0, JSON.stringify({ type: 'action', action: act }));
    } else {
      await entry.instance.alarm();
    }
    room = await entry.instance.loadRoom();
  }
  assert.equal(room.state.phase, 'SEASON', 'The game keeps moving with the AI covering the seat');

  // Guest returns with their token and gets the seat back as a human
  const { ws: back } = await connectSocket(code);
  await entry.instance.webSocketMessage(back, JSON.stringify({ type: 'join', name: 'Guest', token: guestToken }));
  const w = back.sent.find((m) => m.type === 'welcome');
  assert.equal(w.seat, 1);
  room = await entry.instance.loadRoom();
  assert.equal(room.seats[1].kind, 'human');
  assert.equal(room.state.players[1].isBot, false);
});

// ---------------------------------------------------------------------------
// Online polish (Dec 2026): rematch votes, spectators, leaving, acting host, reactions
// ---------------------------------------------------------------------------

async function makeRoom(env, playerCount, seats) {
  const res = await workerDefault.fetch(
    new Request('https://inis-mp.test/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(seats ? { seats } : { playerCount }),
    }),
    env
  );
  return (await res.json()).code;
}

async function joinAs(h, code, msg) {
  const { ws, entry } = await h.connectSocket(code);
  await entry.instance.webSocketMessage(ws, JSON.stringify({ type: 'join', ...msg }));
  return { ws, entry, welcome: ws.sent.find((m) => m.type === 'welcome') };
}

async function dropSocket(entry, ws) {
  ws.close();
  await entry.instance.webSocketClose(ws);
}

function finishGame(room) {
  room.state.phase = 'GAME_OVER';
  room.state.winnerId = 'p0';
}

test('Rematch waits for every connected player, and a player who drops out does not block it', async () => {
  const h = createWorkerHarness();
  const code = await makeRoom(h.env, 3);
  const a = await joinAs(h, code, { name: 'A' });
  const b = await joinAs(h, code, { name: 'B' });
  const c = await joinAs(h, code, { name: 'C' });
  const { entry } = a;
  await entry.instance.webSocketMessage(a.ws, JSON.stringify({ type: 'start' }));
  let room = await entry.instance.loadRoom();
  finishGame(room);
  await entry.instance.saveRoom(room);
  const firstGame = room.state.gameId;

  await entry.instance.webSocketMessage(b.ws, JSON.stringify({ type: 'rematch' }));
  assert.deepEqual(a.ws.lastMsg().room.rematchVotes, [1]);
  assert.deepEqual(a.ws.lastMsg().room.rematchVoters, [0, 1, 2]);
  // Changing your mind withdraws the vote
  await entry.instance.webSocketMessage(b.ws, JSON.stringify({ type: 'rematch', ready: false }));
  assert.deepEqual(a.ws.lastMsg().room.rematchVotes, []);
  await entry.instance.webSocketMessage(b.ws, JSON.stringify({ type: 'rematch' }));
  await entry.instance.webSocketMessage(a.ws, JSON.stringify({ type: 'rematch' }));
  room = await entry.instance.loadRoom();
  assert.equal(room.state.phase, 'GAME_OVER', 'Still waiting for C');

  // Non-host cannot force; C leaving lets the rematch start
  await entry.instance.webSocketMessage(b.ws, JSON.stringify({ type: 'rematch', force: true }));
  assert.equal(b.ws.lastMsg().type, 'error');
  await dropSocket(entry, c.ws);
  room = await entry.instance.loadRoom();
  assert.notEqual(room.state.gameId, firstGame);
  assert.equal(room.state.phase, 'SETUP_CAPITAL');
  assert.deepEqual(a.ws.lastMsg().room.rematchVotes, []);

  // Host can force a rematch without waiting
  finishGame(room);
  await entry.instance.saveRoom(room);
  await entry.instance.webSocketMessage(a.ws, JSON.stringify({ type: 'rematch', force: true }));
  room = await entry.instance.loadRoom();
  assert.equal(room.state.phase, 'SETUP_CAPITAL');
});

test('Spectators can watch on purpose, are listed by name, and can take an open seat', async () => {
  const h = createWorkerHarness();
  const code = await makeRoom(h.env, 2);
  const host = await joinAs(h, code, { name: 'Host' });
  const watcher = await joinAs(h, code, { name: 'Wanda', spectate: true });
  assert.equal(watcher.welcome.seat, null, 'Spectate skips the open seat');
  assert.deepEqual(host.ws.lastMsg().room.spectators, ['Wanda']);
  let room = await host.entry.instance.loadRoom();
  assert.equal(room.seats[1].token, null);

  // Taking the open seat from the lobby
  await host.entry.instance.webSocketMessage(watcher.ws, JSON.stringify({ type: 'join', name: 'Wanda', seat: 1 }));
  const sat = watcher.ws.sent.filter((m) => m.type === 'welcome').pop();
  assert.equal(sat.seat, 1);
  assert.ok(sat.token);
  assert.deepEqual(host.ws.lastMsg().room.spectators, []);

  // A spectator leaving refreshes the list for everyone
  const other = await joinAs(h, code, { name: 'Otto' });
  assert.equal(other.welcome.seat, null, 'Full lobby: overflow watches');
  assert.deepEqual(host.ws.lastMsg().room.spectators, ['Otto']);
  await dropSocket(host.entry, other.ws);
  assert.deepEqual(host.ws.lastMsg().room.spectators, []);
});

test('A removed player is told why and their old token reports the seat as lost', async () => {
  const h = createWorkerHarness();
  const code = await makeRoom(h.env, 3);
  const host = await joinAs(h, code, { name: 'Host' });
  const guest = await joinAs(h, code, { name: 'Guest' });
  await host.entry.instance.webSocketMessage(host.ws, JSON.stringify({ type: 'kick', seat: 1 }));
  const notice = guest.ws.sent.find((m) => m.type === 'notice');
  assert.equal(notice?.code, 'seat-removed');
  assert.match(notice.message, /removed you/);

  const back = await joinAs(h, code, { name: 'Guest', token: guest.welcome.token, spectate: true });
  assert.equal(back.welcome.seat, null);
  assert.equal(back.welcome.seatLost, true);
});

test('Leaving mid-game hands the seat to the AI at once, and the player can come back', async () => {
  const h = createWorkerHarness();
  const code = await makeRoom(h.env, 2);
  const host = await joinAs(h, code, { name: 'Host' });
  const guest = await joinAs(h, code, { name: 'Guest' });
  const { entry } = host;
  await entry.instance.webSocketMessage(host.ws, JSON.stringify({ type: 'start' }));
  await entry.instance.webSocketMessage(guest.ws, JSON.stringify({ type: 'leave' }));
  let room = await entry.instance.loadRoom();
  assert.equal(room.seats[1].kind, 'bot');
  assert.equal(room.seats[1].coveredForHuman, true);
  assert.equal(room.state.players[1].isBot, true);
  assert.equal(host.ws.lastMsg().room.seats[1].coveredByBot, true);

  const back = await joinAs(h, code, { name: 'Guest', token: guest.welcome.token });
  assert.equal(back.welcome.seat, 1);
  room = await entry.instance.loadRoom();
  assert.equal(room.seats[1].kind, 'human');
});

test('If the host drops out, the next connected player can act as host', async () => {
  const h = createWorkerHarness();
  const code = await makeRoom(h.env, 3);
  const host = await joinAs(h, code, { name: 'Host' });
  const b = await joinAs(h, code, { name: 'B' });
  const c = await joinAs(h, code, { name: 'C' });
  const { entry } = host;
  await entry.instance.webSocketMessage(host.ws, JSON.stringify({ type: 'start' }));
  assert.equal(b.ws.lastMsg().room.isHost, false);

  await dropSocket(entry, host.ws);
  assert.equal(b.ws.lastMsg().room.hostSeat, 1);
  assert.equal(b.ws.lastMsg().room.isHost, true);
  assert.equal(c.ws.lastMsg().room.isHost, false);
  // B can hand the absent host's seat to the AI; C cannot
  await entry.instance.webSocketMessage(c.ws, JSON.stringify({ type: 'botify', seat: 0 }));
  assert.equal(c.ws.lastMsg().type, 'error');
  await entry.instance.webSocketMessage(b.ws, JSON.stringify({ type: 'botify', seat: 0 }));
  let room = await entry.instance.loadRoom();
  assert.equal(room.seats[0].kind, 'bot');

  // The real host comes back and gets their seat and host role back
  const back = await joinAs(h, code, { name: 'Host', token: host.welcome.token });
  assert.equal(back.welcome.seat, 0);
  assert.equal(back.ws.lastMsg().room.isHost, true);
  assert.equal(b.ws.lastMsg().room.isHost, false);
});

test('Players can send quick reactions; spectators and spam are refused', async () => {
  const h = createWorkerHarness();
  const code = await makeRoom(h.env, 2);
  const host = await joinAs(h, code, { name: 'Host' });
  const guest = await joinAs(h, code, { name: 'Guest' });
  const watcher = await joinAs(h, code, { name: 'W' });
  const { entry } = host;
  await entry.instance.webSocketMessage(guest.ws, JSON.stringify({ type: 'emote', emote: '👍' }));
  for (const s of [host.ws, guest.ws, watcher.ws]) {
    assert.deepEqual(s.lastMsg(), { type: 'emote', seat: 1, emote: '👍' });
  }
  const before = host.ws.sent.length;
  await entry.instance.webSocketMessage(guest.ws, JSON.stringify({ type: 'emote', emote: '👏' }));
  assert.equal(host.ws.sent.length, before, 'Second reaction inside the cooldown is dropped');
  await entry.instance.webSocketMessage(host.ws, JSON.stringify({ type: 'emote', emote: '<script>' }));
  assert.equal(host.ws.lastMsg().type, 'error');
  await entry.instance.webSocketMessage(watcher.ws, JSON.stringify({ type: 'emote', emote: '👍' }));
  assert.equal(watcher.ws.lastMsg().type, 'error');
});

test('Bots pause while nobody is connected and resume when someone returns', async () => {
  const h = createWorkerHarness();
  const code = await makeRoom(h.env, null, [{ kind: 'human' }, { kind: 'bot' }]);
  const host = await joinAs(h, code, { name: 'Host' });
  const { entry } = host;
  await entry.instance.webSocketMessage(host.ws, JSON.stringify({ type: 'start' }));
  let room = await entry.instance.loadRoom();
  // Drive until the bot must act
  for (let i = 0; i < 20 && !needsBotMove(room); i++) {
    const act = chooseBotAction(host.ws.lastMsg().view);
    await entry.instance.webSocketMessage(host.ws, JSON.stringify({ type: 'action', action: act }));
    room = await entry.instance.loadRoom();
  }
  assert.equal(needsBotMove(room), true);
  await dropSocket(entry, host.ws);
  const seqBefore = (await entry.instance.loadRoom()).seq;
  await entry.instance.alarm();
  assert.equal((await entry.instance.loadRoom()).seq, seqBefore, 'No bot moves with an empty room');
  assert.ok(entry.storage.alarmAt > Date.now() + 60 * 60 * 1000, 'Idle cleanup alarm is set instead');

  const back = await joinAs(h, code, { name: 'Host', token: host.welcome.token });
  assert.equal(back.welcome.seat, 0);
  assert.ok(entry.storage.alarmAt <= Date.now() + 1000, 'Bot alarm rescheduled on return');
  await entry.instance.alarm();
  assert.ok((await entry.instance.loadRoom()).seq > seqBefore);
});

test('A rematch or new game lets the AI cover players who have left', async () => {
  const h = createWorkerHarness();
  const code = await makeRoom(h.env, 3);
  const a = await joinAs(h, code, { name: 'A' });
  const b = await joinAs(h, code, { name: 'B' });
  const c = await joinAs(h, code, { name: 'C' });
  const { entry } = a;
  const say = (ws, msg) => entry.instance.webSocketMessage(ws, JSON.stringify(msg));
  await say(a.ws, { type: 'start' });
  let room = await entry.instance.loadRoom();
  finishGame(room);
  await entry.instance.saveRoom(room);

  await say(c.ws, { type: 'leave' });
  await say(a.ws, { type: 'rematch' });
  await say(b.ws, { type: 'rematch' });
  room = await entry.instance.loadRoom();
  assert.equal(room.state.phase, 'SETUP_CAPITAL');
  assert.equal(room.seats[2].coveredForHuman, true);
  assert.equal(room.state.players[2].isBot, true);

  // The seat is still C's to take back
  const back = await joinAs(h, code, { name: 'C', token: c.welcome.token });
  assert.equal(back.welcome.seat, 2);
  room = await entry.instance.loadRoom();
  assert.equal(room.state.players[2].isBot, false);

  // Same when the host goes through the lobby
  finishGame(room);
  await entry.instance.saveRoom(room);
  await say(back.ws, { type: 'leave' });
  await say(a.ws, { type: 'lobby' });
  await say(a.ws, { type: 'start' });
  room = await entry.instance.loadRoom();
  assert.equal(room.state.players[2].isBot, true);
});

test('A player removed while offline comes back as a watcher, not in an open seat', async () => {
  const h = createWorkerHarness();
  const code = await makeRoom(h.env, 3);
  const host = await joinAs(h, code, { name: 'Host' });
  const guest = await joinAs(h, code, { name: 'Guest' });
  await dropSocket(host.entry, guest.ws);
  await host.entry.instance.webSocketMessage(host.ws, JSON.stringify({ type: 'kick', seat: 1 }));
  const back = await joinAs(h, code, { name: 'Guest', token: guest.welcome.token });
  assert.equal(back.welcome.seat, null);
  assert.equal(back.welcome.seatLost, true);
});

test('Leaving a game in one tab stops every tab that holds the seat', async () => {
  const h = createWorkerHarness();
  const code = await makeRoom(h.env, 2);
  const host = await joinAs(h, code, { name: 'Host' });
  const tab1 = await joinAs(h, code, { name: 'Guest' });
  const tab2 = await joinAs(h, code, { name: 'Guest', token: tab1.welcome.token });
  const { entry } = host;
  await entry.instance.webSocketMessage(host.ws, JSON.stringify({ type: 'start' }));
  await entry.instance.webSocketMessage(tab1.ws, JSON.stringify({ type: 'leave' }));
  assert.equal(entry.instance.getAttachment(tab2.ws).seat, null);
  const room = await entry.instance.loadRoom();
  assert.match(applyRoomAction(room, 1, { type: 'PASS', payload: {} }).error, /AI is playing/);
});

test('A malformed seat list is refused instead of throwing', () => {
  const room = createRoom('ABCD', { playerCount: 3 });
  joinSeat(room, { name: 'Host' });
  assert.equal(updateConfig(room, 0, { seats: [{ kind: 'human' }, null] }), 'Invalid seat list.');
  assert.equal(room.seats.length, 3);
});

test('A stored game from an older protocol goes back to the lobby instead of breaking', () => {
  const room = createRoom('OLDG', { playerCount: 2 });
  joinSeat(room, { name: 'Host' });
  updateConfig(room, 0, { seats: [{ kind: 'human' }, { kind: 'bot' }] });
  assert.equal(startRoomGame(room, 0), null);
  assert.equal(dropOutdatedGame(room), false, 'Current games are kept');
  assert.ok(room.state);

  delete room.protocolVersion; // rooms saved before versions were recorded
  room.seats[1].coveredForHuman = true;
  assert.equal(dropOutdatedGame(room), true);
  assert.equal(room.state, null);
  assert.equal(room.seats[1].kind, 'human', 'A seat the AI was covering opens up again');
  assert.equal(startRoomGame(room, 0), 'Waiting for all human seats to be filled.');
});
