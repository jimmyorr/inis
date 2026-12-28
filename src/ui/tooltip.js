/**
 * Polished Desktop Hover Tooltip System (`src/ui/tooltip.js`).
 *
 * Complements mobile tap/long-press help with unobtrusive, context-aware floating tooltips
 * for mouse hover and keyboard focus-visible navigation:
 * - Mouse-only (`pointerType === 'mouse'`) — never fires on touch taps or drags.
 * - Restrained timing (300ms initial delay, 65ms warm handoff when scanning adjacent elements).
 * - Smart viewport collision flipping & clamping, plus side-placement for map hex tiles so
 *   the hovered territory itself is never obscured.
 * - Suppresses native browser `title` popups on handled elements to avoid double-tooltips.
 */

import { CARD_TIMING, CARD_TYPE, getCardDef } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';
import { COLOR_META } from '../engine/gameState.js';

const SHOW_DELAY_MS = 300;
const WARM_DELAY_MS = 65;
const WARM_WINDOW_MS = 450;
const VIEWPORT_MARGIN = 10;
const ANCHOR_GAP = 10;

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function timingLabel(timing) {
  if (timing === CARD_TIMING.SUMMER) return '☀ Summer';
  if (timing === CARD_TIMING.KNOT) return '⌘ Knot';
  return '☀/⌘ Both';
}

function cardTypeLabel(type) {
  if (type === CARD_TYPE.ACTION) return 'Village';
  if (type === CARD_TYPE.HOMESTEAD) return 'Homestead';
  return 'Rune Song';
}

function cardAccent(type) {
  if (type === CARD_TYPE.ACTION) return 'action';
  if (type === CARD_TYPE.HOMESTEAD) return 'homestead';
  if (type === CARD_TYPE.RUNE_SONG) return 'song';
  return 'gold';
}

/**
 * Concise hover explanations for `[data-help]` topics (keeps tooltips scannable while
 * full rules remain available on long-press / Rules modal).
 */
