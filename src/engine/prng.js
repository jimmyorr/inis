/**
 * Seeded deterministic PRNG stored directly inside plain JSON GameState (`state.rngState`).
 * Uses Mulberry32 — fast, statistically solid, 100% deterministic across Node, browsers, and Cloudflare Workers.
 * Zero Math.random() calls anywhere in the engine.
 */

export function normalizeSeed(seed) {
  let s = (Number(seed) || 1) >>> 0;
  if (s === 0) s = 0x9e3779b9;
  return s;
}

/**
 * Advances `state.rngState` by one step and returns an unsigned 32-bit integer.
 */
export function nextUint32(state) {
  let t = (state.rngState = ((state.rngState + 0x6d2b79f5) >>> 0));
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0);
}

/**
 * Returns a deterministic integer in [0, maxExclusive).
 */
export function nextInt(state, maxExclusive) {
  if (maxExclusive <= 0) return 0;
  return nextUint32(state) % maxExclusive;
}

/**
 * Deterministic Fisher-Yates shuffle in place using `state.rngState`.
 */
export function shuffleInPlace(state, list) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = nextInt(state, i + 1);
    const tmp = list[i];
    list[i] = list[j];
    list[j] = tmp;
  }
  return list;
}
