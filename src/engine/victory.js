/**
 * Pure victory evaluation & Leader calculation for Finnish.
 *
 * Rules:
 * - Leader of a territory = the player with STRICTLY more settlers there than any other player.
 * - Three victory conditions (base threshold 6):
 *   1. Land: Present (1+ settlers) in >= threshold territories.
 *   2. Rule: Leader over >= threshold total opposing settlers.
 *   3. Reverence: Present in territories with >= threshold total Groves.
 * - Each Verse is a one-time wild: it adds 1 toward a SINGLE victory condition. Verses are assigned to
 *   the conditions closest to completion so a player meets as many conditions as possible.
 * - Only players holding a Seeker token can win during Winter Step 2.
 * - Tiebreaker: most satisfied conditions -> Elder wins if tied -> tie continues (game goes on).
 */

export const BASE_VICTORY_THRESHOLD = 6;

/**
 * Returns the color string of the Leader of `territory`, or null if empty or tied.
 */
export function getLeaderColor(territory) {
  if (!territory || !territory.settlers) return null;
  let bestColor = null;
  let bestCount = 0;
  let tied = false;
  for (const [color, count] of Object.entries(territory.settlers)) {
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

export function getLeaderPlayerId(state, territory) {
  const color = getLeaderColor(territory);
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
      reach: 0,
      rule: 0,
      reverence: 0,
      verses: 0,
      threshold: BASE_VICTORY_THRESHOLD,
      versesAssigned: { reach: 0, rule: 0, reverence: 0 },
      reachMet: false,
      ruleMet: false,
      reverenceMet: false,
      metCount: 0,
      meetsAny: false,
    };
  }

  const color = player.color;
  let reach = 0;
  let rule = 0;
  let reverence = 0;

  for (const t of Object.values(state.territories)) {
    const mine = t.settlers[color] || 0;
    if (mine > 0) {
      reach += 1;
      reverence += t.groves || 0;
    }
    if (getLeaderColor(t) === color) {
      for (const [c, cnt] of Object.entries(t.settlers)) {
        if (c !== color && cnt > 0) {
          rule += cnt;
        }
      }
    }
  }

  const verses = player.verses || 0;
  const threshold = BASE_VICTORY_THRESHOLD;

  // Each Verse counts once toward one condition: cover the smallest shortfalls first to maximize met count.
  const conditions = [
    { key: 'reach', value: reach },
    { key: 'rule', value: rule },
    { key: 'reverence', value: reverence },
  ].map((c) => ({ ...c, shortfall: Math.max(0, threshold - c.value) }));
  const met = { reach: false, rule: false, reverence: false };
  const versesAssigned = { reach: 0, rule: 0, reverence: 0 };
  let versesLeft = verses;
  for (const c of [...conditions].sort((a, b) => a.shortfall - b.shortfall)) {
    if (c.shortfall === 0) {
      met[c.key] = true;
    } else if (c.shortfall <= versesLeft) {
      met[c.key] = true;
      versesAssigned[c.key] = c.shortfall;
      versesLeft -= c.shortfall;
    }
  }
  const reachMet = met.reach;
  const ruleMet = met.rule;
  const reverenceMet = met.reverence;
  const metCount = (reachMet ? 1 : 0) + (ruleMet ? 1 : 0) + (reverenceMet ? 1 : 0);

  return {
    reach,
    rule,
    reverence,
    verses,
    threshold,
    versesAssigned,
    reachMet,
    ruleMet,
    reverenceMet,
    metCount,
    meetsAny: metCount >= 1,
  };
}

export function meetsAnyVictory(state, playerId) {
  return getPlayerVictoryProgress(state, playerId).meetsAny;
}

/**
 * Winter Step 2 adjudication among players holding a Seeker token.
 * Returns { winnerId, reason, contenders } where winnerId is null if no one wins or non-Elder tie.
 */
export function evaluateWinterVictory(state) {
  const seekers = state.players.filter((p) => p.hasSeeker);
  if (seekers.length === 0) {
    return { winnerId: null, reason: null, contenders: [] };
  }

  const scored = seekers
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

  const elder = state.players[state.elderIndex];
  const elderEntry = tied.find((e) => e.player.id === elder.id);
  if (elderEntry) {
    return {
      winnerId: elderEntry.player.id,
      reason: formatWinReason(elderEntry.progress, true),
      contenders: scored.map((s) => ({ playerId: s.player.id, metCount: s.progress.metCount })),
    };
  }

  // Tie without Elder -> game continues
  return {
    winnerId: null,
    reason: 'TIED_WITHOUT_ELDER',
    contenders: scored.map((s) => ({ playerId: s.player.id, metCount: s.progress.metCount })),
  };
}

function formatWinReason(progress, viaElderTiebreaker) {
  const parts = [];
  const fmt = (label, key) => {
    const d = progress.versesAssigned?.[key] || 0;
    return `${label} (${progress[key]}${d ? ` + ${d} Verse${d > 1 ? 's' : ''}` : ''}/${progress.threshold})`;
  };
  if (progress.reachMet) parts.push(fmt('Reach', 'reach'));
  if (progress.ruleMet) parts.push(fmt('Rule', 'rule'));
  if (progress.reverenceMet) parts.push(fmt('Reverence', 'reverence'));
  const suffix = viaElderTiebreaker ? ' via Elder tiebreaker' : '';
  return `Achieved ${parts.join(', ')}${suffix}`;
}