function buildHelpTopicTooltip(topic, view, uiState) {
  switch (topic) {
    case 'phase': {
      const labels = {
        SETUP_HEARTH: ['Setup · First Hearth', 'The Elder picks a starting territory (not Mire) for the First Hearth (+1 Sacred Grove).'],
        SETUP_SETTLERS: ['Setup · Settlers', 'Players take turns placing 2 starting settlers on the map.'],
        WINTER_DRAFT: ['Winter · Draft', 'Hold cards and pass the rest in the direction of the Cranes.'],
        SUMMER: ['Summer Phase', 'Play a Summer card, claim a Foxfire Seeker token, or pass. Ends when everyone passes in a row.'],
        FEUD: ['Feud!', 'Defenders may shelter in Hillforts, then exposed settlers take turns striking, retreating, or proposing peace.'],
        GAME_OVER: ['Game Over', 'A Foxfire Seeker won at the Winter Victory Check.'],
      };
      const [title, desc] = labels[view?.phase] || ['Game Phase', 'Each round alternates Winter (drafting & victory check) and Summer (actions).'];
      return {
        title: `Round ${view?.round || 1} — ${title}`,
        desc,
        foot: 'Hold for Winter & victory steps',
        accent: view?.phase === 'FEUD' ? 'danger' : 'gold',
      };
    }

    case 'cranes': {
      const cw = view?.direction !== -1;
      return {
        title: 'Cranes (Turn Order)',
        tag: cw ? '↻ CW · North' : '↺ CCW · South',
        desc: `Sets draft, Summer, and Feud turn order this round (${cw ? 'forward through' : 'reverse through'} the player strip).`,
        meta: 'When direction flips, players in River of Tuonela lose 1 settler & draw 1 Rune Song.',
      };
    }

    case 'elder': {
      const elder = view?.players?.[view.elderIndex];
      return {
        title: elder ? `Elder — ${elder.name}` : 'The Elder',
        tag: '♛',
        desc: 'Leader of the First Hearth at the start of Winter. Opens Summer and wins Victory Check ties.',
      };
    }

    case 'speed': {
      const cur = uiState?.botSpeed === 'instant' ? 'Max' : uiState?.botSpeed || '1x';
      return {
        title: 'AI Bot Speed',
        tag: cur,
        desc: 'Click to cycle how fast AI opponents play (1x → 2x → Max).',
      };
    }

    case 'table':
      return {
        title: 'Table & Discards',
        desc: 'Inspect remaining Hillforts, Sacred Groves, Verses, unexplored tiles, unclaimed Homesteads, and the face-up Rune Song discard.',
      };

    case 'log':
      return {
        title: 'Chronicle',
        desc: 'Toggle the chronological log of plays, feuds, reactions, and private card reveals.',
      };

    case 'rules':
      return {
        title: 'Rules Reference',
        desc: 'Quick guide to the 3 victory goals (Reach, Rule, Reverence), Verses, Winter steps, and Feuds.',
      };

    case 'menu':
      return {
        title: 'Game Menu',
        desc: 'Start a new solo or online game, pick a seed, or switch rooms.',
      };

    case 'reserve':
      return {
        title: 'Settler Reserve',
        tag: '12 total',
        desc: 'Unplaced settlers waiting in your supply. Removed settlers return here.',
        meta: 'If you start a Summer turn with 0 settlers on the board, you recover 2 settlers for free (discarding 1 Verse if you have one).',
      };

    case 'verses':
      return {
        title: 'Verses',
        tag: '★ Wild +1',
        desc: 'Each Verse adds +1 toward any one victory goal (Reach, Rule, or Reverence). A single Verse cannot count for two goals at once.',
      };

    case 'seeker':
      return {
        title: 'Claim Foxfire Seeker',
        tag: '⚜ Costs turn',
        desc: 'You must hold a Seeker token to win at Winter Victory Check. Kept until Winter even if you temporarily lose your goal.',
        accent: 'gold',
      };

    case 'pass':
      return {
        title: 'Pass Turn',
        desc: 'Save your cards — you are NOT eliminated if another player acts afterward. Summer ends only when everyone passes in a row.',
      };

    case 'feud_shelter':
      return {
        title: 'Hillfort Shelter',
        desc: 'Defenders may shelter 1 settler per unoccupied Hillfort. Sheltered settlers cannot be struck; the feud ends once ≤ 1 player has exposed settlers.',
        accent: 'teal',
      };

    case 'feud_strike':
      return {
        title: 'Strike',
        tag: '⚔ Maneuver',
        desc: 'Target must remove 1 exposed settler OR discard 1 Village card. Resets any active Peace proposals.',
        accent: 'danger',
      };

    case 'feud_bog_iron':
      return {
        title: 'Strike + Bog Iron Works',
        tag: '⌘ Boost',
        desc: 'Plays Bog Iron Works with your Strike: target must BOTH remove 1 exposed settler AND discard 1 Village card (if able).',
        accent: 'homestead',
      };

    case 'feud_retreat':
      return {
        title: 'Retreat',
        tag: '↩ Maneuver',
        desc: 'Move your exposed settlers to an adjacent territory where you are strictly the Leader. Never starts a new feud.',
        accent: 'teal',
      };

    case 'feud_peace':
      return {
        title: 'Propose Peace',
        tag: '🕊 Maneuver',
        desc: 'Ends the feud peacefully once every player with exposed settlers agrees.',
      };

    case 'strike_remove':
      return {
        title: 'Remove 1 Exposed Settler',
        desc: 'Return 1 of your exposed settlers here to your reserve. If only 1 player remains exposed, the feud ends immediately.',
        accent: 'danger',
      };

    case 'strike_discard':
      return {
        title: 'Discard 1 Village Card',
        desc: 'Discard this Village card with no effect to absorb the Strike and keep your settler on the map.',
        accent: 'teal',
      };

    case 'zoom':
      return {
        title: 'Map Controls',
        desc: 'Drag to pan, scroll wheel to zoom, or click Fit to center the entire map.',
      };

    default:
      return null;
  }
}

