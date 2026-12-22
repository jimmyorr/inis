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
  saveRoomToken,
} from '../mp/client.js';
import { normalizeRoomCode } from '../mp/protocol.js';

export class OnlineSession {
  constructor({
    onStateUpdate = () => {},
    onRoomUpdate = () => {},
    onError = () => {},
    onNotFound = () => {},
    onNotice = () => {},
    onEmote = () => {},
  } = {}) {
    this._onNotice = onNotice;
    this._onEmote = onEmote;
    this._statusInfo = {};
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

  /** Reconnect details while the connection is down: `{ attempt, nextRetryAt }`. */
  getStatusInfo() {
    return this._statusInfo;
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
    beforeOpen = () => {},
  } = {}) {
    const baseUrl = serverUrl || resolveServerUrl();
    savePlayerName(humanName);
    const code = await createOnlineRoom(baseUrl, {
      playerCount,
      seats,
      seed,
      botSpeed,
    });
    this._switchRoom(code, beforeOpen);
    this._openConnection({ serverUrl: baseUrl, code, humanName });
    return code;
  }

  /**
   * `beforeOpen` (here and in `createRoom`) runs once the server has confirmed the room, just before
   * connecting. Until then the current room, if any, is left untouched, so a mistyped code is harmless.
   */
  async joinRoom({
    code,
    humanName = 'Player',
    serverUrl = null,
    skipCheck = false,
    spectate = false,
    beforeOpen = () => {},
  } = {}) {
    const baseUrl = serverUrl || resolveServerUrl();
    const normalized = normalizeRoomCode(code);
    if (!normalized) {
      throw new Error('Enter a valid room code (e.g. ABCD).');
    }
    savePlayerName(humanName);
    if (!skipCheck) {
      await checkOnlineRoom(baseUrl, normalized);
    }
    this._switchRoom(normalized, beforeOpen);
    this._openConnection({ serverUrl: baseUrl, code: normalized, humanName, spectate });
    return normalized;
  }

  /** Properly leaves the current room (the AI covers a game in progress) before entering another. */
  _switchRoom(nextCode, beforeOpen) {
    if (this._code && this._code !== nextCode) this.leaveRoom();
    beforeOpen();
  }

  _openConnection({ serverUrl, code, humanName, spectate = false }) {
    this._closeConnection();
    this._serverUrl = serverUrl;
    this._code = code;
    this._room = null;
    this._view = null;
    this._humanPlayerId = null;

    saveLastOnlineRoom({ code, name: humanName, serverUrl });

    this._conn = new RoomConnection(serverUrl, code, humanName, {
      onStatus: (status, info) => {
        if (this._destroyed) return;
        this._status = status;
        this._statusInfo = info || {};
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
      onNotice: (notice) => {
        if (this._destroyed) return;
        this._onNotice(notice);
      },
      onEmote: (emote) => {
        if (this._destroyed) return;
        this._onEmote(emote);
      },
      onNotFound: (missingCode) => {
        if (this._destroyed) return;
        saveLastOnlineRoom(null);
        this._onNotFound(missingCode);
      },
    }, { spectate });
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

  /** Ask for (or withdraw from) a rematch; it starts once every connected player is ready. */
  rematch(ready = true) {
    if (!this._conn) return false;
    return this._conn.send({ type: 'rematch', ready });
  }

  /** Host only: start the rematch now without waiting for everyone. */
  forceRematch() {
    if (!this._conn) return false;
    return this._conn.send({ type: 'rematch', force: true });
  }

  /** Spectator in the lobby: sit in an open seat. */
  takeSeat(seat) {
    if (!this._conn) return false;
    return this._conn.takeSeat(seat);
  }

  /** Seated non-host in the lobby: give up the seat but keep watching. */
  standUp() {
    if (!this._conn) return false;
    return this._conn.send({ type: 'leave' });
  }

  sendEmote(emote) {
    if (!this._conn || this._status !== 'connected') return false;
    return this._conn.send({ type: 'emote', emote });
  }

  retryNow() {
    this._conn?.retryNow();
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
    const room = this._room;
    const seated = Boolean(room && room.mySeat !== null && room.mySeat !== undefined);
    if (this._conn && seated && (room.started || room.mySeat > 0)) {
      // In the lobby this frees the seat; mid-game the AI takes over at once so nobody waits on us
      this._conn.send({ type: 'leave' });
      // A lobby seat is freed for good, so its token is useless from here on
      if (!room.started) saveRoomToken(this._code, null);
    }
    // Leaving a game in progress keeps the "Recent room" shortcut so the seat can be taken back
    if (!(seated && room.started && room.phase !== 'GAME_OVER')) saveLastOnlineRoom(null);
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
