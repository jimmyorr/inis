/**
 * Pure victory evaluation & Chieftain calculation for Inis base game.
 *
 * Rules:
 * - Chieftain of a territory = the player with STRICTLY more clans there than any other player.
 * - Three victory conditions (base threshold 6):
 *   1. Land: Present (1+ clans) in >= threshold territories.
 *   2. Leadership: Chieftain over >= threshold total opposing clans.
 *   3. Religion: Present in territories with >= threshold total Sanctuaries.
 * - Each Deed is a one-time wild: it adds 1 toward a SINGLE victory condition. Deeds are assigned to
 *   the conditions closest to completion so a player meets as many conditions as possible.
 * - Only players holding a Pretender token can win during Assembly Step 2.
 * - Tiebreaker: most satisfied conditions -> Brenn wins if tied -> tie continues (game goes on).
 */

export const BASE_VICTORY_THRESHOLD = 6;

/**
 * Returns the color string of the Chieftain of `territory`, or null if empty or tied.
 */
export function getChieftainColor(territory) {
  if (!territory || !territory.clans) return null;
  let bestColor = null;
  let bestCount = 0;
  let tied = false;
  for (const [color, count] of Object.entries(territory.clans)) {
    if (!count || count <= 0) continue;
    if (count > bestCount) {
      bestColor = color;
      bestCount = count;
      tied = false;
    } else if (count === bestCount) {
      tied = true;
    }
  }
  return tied ? null : bestColor;
}

export function getChieftainPlayerId(state, territory) {
  const color = getChieftainColor(territory);
  if (!color) return null;
  const p = state.players.find((pl) => pl.color === color);
  return p ? p.id : null;
}

/**
 * Computes raw metrics and threshold-adjusted victory status for a player.
 */
export function getPlayerVictoryProgress(state, playerId) {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) {
    return {
      land: 0,
      leadership: 0,
      religion: 0,
      deeds: 0,
      threshold: BASE_VICTORY_THRESHOLD,
      deedsAssigned: { land: 0, leadership: 0, religion: 0 },
      landMet: false,
      leadershipMet: false,
      religionMet: false,
      metCount: 0,
      meetsAny: false,
    };
  }

  const color = player.color;
  let land = 0;
  let leadership = 0;
  let religion = 0;

  for (const t of Object.values(state.territories)) {
    const mine = t.clans[color] || 0;
    if (mine > 0) {
      land += 1;
      religion += t.sanctuaries || 0;
    }
    if (getChieftainColor(t) === color) {
      for (const [c, cnt] of Object.entries(t.clans)) {
        if (c !== color && cnt > 0) {
          leadership += cnt;
        }
      }
    }
  }

  const deeds = player.deeds || 0;
  const threshold = BASE_VICTORY_THRESHOLD;

  // Each Deed counts once toward one condition: cover the smallest shortfalls first to maximize met count.
  const conditions = [
    { key: 'land', value: land },
    { key: 'leadership', value: leadership },
    { key: 'religion', value: religion },
  ].map((c) => ({ ...c, shortfall: Math.max(0, threshold - c.value) }));
  const met = { land: false, leadership: false, religion: false };
  const deedsAssigned = { land: 0, leadership: 0, religion: 0 };
  let deedsLeft = deeds;
  for (const c of [...conditions].sort((a, b) => a.shortfall - b.shortfall)) {
    if (c.shortfall === 0) {
      met[c.key] = true;
    } else if (c.shortfall <= deedsLeft) {
      met[c.key] = true;
      deedsAssigned[c.key] = c.shortfall;
      deedsLeft -= c.shortfall;
    }
  }
  const landMet = met.land;
  const leadershipMet = met.leadership;
  const religionMet = met.religion;
  const metCount = (landMet ? 1 : 0) + (leadershipMet ? 1 : 0) + (religionMet ? 1 : 0);

  return {
    land,
    leadership,
    religion,
    deeds,
    threshold,
    deedsAssigned,
    landMet,
    leadershipMet,
    religionMet,
    metCount,
    meetsAny: metCount >= 1,
  };
}

export function meetsAnyVictory(state, playerId) {
  return getPlayerVictoryProgress(state, playerId).meetsAny;
}

/**
 * Assembly Step 2 adjudication among players holding a Pretender token.
 * Returns { winnerId, reason, contenders } where winnerId is null if no one wins or non-Brenn tie.
 */
export function evaluateAssemblyVictory(state) {
  const pretenders = state.players.filter((p) => p.hasPretender);
  if (pretenders.length === 0) {
    return { winnerId: null, reason: null, contenders: [] };
  }

  const scored = pretenders
    .map((p) => ({
      player: p,
      progress: getPlayerVictoryProgress(state, p.id),
    }))
    .filter((entry) => entry.progress.metCount >= 1);

  if (scored.length === 0) {
    return { winnerId: null, reason: null, contenders: [] };
  }

  const maxConditions = Math.max(...scored.map((e) => e.progress.metCount));
  const tied = scored.filter((e) => e.progress.metCount === maxConditions);

  if (tied.length === 1) {
    const w = tied[0];
    return {
      winnerId: w.player.id,
      reason: formatWinReason(w.progress, false),
      contenders: scored.map((s) => ({ playerId: s.player.id, metCount: s.progress.metCount })),
    };
  }

  const brenn = state.players[state.brennIndex];
  const brennEntry = tied.find((e) => e.player.id === brenn.id);
  if (brennEntry) {
    return {
      winnerId: brennEntry.player.id,
      reason: formatWinReason(brennEntry.progress, true),
      contenders: scored.map((s) => ({ playerId: s.player.id, metCount: s.progress.metCount })),
    };
  }

  // Tie without Brenn -> game continues
  return {
    winnerId: null,
    reason: 'TIED_WITHOUT_BRENN',
    contenders: scored.map((s) => ({ playerId: s.player.id, metCount: s.progress.metCount })),
  };
}

function formatWinReason(progress, viaBrennTiebreaker) {
  const parts = [];
  const fmt = (label, key) => {
    const d = progress.deedsAssigned?.[key] || 0;
    return `${label} (${progress[key]}${d ? ` + ${d} Deed${d > 1 ? 's' : ''}` : ''}/${progress.threshold})`;
  };
  if (progress.landMet) parts.push(fmt('Land', 'land'));
  if (progress.leadershipMet) parts.push(fmt('Leadership', 'leadership'));
  if (progress.religionMet) parts.push(fmt('Religion', 'religion'));
  const suffix = viaBrennTiebreaker ? ' via Brenn tiebreaker' : '';
  return `Achieved ${parts.join(', ')}${suffix}`;
}