function buildGoalTooltip(goalKey, playerId, view) {
  const player = view?.players?.find((p) => p.id === playerId);
  if (!player) return null;
  const pr = player.progress;
  const threshold = pr.threshold;

  const defs = {
    reach: {
      name: 'Reach',
      value: pr.reach,
      met: pr.reachMet,
      desc: `Territories where ${player.name} has at least 1 settler.`,
      accent: 'teal',
    },
    rule: {
      name: 'Rule',
      value: pr.rule,
      met: pr.ruleMet,
      desc: `Opposing settlers in territories where ${player.name} is strictly Leader.`,
      accent: 'gold',
    },
    grove: {
      name: 'Reverence',
      value: pr.reverence,
      met: pr.reverenceMet,
      desc: `Sacred Groves in territories where ${player.name} has at least 1 settler.`,
      accent: 'teal',
    },
  };
  const d = defs[goalKey];
  if (!d) return null;

  const needed = Math.max(0, threshold - d.value);
  const statusTag = d.met ? `${d.value} / ${threshold} · Met` : `${d.value} / ${threshold}`;
  const versesLine =
    pr.verses > 0
      ? `${player.name} holds ${pr.verses} Verse${pr.verses > 1 ? 's' : ''} (each wild +1 toward one goal).`
      : `Reach ${threshold} to satisfy this victory goal (Verses reduce a goal by 1 each).`;

  return {
    title: `${d.name} — ${player.name}`,
    tag: statusTag,
    desc: d.desc,
    meta: d.met
      ? 'Goal satisfied! Claim a Foxfire Seeker token to win at Winter.'
      : needed === 1
        ? `1 away! ${versesLine}`
        : versesLine,
    accent: d.met ? 'gold' : d.accent,
  };
}

function buildPlayerIconTooltip(iconKey, playerId, view) {
  const player = view?.players?.find((p) => p.id === playerId);
  if (!player) return null;
  const pr = player.progress;

  switch (iconKey) {
    case 'elder':
      return {
        title: `${player.name} is the Elder`,
        tag: '♛',
        desc: 'Leader of the First Hearth. Opens Summer and wins Victory Check ties.',
        accent: 'gold',
      };
    case 'verses':
      return {
        title: `${pr.verses} Verse${pr.verses > 1 ? 's' : ''}`,
        tag: `★${pr.verses}`,
        desc: 'Each Verse adds +1 toward any one victory goal (Reach, Rule, or Reverence).',
        accent: 'teal',
      };
    case 'seeker':
      return {
        title: 'Foxfire Seeker',
        tag: '⚜',
        desc: `${player.name} can win at the Winter Victory Check if they satisfy a victory goal.`,
        accent: 'gold',
      };
    case 'passed':
      return {
        title: 'Passed',
        tag: '⏸',
        desc: `${player.name} passed their last turn, but can still act if another player does not pass.`,
      };
    case 'offline':
      return {
        title: 'Disconnected',
        desc: `${player.name} is currently offline. The host can tap this player to let the AI play for them.`,
        accent: 'danger',
      };
    case 'bot':
      return {
        title: `${player.name} (🤖)`,
        tag: 'AI Bot',
        desc: `${player.name} is an AI opponent.`,
      };
    case 'bot_cover':
      return {
        title: 'AI Covering Seat',
        desc: `An AI bot is taking turns for ${player.name} until they reconnect.`,
        accent: 'teal',
      };
    default:
      return null;
  }
}

function buildPlayerPillTooltip(playerId, view) {
  const player = view?.players?.find((p) => p.id === playerId);
  if (!player) return null;
  const pr = player.progress;
  const tags = [];
  if (player.isElder) tags.push('♛ Elder');
  if (player.hasSeeker) tags.push('⚜ Seeker');
  if (view.pending?.playerId === player.id) tags.push('Active');

  const handParts = [];
  if (player.actionCount > 0) handParts.push(`${player.actionCount} Village`);
  if (player.homesteadCards?.length > 0) handParts.push(`${player.homesteadCards.length} Homestead`);
  if (player.songCount > 0) handParts.push(`${player.songCount} Rune Song`);

  return {
    title: `${player.name}${player.isBot ? ' (🤖)' : ''}`,
    tag: tags.join(' · ') || undefined,
    desc: `Reach ${pr.reach}/${pr.threshold} · Rule ${pr.rule}/${pr.threshold} · Reverence ${pr.reverence}/${pr.threshold}`,
    meta: `Reserve: ${player.settlerReserve} settlers · Verses: ${player.verses} · Hand: ${handParts.length ? handParts.join(', ') : 'Empty'}`,
    foot: 'Click for full breakdown',
    accent: player.hasSeeker ? 'gold' : undefined,
  };
}

