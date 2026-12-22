/**
 * Resilient Multiplayer WebSocket Client (`src/mp/client.js`).
 *
 * Talks to the Finnish Cloudflare Worker + Durable Object (`worker/src/index.js`):
 * - Creates/checks rooms over HTTPS with strict timeouts.
 * - Maintains an auto-reconnecting WebSocket with jittered backoff, keep-alive pings,
 *   zombie-socket detection, and iOS/Android background-resume recovery.
 * - Persists per-room seat tokens in `localStorage` so reloads reclaim your seat mid-game.
 */

import { CLOSE_NOT_FOUND, PROTOCOL_VERSION, normalizeRoomCode } from './protocol.js';

export const DEFAULT_MP_URL = 'https://inis-mp.jimmyorr.workers.dev';

const TOKEN_PREFIX = 'finnish_mp_token_v1_';
const LAST_ROOM_KEY = 'finnish_mp_last_room_v1';
const PLAYER_NAME_KEY = 'finnish_player_name_v1';

export function isBrowserOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

export function normalizeServerUrl(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^wss?:\/\//i.test(trimmed)) {
    return trimmed.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
  }
  if (/^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(trimmed)) return `http://${trimmed}`;
  return `https://${trimmed}`;
}

export function resolveServerUrl() {
  try {
    if (typeof window !== 'undefined' && window.location) {
      const params = new URLSearchParams(window.location.search);
      const override = params.get('server') || params.get('relay');
      if (override) {
        const normalized = normalizeServerUrl(override);
        if (normalized) return normalized;
      }
    }
  } catch {
    // Ignore URL parsing issues
  }
  return DEFAULT_MP_URL;
}

export function wsUrlForRoom(serverUrl, code) {
  const base = normalizeServerUrl(serverUrl);
  const wsBase = base.replace(/^https:/i, 'wss:').replace(/^http:/i, 'ws:');
  return `${wsBase}/api/rooms/${encodeURIComponent(code)}/ws`;
}

export function loadRoomToken(code) {
  try {
    if (typeof localStorage === 'undefined') return undefined;
    return localStorage.getItem(TOKEN_PREFIX + code) || undefined;
  } catch {
    return undefined;
  }
}

export function saveRoomToken(code, token) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (token) localStorage.setItem(TOKEN_PREFIX + code, token);
    else localStorage.removeItem(TOKEN_PREFIX + code);
  } catch {
    // Storage unavailable
  }
}

