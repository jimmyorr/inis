/**
 * Shared Multiplayer Protocol Helpers (`src/mp/protocol.js`).
 *
 * Pure, runtime-agnostic ES module shared across the Cloudflare Worker / Durable Object,
 * browser client, and Node.js test suite.
 */

/** Short, unambiguous room code alphabet (omits 0/O and 1/I). */
export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const MAX_MESSAGE_BYTES = 16 * 1024;

/**
 * Bump whenever the rules engine or wire format changes in a way old clients would misread.
 * The server reports it in `welcome`; a client with a different value asks the player to reload.
 */
export const PROTOCOL_VERSION = 4;

export const CLOSE_NOT_FOUND = 4004;

/** Fixed set of quick reactions players can send each other (no free text, so nothing to moderate). */
export const EMOTES = Object.freeze(['👍', '👏', '😮', '😂', '😬', '⚔️', '🙏', '👋']);

/** Minimum gap between two reactions from the same connection. */
export const EMOTE_COOLDOWN_MS = 1500;

export const DEFAULT_BOT_NAMES = Object.freeze(['Bres', 'Fionn', 'Maeve', 'Lugh']);

export const MP_BOT_SPEED_DELAYS = Object.freeze({
  '1x': 600,
  '2x': 220,
  instant: 40,
});

export function randomRoomCode(length = 4) {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)];
  }
  return out;
}

export function normalizeRoomCode(raw) {
  if (typeof raw !== 'string') return null;
  const clean = raw.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  return clean.length >= 3 && clean.length <= 12 ? clean : null;
}

export function randomToken() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function playerIdForSeat(seat) {
  return typeof seat === 'number' && Number.isInteger(seat) && seat >= 0 ? `p${seat}` : null;
}

export function hashSeedString(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return (Math.floor(Math.abs(raw)) >>> 0) || 1;
  }
  const str = String(raw).trim();
  if (!str) return null;
  const asNum = Number(str);
  if (Number.isFinite(asNum) && asNum !== 0) {
    return (Math.floor(Math.abs(asNum)) >>> 0) || 1;
  }
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) || 1;
}