function buildTerritoryBadgeTooltip(badgeKey, territoryId, view) {
  const t = view?.territories?.[territoryId];
  if (!t) return null;
  const def = getTerritoryDef(t.defId);
  const name = def?.name || territoryId;

  switch (badgeKey) {
    case 'hearth':
      return {
        title: 'First Hearth',
        tag: name,
        desc: 'Whoever is strictly Leader here at Winter Step 1 becomes the Elder (opens Summer & wins Victory Check ties).',
        accent: 'gold',
      };
    case 'hillfort':
      return {
        title: `Hillfort${t.hillforts > 1 ? ` ×${t.hillforts}` : ''}`,
        tag: name,
        desc: `Before a Feud here begins, defenders may shelter up to ${t.hillforts} settler${t.hillforts > 1 ? 's' : ''} inside unoccupied Hillforts.`,
      };
    case 'grove':
      return {
        title: `Sacred Grove${t.groves > 1 ? ` ×${t.groves}` : ''}`,
        tag: name,
        desc: `Adds ${t.groves} toward the Reverence victory goal (6 Sacred Groves) for every player with a settler here.`,
        accent: 'teal',
      };
    case 'truce':
      return {
        title: 'Grove Truce',
        tag: name,
        desc: 'The aggressor of the first Feud here this Summer must remove 1 settler before Hillfort shelter. Cleared at Summer end.',
        accent: 'danger',
      };
    case 'fells':
      return {
        title: 'Fells Entry Toll (▲-1)',
        tag: name,
        desc: 'Moving settlers into Fells costs 1 moving settler or 1 Village card before any Feud begins.',
        accent: 'danger',
      };
    case 'mire':
      return {
        title: 'Treacherous Mire',
        tag: name,
        desc: 'No Hillfort or First Hearth can ever be built in Mire.',
        accent: 'teal',
      };
    default:
      return null;
  }
}

function buildTerritoryLeaderTooltip(territoryId, view) {
  const t = view?.territories?.[territoryId];
  if (!t || !t.leaderPlayerId) return null;
  const def = getTerritoryDef(t.defId);
  const leader = view.players.find((p) => p.id === t.leaderPlayerId);
  if (!leader) return null;
  const adv = def?.homesteadCardId ? getCardDef(def.homesteadCardId) : null;
  return {
    title: `Leader — ${leader.name}`,
    tag: def?.name || territoryId,
    desc: `${leader.name} has strictly the most settlers here.${adv ? ` Claims the ${adv.name} Homestead card each Winter.` : ''}`,
    accent: 'gold',
  };
}

function buildTerritorySettlerTooltip(territoryId, playerId, view) {
  const t = view?.territories?.[territoryId];
  const player = view?.players?.find((p) => p.id === playerId);
  if (!t || !player) return null;
  const count = (t.settlers && t.settlers[player.color]) || 0;
  const sheltered = view.feud?.territoryId === t.id ? view.feud.sheltered?.[player.color] || 0 : 0;
  const def = getTerritoryDef(t.defId);
  const isLeader = t.leaderPlayerId === player.id;
  return {
    title: `${player.name} — ${count} settler${count === 1 ? '' : 's'}`,
    tag: def?.name || territoryId,
    desc:
      sheltered > 0
        ? `${count - sheltered} exposed, ${sheltered} sheltered in Hillforts.`
        : isLeader
          ? `${player.name} leads this territory.`
          : t.leaderPlayerId
            ? `Present here (led by ${view.players.find((p) => p.id === t.leaderPlayerId)?.name || 'another player'}).`
            : 'Tied for control — no Leader.',
  };
}