export function loadLastOnlineRoom() {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(LAST_ROOM_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !parsed.code) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function saveLastOnlineRoom(info) {
  try {
    if (typeof localStorage === 'undefined') return;
    if (info && info.code) {
      localStorage.setItem(LAST_ROOM_KEY, JSON.stringify(info));
    } else {
      localStorage.removeItem(LAST_ROOM_KEY);
    }
  } catch {
    // Storage unavailable
  }
}

export function loadSavedPlayerName() {
  try {
    if (typeof localStorage === 'undefined') return '';
    return localStorage.getItem(PLAYER_NAME_KEY) || '';
  } catch {
    return '';
  }
}

export function savePlayerName(name) {
  try {
    if (typeof localStorage === 'undefined') return;
    const clean = typeof name === 'string' ? name.trim().slice(0, 16) : '';
    if (clean && clean.toLowerCase() !== 'you') {
      localStorage.setItem(PLAYER_NAME_KEY, clean);
    }
  } catch {
    // Storage unavailable
  }
}

async function fetchJsonWithTimeout(url, options = {}, timeoutMs = 10000) {
  if (!isBrowserOnline()) {
    throw new Error('You appear to be offline. Solo games vs. AI still work.');
  }
  const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ac ? globalThis.setTimeout(() => ac.abort(), timeoutMs) : null;
  try {
    const res = await fetch(url, {
      ...options,
      ...(ac ? { signal: ac.signal } : {}),
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      throw new Error('Connection timed out. Please try again.');
    }
    if (!isBrowserOnline()) {
      throw new Error('You appear to be offline. Solo games vs. AI still work.');
    }
    if (err instanceof TypeError) {
      throw new Error('Could not reach the multiplayer server.');
    }
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export async function createOnlineRoom(serverUrl, opts = {}, timeoutMs = 10000) {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error('No multiplayer server URL configured.');
  const { res, data } = await fetchJsonWithTimeout(
    `${base}/api/rooms`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    },
    timeoutMs
  );
  if (!res.ok || !data.code) {
    throw new Error(data.error || `Server returned ${res.status}.`);
  }
  return data.code;
}

export async function checkOnlineRoom(serverUrl, rawCode, timeoutMs = 8000) {
  const base = normalizeServerUrl(serverUrl);
  if (!base) throw new Error('No multiplayer server URL configured.');
  const code = normalizeRoomCode(rawCode);
  if (!code) throw new Error('Enter a valid room code (e.g. ABCD).');
  const { res, data } = await fetchJsonWithTimeout(
    `${base}/api/rooms/${encodeURIComponent(code)}`,
    { method: 'GET' },
    timeoutMs
  );
  if (res.status === 404 || data.exists === false) {
    throw new Error(data.error || `Room ${code} not found.`);
  }
  if (!res.ok) {
    throw new Error(data.error || `Server returned ${res.status}.`);
  }
  return { code, room: data.room };
}

/**
 * Auto-reconnecting WebSocket connection to an `InisRoom` Durable Object.
 */
export class RoomConnection {
  constructor(serverUrl, rawCode, name, handlers = {}, opts = {}) {
    const code = normalizeRoomCode(rawCode);
    if (!code) throw new Error('Invalid room code.');
    this.code = code;
    this.serverUrl = normalizeServerUrl(serverUrl);
    this.name = name || 'Player';
    this.token = opts.token !== undefined ? opts.token : loadRoomToken(code);
    this.handlers = {
      onStatus: handlers.onStatus || (() => {}),
      onPayload: handlers.onPayload || (() => {}),
      onError: handlers.onError || (() => {}),
      onNotFound: handlers.onNotFound || (() => {}),
      onNotice: handlers.onNotice || (() => {}),
      onEmote: handlers.onEmote || (() => {}),
    };
    this.spectate = Boolean(opts.spectate);
    this.attempt = 0;
    this.nextRetryAt = 0;
    this.connectTimeoutMs = opts.connectTimeoutMs ?? 8000;
    this.pingIntervalMs = opts.pingIntervalMs ?? 20000;
    this.pongTimeoutMs = opts.pongTimeoutMs ?? 7000;
    this.initialRetryMs = opts.initialRetryMs ?? 1000;
    this.maxRetryMs = opts.maxRetryMs ?? 8000;
    this.retryMs = this.initialRetryMs;

    this.ws = null;
    this.closed = false;
    this.hasOpenedOnce = false;
    this.retryTimer = 0;
    this.connectTimer = 0;
    this.pingTimer = 0;
    this.pongTimer = 0;

    this._onOnline = () => {
      if (this.closed) return;
      this.retryMs = this.initialRetryMs;
      clearTimeout(this.retryTimer);
      this.retryTimer = 0;
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        this._dropSocket();
        this._connect(this.hasOpenedOnce);
      } else {
        this.checkAlive(4000);
      }
    };

    this._onOffline = () => {
      if (this.closed) return;
      this._clearTimers();
      this._dropSocket();
      this.handlers.onStatus('offline');
    };

    this._onVisibility = () => {
      if (this.closed || typeof document === 'undefined' || document.visibilityState !== 'visible') {
        return;
      }
      if (!isBrowserOnline()) {
        this._onOffline();
        return;
      }
      if (
        !this.ws ||
        this.ws.readyState === WebSocket.CLOSING ||
        this.ws.readyState === WebSocket.CLOSED
      ) {
        this.retryMs = this.initialRetryMs;
        clearTimeout(this.retryTimer);
        this.retryTimer = 0;
        this._connect(this.hasOpenedOnce);
      } else if (this.ws.readyState === WebSocket.OPEN) {
        this.checkAlive(4000);
      }
    };

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('online', this._onOnline);
      window.addEventListener('offline', this._onOffline);
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', this._onVisibility);
    }

    queueMicrotask(() => this._connect(false));
  }

  _clearTimers() {
    clearTimeout(this.retryTimer);
    clearTimeout(this.connectTimer);
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    this.retryTimer = 0;
    this.connectTimer = 0;
    this.pingTimer = 0;
    this.pongTimer = 0;
  }

  _dropSocket() {
    const ws = this.ws;
    this.ws = null;
    if (!ws) return;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = null;
    try {
      ws.close();
    } catch {
      // Ignore close error
    }
  }

  _scheduleReconnect() {
    if (this.closed) return;
    if (!isBrowserOnline()) {
      this.handlers.onStatus('offline');
      return;
    }
    const jitter = 0.8 + Math.random() * 0.4;
    const delay = Math.round(this.retryMs * jitter);
    this.retryMs = Math.min(this.maxRetryMs, this.retryMs * 2);
    this.attempt += 1;
    this.nextRetryAt = Date.now() + delay;
    this.handlers.onStatus('reconnecting', { attempt: this.attempt, nextRetryAt: this.nextRetryAt });
    clearTimeout(this.retryTimer);
    this.retryTimer = globalThis.setTimeout(() => {
      this.retryTimer = 0;
      this._connect(true);
    }, delay);
  }

  _armPongWatchdog(timeoutMs = this.pongTimeoutMs) {
    if (this.pongTimer) return;
    this.pongTimer = globalThis.setTimeout(() => {
      this.pongTimer = 0;
      if (this.closed) return;
      this._clearTimers();
      this._dropSocket();
      this._scheduleReconnect();
    }, timeoutMs);
  }

  _connect(isRetry) {
    if (this.closed) return;
    if (!isBrowserOnline()) {
      this.handlers.onStatus('offline');
      return;
    }
    this._clearTimers();
    this._dropSocket();
    this.nextRetryAt = 0;
    this._welcomed = false;
    this.handlers.onStatus(isRetry ? 'reconnecting' : 'connecting', { attempt: this.attempt, nextRetryAt: 0 });

    let ws;
    try {
      ws = new WebSocket(wsUrlForRoom(this.serverUrl, this.code));
    } catch {
      this._scheduleReconnect();
      return;
    }
    this.ws = ws;

    this.connectTimer = globalThis.setTimeout(() => {
      this.connectTimer = 0;
      if (this.closed || ws !== this.ws || ws.readyState === WebSocket.OPEN) return;
      this._dropSocket();
      this._scheduleReconnect();
    }, this.connectTimeoutMs);

    ws.onopen = () => {
      if (this.closed || ws !== this.ws) return;
      clearTimeout(this.connectTimer);
      this.connectTimer = 0;
      this.hasOpenedOnce = true;
      this.retryMs = this.initialRetryMs;
      this.attempt = 0;
      this.nextRetryAt = 0;
      this.handlers.onStatus('connected');
      this.send({ type: 'join', name: this.name, token: this.token, spectate: this.spectate || undefined });
      this._armPongWatchdog(this.pongTimeoutMs);
      this.pingTimer = globalThis.setInterval(() => {
        if (this.send({ type: 'ping' })) {
          this._armPongWatchdog(this.pongTimeoutMs);
        }
      }, this.pingIntervalMs);
    };

    ws.onmessage = (ev) => {
      if (this.closed || ws !== this.ws) return;
      if (this.pongTimer) {
        clearTimeout(this.pongTimer);
        this.pongTimer = 0;
      }
      let msg;
      try {
        msg = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'welcome') {
        this._welcomed = true;
        if (msg.protocolVersion !== PROTOCOL_VERSION && !this._warnedVersion) {
          // Server and this page run different game versions (e.g. right after a deploy)
          this._warnedVersion = true;
          this.handlers.onError?.(
            'This page and the game server are on different versions. Reload the page; if this keeps showing, the server is mid-update.'
          );
        }
        if (msg.token) {
          this.token = msg.token;
          this.spectate = false;
          saveRoomToken(this.code, msg.token);
        } else if (msg.seatLost) {
          // Our saved seat is gone (the host removed it): stop offering the stale token
          this.token = undefined;
          this.spectate = true;
          saveRoomToken(this.code, null);
          this.handlers.onNotice({
            code: 'seat-lost',
            message: 'Your seat in this room is no longer yours, so you are watching. Take an open seat from the lobby if one is free.',
          });
        }
        this.handlers.onPayload({
          room: msg.room,
          view: msg.view ?? null,
          events: [],
          seat: msg.seat ?? null,
          playerId: msg.playerId ?? null,
        });
      } else if (msg.type === 'state') {
        if (this._welcomed && msg.room && !msg.room.started && msg.room.mySeat === null) {
          // We gave up our seat in the lobby: keep watching after a reconnect instead of sitting back down
          this.token = undefined;
          this.spectate = true;
          saveRoomToken(this.code, null);
        }
        this.handlers.onPayload({
          room: msg.room,
          view: msg.view ?? null,
          events: msg.events || [],
          seat: msg.room?.mySeat ?? null,
          playerId: msg.room?.myPlayerId ?? null,
        });
      } else if (msg.type === 'error') {
        this.handlers.onError(msg.message || 'Server error.');
      } else if (msg.type === 'notice') {
        if (msg.code === 'seat-removed') {
          this.token = undefined;
          this.spectate = true;
          saveRoomToken(this.code, null);
        }
        this.handlers.onNotice({ code: msg.code || '', message: msg.message || '' });
      } else if (msg.type === 'emote') {
        this.handlers.onEmote({ seat: msg.seat, emote: msg.emote });
      }
    };

    ws.onclose = (ev) => {
      if (this.closed || ws !== this.ws) return;
      this.ws = null;
      this._clearTimers();
      if (ev && ev.code === CLOSE_NOT_FOUND) {
        this.closed = true;
        this.handlers.onStatus('closed');
        this.handlers.onNotFound(this.code);
        return;
      }
      this._scheduleReconnect();
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };
  }

  checkAlive(timeoutMs = 4000) {
    if (this.closed) return;
    if (!isBrowserOnline()) {
      this._onOffline();
      return;
    }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      if (this.send({ type: 'ping' })) {
        clearTimeout(this.pongTimer);
        this.pongTimer = 0;
        this._armPongWatchdog(timeoutMs);
      }
      return;
    }
    if (!this.ws || this.ws.readyState !== WebSocket.CONNECTING) {
      this.retryMs = this.initialRetryMs;
      this._connect(true);
    }
  }

  /** Skip the backoff wait and try to reconnect right away (the "Retry now" button). */
  retryNow() {
    if (this.closed) return;
    this.retryMs = this.initialRetryMs;
    clearTimeout(this.retryTimer);
    this.retryTimer = 0;
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.checkAlive(4000);
      return;
    }
    this._connect(true);
  }

  /** Spectator in the lobby: claim an open seat. */
  takeSeat(seat) {
    this.spectate = false;
    return this.send({ type: 'join', name: this.name, token: this.token, seat });
  }

  send(msg) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      this._clearTimers();
      this._dropSocket();
      this._scheduleReconnect();
      return false;
    }
  }

  close() {
    this.closed = true;
    this._clearTimers();
    this._dropSocket();
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('online', this._onOnline);
      window.removeEventListener('offline', this._onOffline);
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', this._onVisibility);
    }
    this.handlers.onStatus('closed');
  }
}
