/**
 * Online Multiplayer Session Adapter (`src/controller/onlineSession.js`).
 *
 * Implements the same gameplay session contract as `LocalSession` (`sendAction`, `getView`,
 * `humanPlayerId`, `getBotSpeed`, `setBotSpeed`, `destroy`) backed by a Cloudflare Durable Object
 * WebSocket connection (`RoomConnection`).
 */

import {
  RoomConnection,
  checkOnlineRoom,
  createOnlineRoom,
  resolveServerUrl,
  saveLastOnlineRoom,
  savePlayerName,
} from '../mp/client.js';
import { normalizeRoomCode } from '../mp/protocol.js';

export class OnlineSession {
  constructor({
    onStateUpdate = () => {},
    onRoomUpdate = () => {},
    onError = () => {},
    onNotFound = () => {},
  } = {}) {
    this._onStateUpdate = onStateUpdate;
    this._onRoomUpdate = onRoomUpdate;
    this._onError = onError;
    this._onNotFound = onNotFound;
    this._conn = null;
    this._room = null;
    this._view = null;
    this._status = 'closed';
    this._serverUrl = resolveServerUrl();
    this._code = null;
    this._humanPlayerId = null;
    this._destroyed = false;
  }

  get humanPlayerId() {
    return this._humanPlayerId;
  }

  get isOnline() {
    return true;
  }

  getRoom() {
    return this._room;
  }

  getView() {
    return this._view;
  }

  getStatus() {
    return this._status;
  }

  getCode() {
    return this._code;
  }

  getServerUrl() {
    return this._serverUrl;
  }

  isHost() {
    return Boolean(this._room && this._room.isHost);
  }

  isSpectator() {
    return Boolean(this._room && this._room.mySeat === null);
  }

  getBotSpeed() {
    return this._room?.botSpeed || '1x';
  }

  setBotSpeed(speed) {
    if (!this._conn || !this.isHost()) return;
    this._conn.send({ type: 'config', botSpeed: speed });
  }

  async createRoom({
    playerCount = 3,
    humanName = 'Player 1',
    seats = null,
    seed = null,
    botSpeed = '1x',
    serverUrl = null,
  } = {}) {
    const baseUrl = serverUrl || resolveServerUrl();
    savePlayerName(humanName);
    const code = await createOnlineRoom(baseUrl, {
      playerCount,
      seats,
      seed,
      botSpeed,
    });
    this._openConnection({ serverUrl: baseUrl, code, humanName });
    return code;
  }

  async joinRoom({ code, humanName = 'Player', serverUrl = null, skipCheck = false } = {}) {
    const baseUrl = serverUrl || resolveServerUrl();
    const normalized = normalizeRoomCode(code);
    if (!normalized) {
      throw new Error('Enter a valid room code (e.g. ABCD).');
    }
    savePlayerName(humanName);
    if (!skipCheck) {
      await checkOnlineRoom(baseUrl, normalized);
    }
    this._openConnection({ serverUrl: baseUrl, code: normalized, humanName });
    return normalized;
  }

  _openConnection({ serverUrl, code, humanName }) {
    this._closeConnection();
    this._serverUrl = serverUrl;
    this._code = code;
    this._room = null;
    this._view = null;
    this._humanPlayerId = null;

    saveLastOnlineRoom({ code, name: humanName, serverUrl });

    this._conn = new RoomConnection(serverUrl, code, humanName, {
      onStatus: (status) => {
        if (this._destroyed) return;
        this._status = status;
        this._onRoomUpdate(this._room, status);
      },
      onPayload: ({ room, view, events, playerId }) => {
        if (this._destroyed) return;
        this._room = room;
        this._view = view;
        this._humanPlayerId = playerId;
        this._onRoomUpdate(room, this._status);
        this._onStateUpdate(view, events || []);
      },
      onError: (message) => {
        if (this._destroyed) return;
        this._onError(message);
      },
      onNotFound: (missingCode) => {
        if (this._destroyed) return;
        saveLastOnlineRoom(null);
        this._onNotFound(missingCode);
      },
    });
  }

  updateConfig(patch) {
    if (!this._conn) return false;
    return this._conn.send({ type: 'config', ...patch });
  }

  rename(name) {
    if (!this._conn) return false;
    savePlayerName(name);
    if (this._code) {
      saveLastOnlineRoom({ code: this._code, name, serverUrl: this._serverUrl });
    }
    return this._conn.send({ type: 'rename', name });
  }

  /** Host-only (lobby): free a claimed seat. */
  kickSeat(seat) {
    if (!this._conn) return false;
    return this._conn.send({ type: 'kick', seat });
  }

  /** Host-only (in game): let the AI play a disconnected player's seat until they return. */
  handSeatToBot(seat) {
    if (!this._conn) return false;
    return this._conn.send({ type: 'botify', seat });
  }

  startGame() {
    if (!this._conn) return false;
    return this._conn.send({ type: 'start' });
  }

  rematch() {
    if (!this._conn) return false;
    return this._conn.send({ type: 'rematch' });
  }

  returnToLobby() {
    if (!this._conn) return false;
    return this._conn.send({ type: 'lobby' });
  }

  sendAction(action) {
    if (!this._conn || this._status !== 'connected') {
      this._onError('Not connected to room — reconnecting…');
      return false;
    }
    if (!this._view) {
      this._onError('No active online game.');
      return false;
    }
    return this._conn.send({ type: 'action', action });
  }

  leaveRoom() {
    if (this._conn && this._room && !this._room.started && this._room.mySeat && this._room.mySeat > 0) {
      this._conn.send({ type: 'leave' });
    }
    saveLastOnlineRoom(null);
    this._closeConnection();
    this._room = null;
    this._view = null;
    this._code = null;
    this._humanPlayerId = null;
    this._status = 'closed';
  }

  _closeConnection() {
    if (this._conn) {
      this._conn.close();
      this._conn = null;
    }
  }

  destroy() {
    this._destroyed = true;
    this._closeConnection();
  }
}