function buildTerritoryTooltip(territoryId, view) {
  const t = view?.territories?.[territoryId];
  if (!t) return null;
  const def = getTerritoryDef(t.defId);
  const adv = def?.homesteadCardId ? getCardDef(def.homesteadCardId) : null;
  const leader = t.leaderPlayerId ? view.players.find((p) => p.id === t.leaderPlayerId) : null;

  const features = [];
  if (t.hasHearth) features.push('★ First Hearth');
  if (t.hillforts > 0) features.push(`${t.hillforts} Hillfort${t.hillforts > 1 ? 's' : ''}`);
  if (t.groves > 0) features.push(`${t.groves} Sacred Grove${t.groves > 1 ? 's' : ''}`);
  if (t.hasJuhannus) features.push('✦ Grove Truce');

  const settlers = view.players
    .map((p) => ({ p, cnt: (t.settlers && t.settlers[p.color]) || 0 }))
    .filter((x) => x.cnt > 0);

  const settlerHtml = settlers
    .map(
      (x) =>
        `<span class="tip-chip"><span class="color-dot" style="background:${COLOR_META[x.p.color]?.hex || '#ccc'}"></span>${esc(x.p.name)} ${x.cnt}</span>`
    )
    .join('');

  const specialLine =
    def?.territoryEffect === 'FELLS_TOLL'
      ? 'Toll: moving in costs 1 settler or 1 Village card.'
      : def?.territoryEffect === 'NO_HILLFORT'
        ? 'No Hillfort or First Hearth can be built here.'
        : def?.territoryEffect === 'RIVER_OF_TUONELA'
          ? 'When turn order flips, each player here removes 1 settler & draws 1 Rune Song.'
          : '';

  const advCleanText = adv ? adv.text.replace(/^(Summer|Knot):\s*/i, '') : '';
  const homesteadHtml = adv
    ? `<div class="tip-homestead"><strong>Homestead (${esc(timingLabel(adv.timing))}):</strong> ${esc(advCleanText)}</div>`
    : '';

  return {
    title: def?.name || t.id,
    tag: def?.terrain || undefined,
    desc: specialLine || (leader ? `Leader: ${leader.name}` : settlers.length ? 'Leader: None (tied)' : 'Unoccupied territory'),
    metaHtml: `
      ${specialLine ? `<div class="tip-row">${leader ? `Leader: <strong>${esc(leader.name)}</strong>` : settlers.length ? 'Leader: None (tied)' : 'Unoccupied'}</div>` : ''}
      ${features.length ? `<div class="tip-row">${esc(features.join(' · '))}</div>` : ''}
      ${settlerHtml ? `<div class="tip-chips">${settlerHtml}</div>` : ''}
      ${homesteadHtml}
    `,
    foot: 'Hold for full details',
    accent: t.hasHearth ? 'gold' : 'teal',
    sidePlacement: true,
  };
}

function buildCardTooltip(cardId) {
  const def = getCardDef(cardId);
  if (!def) return null;
  const desc =
    def.summerText && def.knotText
      ? `Summer: ${def.summerText}`
      : def.text.replace(/^(Summer|Knot):\s*/i, '');
  const meta =
    def.summerText && def.knotText
      ? `Knot: ${def.knotText}`
      : `${cardTypeLabel(def.type)} · ${timingLabel(def.timing)}`;

  return {
    title: def.name,
    tag: timingLabel(def.timing),
    desc,
    meta,
    accent: cardAccent(def.type),
  };
}

function buildTimingTooltip(timing) {
  if (timing === CARD_TIMING.SUMMER) {
    return {
      title: 'Summer Timing (☀)',
      desc: 'Played as your main action on your Summer turn.',
      accent: 'gold',
    };
  }
  if (timing === CARD_TIMING.KNOT) {
    return {
      title: 'Knot Timing (⌘)',
      desc: 'Reactive card — prompts automatically when its trigger occurs.',
      accent: 'song',
    };
  }
  return {
    title: 'Dual Timing (☀/⌘)',
    desc: 'Play on your turn for its Summer effect, or react when its Knot trigger occurs.',
    accent: 'gold',
  };
}

function buildRoomTooltip(uiState) {
  const code = uiState?.onlineRoom?.code || uiState?.onlineCode || '';
  const status = uiState?.onlineStatus || 'closed';
  const watchers = uiState?.onlineRoom?.spectators || [];
  return {
    title: `Online Room ${code}`,
    tag: status,
    desc: 'Click to copy the invite link to share with friends.',
    meta: watchers.length ? `Watching: ${watchers.join(', ')}` : undefined,
    accent: 'teal',
  };
}

