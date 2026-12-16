/**
 * Session & Transport Adapter (`src/controller/localSession.js`).
 *
 * Isolates the UI from how actions are executed and how state updates arrive:
 *   - `sendAction(action)`
 *   - `onStateUpdate(view, events)`
 *   - `onError(message)`
 *
 * A future multiplayer WebSocket client talking to a Cloudflare Durable Object can
 * drop in as a replacement for `LocalSession` without touching `src/ui/`.
 */

import { applyAction, createGame, getPlayerView, redactEvents } from '../engine/index.js';
import { chooseBotAction } from '../ai/bot.js';

const DEFAULT_STORAGE_KEY = 'inis_local_save_v1';

export const BOT_SPEED_DELAYS = Object.freeze({
  '1x': 600,
  '2x': 220,
  instant: 15,
});

export class LocalSession {
  constructor({
    onStateUpdate = () => {},
    onError = () => {},
    storageKey = DEFAULT_STORAGE_KEY,
  } = {}) {
    this._onStateUpdate = onStateUpdate;
    this._onError = onError;
    this._storageKey = storageKey;
    this._state = null;
    this._humanPlayerId = 'p0';
    this._speed = '1x';
    this._botTimer = null;
    this._destroyed = false;
  }

  get humanPlayerId() {
    return this._humanPlayerId;
  }

  getBotSpeed() {
    return this._speed;
  }

  setBotSpeed(speed) {
    if (BOT_SPEED_DELAYS[speed] !== undefined) {
      this._speed = speed;
      // If a bot turn is currently queued, reschedule with new speed
      if (this._botTimer && this._state) {
        this._clearBotTimer();
        this._scheduleBotIfNeeded();
      }
    }
  }

  hasSavedGame() {
    try {
      if (typeof localStorage === 'undefined') return false;
      const raw = localStorage.getItem(this._storageKey);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      return Boolean(parsed && parsed.version === 1 && parsed.players && parsed.territories);
    } catch {
      return false;
    }
  }

  newGame({ playerCount = 3, seed = Date.now(), humanName = 'You', botNames } = {}) {
    this._clearBotTimer();
    this._state = createGame({
      playerCount,
      seed,
      humanName,
      botNames: botNames || ['Bres', 'Fionn', 'Maeve'],
      allBots: false,
    });
    this._humanPlayerId = 'p0';
    this._persist();
    this._emitUpdate([]);
    this._scheduleBotIfNeeded();
    return this.getView();
  }

  resumeSavedGame() {
    this._clearBotTimer();
    try {
      if (typeof localStorage === 'undefined') return false;
      const raw = localStorage.getItem(this._storageKey);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.version !== 1 || !parsed.players || !parsed.territories) {
        return false;
      }
      this._state = parsed;
      const human = this._state.players.find((p) => !p.isBot) || this._state.players[0];
      this._humanPlayerId = human.id;
      this._emitUpdate([]);
      this._scheduleBotIfNeeded();
      return true;
    } catch {
      return false;
    }
  }

  clearSavedGame() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(this._storageKey);
      }
    } catch {
      // Ignore storage errors
    }
  }

  getView() {
    if (!this._state) return null;
    return getPlayerView(this._state, this._humanPlayerId);
  }

  /**
   * Sends a human player action through the authoritative engine.
   */
  sendAction(action) {
    if (!this._state) {
      this._onError('No active game session.');
      return false;
    }
    try {
      const { state: nextState, events } = applyAction(this._state, this._humanPlayerId, action);
      this._state = nextState;
      this._persist();
      this._emitUpdate(events);
      this._scheduleBotIfNeeded();
      return true;
    } catch (err) {
      this._onError(err.message || 'Illegal action.');
      return false;
    }
  }

  destroy() {
    this._destroyed = true;
    this._clearBotTimer();
  }

  _clearBotTimer() {
    if (this._botTimer !== null) {
      clearTimeout(this._botTimer);
      this._botTimer = null;
    }
  }

  _emitUpdate(events) {
    if (this._destroyed || !this._state) return;
    const view = getPlayerView(this._state, this._humanPlayerId);
    const safeEvents = redactEvents(events, this._humanPlayerId);
    this._onStateUpdate(view, safeEvents);
  }

  _scheduleBotIfNeeded() {
    if (this._destroyed || !this._state || this._state.phase === 'GAME_OVER') return;
    const pending = this._state.pending;
    if (!pending) return;

    const actor = this._state.players.find((p) => p.id === pending.playerId);
    if (!actor || !actor.isBot) return;

    const delay = BOT_SPEED_DELAYS[this._speed] ?? 600;
    this._clearBotTimer();
    this._botTimer = setTimeout(() => {
      this._botTimer = null;
      this._stepBot();
    }, delay);
  }

  _stepBot() {
    if (this._destroyed || !this._state || this._state.phase === 'GAME_OVER') return;
    const pending = this._state.pending;
    if (!pending) return;
    const actor = this._state.players.find((p) => p.id === pending.playerId);
    if (!actor || !actor.isBot) return;

    try {
      // Bot receives ONLY its own strictly redacted PlayerView
      const botView = getPlayerView(this._state, actor.id);
      const botAction = chooseBotAction(botView);
      const { state: nextState, events } = applyAction(this._state, actor.id, botAction);
      this._state = nextState;
      this._persist();
      this._emitUpdate(events);
      this._scheduleBotIfNeeded();
    } catch (err) {
      this._onError(`Bot error (${actor.name}): ${err.message}`);
    }
  }

  _persist() {
    try {
      if (typeof localStorage !== 'undefined' && this._state) {
        localStorage.setItem(this._storageKey, JSON.stringify(this._state));
      }
    } catch {
      // Ignore quota / private browsing storage failures
    }
  }
}