function resolveTooltipTarget(el) {
  if (!el || !el.closest) return null;
  if (el.closest('#tooltip-host') || el.closest('#help-host')) return null;

  // 1. Specific map sub-elements inside a territory hex
  const badge = el.closest('[data-tip-badge]');
  if (badge && badge.closest('[data-territory-id]')) {
    return { kind: 'TERRITORY_BADGE', el: badge };
  }
  const leader = el.closest('[data-tip-leader]');
  if (leader && leader.closest('[data-territory-id]')) {
    return { kind: 'TERRITORY_LEADER', el: leader };
  }
  const settler = el.closest('[data-tip-settler]');
  if (settler && settler.closest('[data-territory-id]')) {
    return { kind: 'TERRITORY_SETTLER', el: settler };
  }
  const territory = el.closest('[data-territory-id]');
  if (territory) {
    return { kind: 'TERRITORY', el: territory };
  }
  const explore = el.closest('[data-explore-q]');
  if (explore) {
    return { kind: 'EXPLORE', el: explore };
  }

  // 2. Player pill sub-elements (goal icons & status icons) before the whole pill
  const goal = el.closest('[data-tip-goal]');
  if (goal) {
    return { kind: 'GOAL', el: goal };
  }
  const pIcon = el.closest('[data-tip-icon]');
  if (pIcon) {
    return { kind: 'PLAYER_ICON', el: pIcon };
  }
  const playerPill = el.closest('[data-inspect-player]');
  if (playerPill) {
    return { kind: 'PLAYER_PILL', el: playerPill };
  }

  // 3. Cards (hand chips & help-card buttons; skip full-text draft cards to avoid obscuring modal grid)
  const helpCard = el.closest('[data-help-card]');
  if (helpCard) {
    return { kind: 'CARD', el: helpCard, cardId: helpCard.getAttribute('data-help-card') };
  }
  const handCard = el.closest('[data-card-id]');
  if (handCard) {
    return { kind: 'CARD', el: handCard, cardId: handCard.getAttribute('data-card-id') };
  }

  // 4. Timing badge outside card chips (e.g., in card inspector or draft)
  const timing = el.closest('[data-tip-timing]');
  if (timing) {
    return { kind: 'TIMING', el: timing };
  }

  // 5. Room invite badge
  const room = el.closest('[data-action="copy-room"]');
  if (room) {
    return { kind: 'ROOM', el: room };
  }

  // 6. Named help topics (HUD badges, buttons, reserve, verses, feud actions, zoom)
  const helpEl = el.closest('[data-help]');
  if (helpEl) {
    return { kind: 'HELP', el: helpEl };
  }

  return null;
}

function buildTooltipData(target, view, uiState) {
  switch (target.kind) {
    case 'TERRITORY_BADGE': {
      const tid = target.el.closest('[data-territory-id]')?.getAttribute('data-territory-id');
      return buildTerritoryBadgeTooltip(target.el.getAttribute('data-tip-badge'), tid, view);
    }
    case 'TERRITORY_LEADER': {
      const tid = target.el.closest('[data-territory-id]')?.getAttribute('data-territory-id');
      return buildTerritoryLeaderTooltip(tid, view);
    }
    case 'TERRITORY_SETTLER': {
      const tid = target.el.closest('[data-territory-id]')?.getAttribute('data-territory-id');
      return buildTerritorySettlerTooltip(tid, target.el.getAttribute('data-tip-settler'), view);
    }
    case 'TERRITORY':
      return buildTerritoryTooltip(target.el.getAttribute('data-territory-id'), view);
    case 'EXPLORE':
      return {
        title: 'Explore Territory',
        desc: 'Place a new territory tile here (adjacent to 2+ tiles) and deploy 1 settler (never starts a feud).',
        accent: 'teal',
      };
    case 'GOAL': {
      const pid =
        target.el.getAttribute('data-tip-player') ||
        target.el.closest('[data-inspect-player]')?.getAttribute('data-inspect-player');
      return buildGoalTooltip(target.el.getAttribute('data-tip-goal'), pid, view);
    }
    case 'PLAYER_ICON': {
      const pid =
        target.el.getAttribute('data-tip-player') ||
        target.el.closest('[data-inspect-player]')?.getAttribute('data-inspect-player');
      return buildPlayerIconTooltip(target.el.getAttribute('data-tip-icon'), pid, view);
    }
    case 'PLAYER_PILL':
      return buildPlayerPillTooltip(target.el.getAttribute('data-inspect-player'), view);
    case 'CARD':
      return buildCardTooltip(target.cardId);
    case 'TIMING':
      return buildTimingTooltip(target.el.getAttribute('data-tip-timing'));
    case 'ROOM':
      return buildRoomTooltip(uiState);
    case 'HELP':
      return buildHelpTopicTooltip(target.el.getAttribute('data-help'), view, uiState);
    default:
      return null;
  }
}

/**
 * Installs delegated mouse hover & keyboard focus tooltips into `hostEl`.
 * Returns `{ hide }` so callers can dismiss on modal/state changes.
 */
export function installHoverTooltips(hostEl, { getView, getUiState, isBlocked = () => false }) {
  if (!hostEl) return { hide() {} };

  let currentEl = null;
  let showTimer = null;
  let isVisible = false;
  let lastHiddenAt = 0;
  let stashedTitles = [];

  const restoreTitles = () => {
    for (const [el, title] of stashedTitles) {
      if (el.isConnected && !el.hasAttribute('title')) {
        el.setAttribute('title', title);
      }
    }
    stashedTitles = [];
  };

  const suppressNativeTitles = (el) => {
    restoreTitles();
    let cur = el;
    while (cur && cur !== document.body && cur.nodeType === 1) {
      if (cur.hasAttribute('title')) {
        stashedTitles.push([cur, cur.getAttribute('title')]);
        cur.removeAttribute('title');
      }
      cur = cur.parentElement;
    }
  };

  const clearTimer = () => {
    if (showTimer !== null) {
      clearTimeout(showTimer);
      showTimer = null;
    }
  };

  const hide = () => {
    clearTimer();
    restoreTitles();
    if (isVisible) {
      lastHiddenAt = Date.now();
    }
    isVisible = false;
    currentEl = null;
    hostEl.classList.remove('is-visible');
    hostEl.setAttribute('aria-hidden', 'true');
  };

  const renderAndPosition = (target) => {
    if (!target?.el?.isConnected || isBlocked()) {
      hide();
      return;
    }
    const data = buildTooltipData(target, getView(), getUiState());
    if (!data) {
      hide();
      return;
    }

    const accentCls = data.accent ? ` accent-${data.accent}` : '';
    hostEl.innerHTML = `
      <div class="tooltip-card${accentCls}" data-testid="hover-tooltip">
        <div class="tooltip-head">
          <span class="tooltip-title">${esc(data.title)}</span>
          ${data.tag ? `<span class="tooltip-tag">${esc(data.tag)}</span>` : ''}
        </div>
        ${data.desc ? `<p class="tooltip-desc">${esc(data.desc)}</p>` : ''}
        ${data.meta ? `<div class="tooltip-meta">${esc(data.meta)}</div>` : ''}
        ${data.metaHtml || ''}
        ${data.foot ? `<div class="tooltip-foot">${esc(data.foot)}</div>` : ''}
      </div>`;

    // Measure off-placement before making visible
    hostEl.style.left = '0px';
    hostEl.style.top = '0px';
    hostEl.dataset.placement = 'bottom';

    const rect = target.el.getBoundingClientRect();
    const tipRect = hostEl.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const tipW = tipRect.width || 240;
    const tipH = tipRect.height || 80;

    let left;
    let top;
    let placement;

    if (data.sidePlacement && rect.width > 80) {
      // Place beside large map hex tiles so the hex itself stays completely unobstructed
      const spaceRight = vw - rect.right - VIEWPORT_MARGIN;
      const spaceLeft = rect.left - VIEWPORT_MARGIN;
      if (spaceRight >= tipW + ANCHOR_GAP) {
        left = rect.right + ANCHOR_GAP;
        top = rect.top + (rect.height - tipH) / 2;
        placement = 'right';
      } else if (spaceLeft >= tipW + ANCHOR_GAP) {
        left = rect.left - tipW - ANCHOR_GAP;
        top = rect.top + (rect.height - tipH) / 2;
        placement = 'left';
      } else {
        left = rect.left + (rect.width - tipW) / 2;
        const spaceBelow = vh - rect.bottom - VIEWPORT_MARGIN;
        if (spaceBelow >= tipH + ANCHOR_GAP) {
          top = rect.bottom + ANCHOR_GAP;
          placement = 'bottom';
        } else {
          top = rect.top - tipH - ANCHOR_GAP;
          placement = 'top';
        }
      }
      top = Math.max(VIEWPORT_MARGIN, Math.min(vh - tipH - VIEWPORT_MARGIN, top));
      left = Math.max(VIEWPORT_MARGIN, Math.min(vw - tipW - VIEWPORT_MARGIN, left));
    } else {
      const spaceAbove = rect.top - VIEWPORT_MARGIN;
      const spaceBelow = vh - rect.bottom - VIEWPORT_MARGIN;
      const preferBelow = rect.top < vh * 0.45;

      if ((preferBelow && spaceBelow >= tipH + ANCHOR_GAP) || spaceAbove < tipH + ANCHOR_GAP) {
        top = rect.bottom + ANCHOR_GAP;
        placement = 'bottom';
      } else {
        top = rect.top - tipH - ANCHOR_GAP;
        placement = 'top';
      }

      left = rect.left + (rect.width - tipW) / 2;
      left = Math.max(VIEWPORT_MARGIN, Math.min(vw - tipW - VIEWPORT_MARGIN, left));
      top = Math.max(VIEWPORT_MARGIN, Math.min(vh - tipH - VIEWPORT_MARGIN, top));
    }

    hostEl.style.left = `${Math.round(left)}px`;
    hostEl.style.top = `${Math.round(top)}px`;
    hostEl.dataset.placement = placement;

    // Position the subtle arrow caret toward the anchor center (for top/bottom placements)
    const arrowX = Math.max(14, Math.min(tipW - 14, rect.left + rect.width / 2 - left));
    hostEl.style.setProperty('--arrow-x', `${Math.round(arrowX)}px`);

    hostEl.setAttribute('aria-hidden', 'false');
    hostEl.classList.add('is-visible');
    isVisible = true;
  };

  const scheduleShow = (target, immediate = false) => {
    clearTimer();
    currentEl = target.el;
    suppressNativeTitles(target.el);
    const warm = isVisible || Date.now() - lastHiddenAt < WARM_WINDOW_MS;
    const delay = immediate ? 0 : warm ? WARM_DELAY_MS : SHOW_DELAY_MS;
    if (delay === 0) {
      renderAndPosition(target);
    } else {
      showTimer = setTimeout(() => {
        showTimer = null;
        if (currentEl === target.el) {
          renderAndPosition(target);
        }
      }, delay);
    }
  };

  document.addEventListener(
    'pointerover',
    (e) => {
      if (e.pointerType !== 'mouse') return;
      if (e.buttons !== 0 || isBlocked()) {
        hide();
        return;
      }
      const target = resolveTooltipTarget(e.target);
      if (!target) {
        if (currentEl) hide();
        return;
      }
      if (target.el === currentEl) return;
      scheduleShow(target);
    },
    { passive: true }
  );

  document.addEventListener(
    'pointerout',
    (e) => {
      if (e.pointerType !== 'mouse' || !currentEl) return;
      const related = e.relatedTarget;
      if (related && currentEl.contains(related)) return;
      const nextTarget = related ? resolveTooltipTarget(related) : null;
      if (!nextTarget) {
        hide();
      }
    },
    { passive: true }
  );

  // Keyboard accessibility: show tooltip on :focus-visible
  document.addEventListener('focusin', (e) => {
    if (isBlocked()) return;
    const el = e.target;
    if (!el || !el.matches?.(':focus-visible')) return;
    const target = resolveTooltipTarget(el);
    if (target) scheduleShow(target, true);
  });

  document.addEventListener('focusout', () => {
    if (isVisible) hide();
  });

  // Hide immediately on any click/press/drag/wheel/scroll/Escape/blur
  document.addEventListener('pointerdown', hide, { passive: true, capture: true });
  document.addEventListener('wheel', hide, { passive: true });
  document.addEventListener('scroll', hide, { passive: true, capture: true });
  window.addEventListener('blur', hide);
  window.addEventListener('resize', hide);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hide();
  });

  const sync = () => {
    if (isBlocked() || (currentEl && !currentEl.isConnected)) {
      hide();
    }
  };

  return { hide, sync };
}
