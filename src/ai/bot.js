/**
 * Heuristic AI Opponent for Finnish (2–4 players).
 *
 * Anti-cheat guarantee:
 * - Consumes EXCLUSIVELY the redacted `PlayerView` produced by `getPlayerView(state, botId)`.
 * - Emits standard plain JSON engine actions `{ type, payload }`.
 * - Fully deterministic (zero Math.random() calls).
 */

import { CARD_TYPE, bestCard, cardAiValue, getCardDef, worstCard } from '../data/cards.js';
import { getTerritoryDef } from '../data/territories.js';

const HIGH_PRIORITY_COUNTERS = new Set([
  'action.muster',
  'action.slash_and_burn',
  'action.hallow_grove',
  'action.into_the_wild',
  'action.sword_bearer',
  'action.build_hillfort',
  'action.wedding_guests',
  'action.talkoot',
  'action.new_settlers',
  'epic.louhis_plague',
  'epic.the_sampo',
  'epic.the_copper_boat',
  'epic.vainamoinens_return',
  'epic.louhi_of_the_north',
  'epic.mielikkis_blessing',
  'epic.vainamoinens_kantele',
  'epic.the_great_oak',
  'epic.tapios_grove',
  'epic.sampsa_sows_the_land',
  'advantage.open_fields',
  'advantage.foggy_lake',
]);

/**
 * Given a redacted `PlayerView` where `view.legal.isMyTurn === true`, returns a legal `{ type, payload }`.
 */
export function chooseBotAction(view) {
  if (!view || !view.pending || view.pending.playerId !== view.viewerId) {
    throw new Error('chooseBotAction called when it is not the bot’s turn.');
  }

  const me = view.players.find((p) => p.id === view.viewerId);
  const kind = view.pending.kind;

  switch (kind) {
    case 'SETUP_CAPITAL':
      return chooseSetupCapital(view, me);
    case 'SETUP_CLAN':
      return chooseSetupClan(view, me);
    case 'DRAFT':
      return chooseDraftPick(view, me);
    case 'SEASON_TURN':
      return chooseSeasonTurn(view, me);
    case 'CLASH_SHELTER':
      return chooseClashShelter(view, me);
    case 'CLASH_MANEUVER':
      return chooseClashManeuver(view, me);
    case 'ATTACK_RESPONSE':
      return chooseAttackResponse(view, me);
    case 'REACTION':
      return chooseReaction(view, me);
    case 'CHOICE':
      return choosePendingChoice(view, me);
    default:
      throw new Error(`Bot cannot act in pending state: ${kind}`);
  }
}

// ---------------------------------------------------------------------------
// Helpers reading strictly from redacted PlayerView
// ---------------------------------------------------------------------------

function territoriesList(view) {
  return Object.values(view.territories).sort((a, b) => a.id.localeCompare(b.id));
}

function clansOf(territory, color) {
  return (territory.clans && territory.clans[color]) || 0;
}

function oppClansIn(territory, myColor) {
  let sum = 0;
  for (const [c, cnt] of Object.entries(territory.clans || {})) {
    if (c !== myColor && cnt > 0) sum += cnt;
  }
  return sum;
}

function getThreatColors(view, myId) {
  const threats = new Set();
  for (const p of view.players) {
    if (p.id === myId) continue;
    const d = p.progress.deeds || 0;
    if (
      p.hasPretender ||
      p.progress.meetsAny ||
      p.progress.land + d >= p.progress.threshold - 1 ||
      p.progress.leadership + d >= p.progress.threshold - 1 ||
      p.progress.religion + d >= p.progress.threshold - 2
    ) {
      threats.add(p.color);
    }
  }
  return threats;
}

/**
 * Opponents within 2 of Religion (counting their Deeds). Sanctuaries count for everyone present,
 * so the only way to stop Religion is to push these players out of Sanctuary territories.
 */
function getReligionRivals(view, myId) {
  const rivals = new Map(); // color -> how many Sanctuaries short of Religion (after Deeds)
  for (const p of view.players) {
    if (p.id === myId) continue;
    const short = p.progress.threshold - p.progress.religion - (p.progress.deeds || 0);
    if (short <= 2) rivals.set(p.color, short);
  }
  return rivals;
}

function spareClans(t, myColor) {
  const mine = clansOf(t, myColor);
  if (mine <= 1) return mine;
  return t.chieftainColor === myColor || oppClansIn(t, myColor) === 0 ? mine - 1 : mine;
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

function chooseSetupCapital(view) {
  const valid = view.legal.validTerritories || [];
  // Prefer territory with high adjacency and useful Advantage (Rapids, Forest, Hills, Rock Paintings)
  const preferred = ['territory.rapids', 'territory.spruce_wood', 'territory.open_fields', 'territory.birch_hill'];
  const ranked = [...valid].sort((a, b) => {
    const ta = view.territories[a];
    const tb = view.territories[b];
    const pa = preferred.includes(ta.defId) ? 1 : 0;
    const pb = preferred.includes(tb.defId) ? 1 : 0;
    return tb.adjacent.length - ta.adjacent.length || pb - pa || a.localeCompare(b);
  });
  return { type: 'SETUP_CAPITAL', payload: { territoryId: ranked[0] } };
}

function chooseSetupClan(view, me) {
  const all = territoriesList(view);
  // Spread onto Capital first if empty or uncontested, else spread to new territories for Land + Sanctuary
  const scored = all.map((t) => {
    const mine = clansOf(t, me.color);
    const opp = oppClansIn(t, me.color);
    let score = 0;
    if (mine === 0) score += 40; // expand presence
    if (t.hasCapital && mine === 0) score += 25;
    if (t.sanctuaries > 0 && mine === 0) score += 20;
    if (opp === 0) score += 15;
    if (t.defId === 'territory.fells') score -= 5;
    return { id: t.id, score };
  });
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return { type: 'SETUP_CLAN', payload: { territoryId: scored[0].id } };
}

// ---------------------------------------------------------------------------
// Action Card Draft
// ---------------------------------------------------------------------------

function chooseDraftPick(view, me) {
  const pack = view.draft.myPack || [];
  const keepCount = view.draft.keepCount;
  const threats = getThreatColors(view, me.id);
  const present = territoriesList(view).filter((t) => clansOf(t, me.color) > 0);
  const hasCitadel = present.some((t) => t.totalCitadels > 0);
  const hasSanctuary = present.some((t) => t.sanctuaries > 0);
  const canMove = present.some((t) => clansOf(t, me.color) >= 2 && t.adjacent.length > 0);

  const scored = pack.map((cid, idx) => {
    let score = cardAiValue(cid);
    if (cid === 'action.hallow_grove' && view.sanctuariesRemaining > 0) score += 14;
    if (cid === 'action.into_the_wild' && view.unexploredCount > 0 && me.clanReserve > 0) {
      score += me.progress.land < me.progress.threshold ? 12 : 4;
    }
    if (cid === 'action.new_settlers' && me.clanReserve >= 2) score += 10;
    if (cid === 'action.talkoot') score += hasCitadel && me.clanReserve > 0 ? 12 : -25;
    if (cid === 'action.juhannus') score += hasSanctuary && me.clanReserve > 0 ? 4 : -20;
    if (cid === 'action.binding_spell') score += threats.size > 0 ? 16 : 2;
    if ((cid === 'action.muster' || cid === 'action.slash_and_burn') && canMove) {
      score += threats.size > 0 ? 14 : 8;
    }
    if (cid === 'action.build_hillfort' && view.citadelsRemaining > 0) score += 8;
    if (cid === 'action.sage' && view.draft.step === 0) score -= 4;
    if (cid === 'action.kantele_player') score += 10;
    return { cid, idx, score };
  });

  scored.sort((a, b) => b.score - a.score || a.cid.localeCompare(b.cid));
  const picked = scored.slice(0, keepCount).map((x) => x.cid);
  return { type: 'DRAFT_PICK', payload: { cardIds: picked } };
}

// ---------------------------------------------------------------------------
// Season Turn
// ---------------------------------------------------------------------------

function chooseSeasonTurn(view, me) {
  const legal = view.legal;
  const threats = getThreatColors(view, me.id);
  const anyOppPretender = view.players.some((p) => p.id !== me.id && p.hasPretender);

  // 1. Claim Pretender token as soon as we qualify (especially if we can win!)
  if (legal.canClaimPretender) {
    return { type: 'CLAIM_PRETENDER', payload: {} };
  }

  // 2. If we already hold a Pretender token, currently satisfy victory, and are winning the tiebreak, consider passing!
  if (me.hasPretender && me.progress.meetsAny && legal.canPass) {
    const oppBestMet = Math.max(
      0,
      ...view.players
        .filter((p) => p.id !== me.id && p.hasPretender)
        .map((p) => p.progress.metCount)
    );
    const winningNow =
      me.progress.metCount > oppBestMet || (me.progress.metCount === oppBestMet && me.isBrenn);
    if (winningNow && !anyOppPretender) {
      // Only pass if we don't urgently need to defend
      return { type: 'PASS', payload: {} };
    }
  }

  // 3. Evaluate every playable Season card with concrete targets
  const candidates = [];
  for (const cid of legal.playableSeasonCards || []) {
    const plan = planSeasonCard(view, me, cid, threats);
    if (plan && plan.score > 0) {
      candidates.push(plan);
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.cardId.localeCompare(b.cardId));

  if (candidates.length > 0) {
    return {
      type: 'PLAY_CARD',
      payload: { cardId: candidates[0].cardId, ...candidates[0].payload },
    };
  }

  // 4. Pass if allowed
  if (legal.canPass) {
    return { type: 'PASS', payload: {} };
  }

  // 5. Forced to play as opening Brenn: play lowest-value legal Season card
  const fallbackCid = [...(legal.playableSeasonCards || [])].sort(
    (a, b) => cardAiValue(a) - cardAiValue(b) || a.localeCompare(b)
  )[0];
  if (fallbackCid) {
    const plan = planSeasonCard(view, me, fallbackCid, threats);
    return {
      type: 'PLAY_CARD',
      payload: { cardId: fallbackCid, ...(plan ? plan.payload : {}) },
    };
  }

  return { type: 'PASS', payload: {} };
}

function planSeasonCard(view, me, cardId, threats) {
  const all = territoriesList(view);
  const present = all.filter((t) => clansOf(t, me.color) > 0);
  const myColor = me.color;
  const reserve = me.clanReserve;
  const wantLand = me.progress.land < me.progress.threshold;
  const wantReligion = me.progress.religion < me.progress.threshold;

  const hasThreatIn = (t) =>
    Object.entries(t.clans || {}).some(([c, cnt]) => cnt > 0 && threats.has(c));
  const religionRivals = getReligionRivals(view, me.id);
  // Which victory condition are we closest to? Bots lean into that one instead of always building Sanctuaries.
  const shortOf = {
    land: me.progress.threshold - me.progress.land,
    leadership: me.progress.threshold - me.progress.leadership,
    religion: me.progress.threshold - me.progress.religion,
  };
  const focus = Object.keys(shortOf).sort((a, b) => shortOf[a] - shortOf[b] || (a === 'religion' ? 1 : b === 'religion' ? -1 : 0))[0];
  // Bonus for contesting a Sanctuary territory that a Religion rival could be pushed out of.
  const religionDenial = (t, force) => {
    if (!t.sanctuaries) return 0;
    let v = 0;
    for (const [c, cnt] of Object.entries(t.clans || {})) {
      if (c !== myColor && cnt > 0 && religionRivals.has(c) && force >= cnt) {
        v += (religionRivals.get(c) <= 1 ? 50 : 20) + t.sanctuaries * 10;
      }
    }
    return v;
  };

  switch (cardId) {
    case 'action.hallow_grove': {
      if (present.length === 0) return { cardId, score: 45, payload: {} };
      if (view.sanctuariesRemaining === 0) return { cardId, score: 55, payload: { territoryId: present[0].id } };
      // A Sanctuary counts toward Religion for EVERY player present there, so weigh what it gives
      // opponents (especially ones already close to Religion) against what it gives us.
      const opponents = view.players.filter((p) => p.id !== me.id);
      const placeValue = (t) => {
        let v = t.chieftainColor === myColor ? 6 : 0;
        if (t.totalCitadels > 0) v += 2;
        for (const opp of opponents) {
          if (clansOf(t, opp.color) === 0) continue;
          const oppShort = opp.progress.threshold - opp.progress.religion;
          v -= oppShort <= 2 ? 14 : oppShort <= 3 ? 8 : 4;
          if (threats.has(opp.color)) v -= 6;
        }
        return v;
      };
      const best = [...present].sort((a, b) => placeValue(b) - placeValue(a) || a.id.localeCompare(b.id))[0];
      const myShort = me.progress.threshold - me.progress.religion;
      // Chase Religion harder the closer we are; otherwise the card is mostly an Epic Tale draw.
      let score = wantReligion ? 60 + Math.max(0, 5 - myShort) * 8 : 50;
      if (focus !== 'religion' && myShort >= 3) score -= 12;
      score += placeValue(best);
      // Don't hand a Sanctuary to an opponent who is already close to Religion: hold the card instead.
      const feedsRival = opponents.some(
        (opp) => clansOf(best, opp.color) > 0 && opp.progress.threshold - opp.progress.religion - (opp.progress.deeds || 0) <= 3
      );
      if (feedsRival && myShort > 1) score = 0;
      // Only race for Religion when we're in the race. Building while behind just stacks Sanctuaries the
      // leader can't be pushed off of, and Religion ends up winning almost every game. In a 2-player game
      // we must be level or ahead; with more players, within 1 of the leader. Close to winning, always build.
      const rivalBest = Math.max(0, ...opponents.map((p) => p.progress.religion));
      const slack = view.players.length === 2 ? 0 : 1;
      if (myShort > 2 && me.progress.religion + slack < rivalBest) score = 0;
      return { cardId, score, payload: { territoryId: best.id } };
    }

    case 'action.kantele_player':
      return { cardId, score: 78, payload: {} };

    case 'action.into_the_wild': {
      if (view.unexploredCount === 0 || reserve === 0) return { cardId, score: 0, payload: {} };
      const hexes = view.validExploreHexes || [];
      if (hexes.length === 0) return { cardId, score: 0, payload: {} };
      // Pick hex adjacent to our territories if possible
      const bestHex = hexes[0];
      return {
        cardId,
        score: (wantLand ? 92 : 70) + (focus === 'land' ? 8 : 0),
        payload: { exploreHex: { q: bestHex.q, r: bestHex.r } },
      };
    }

    case 'action.new_settlers': {
      if (reserve === 0 || present.length === 0) return { cardId, score: 0, payload: {} };
      const scored = present.map((t) => {
        let s = 10;
        if (t.hasCapital && t.chieftainColor !== myColor) s += 35;
        if (t.sanctuaries > 0 && clansOf(t, myColor) === 1) s += 20;
        if (oppClansIn(t, myColor) > 0 && t.chieftainColor !== myColor) s += 22;
        if (hasThreatIn(t)) s += 18;
        s -= clansOf(t, myColor) * 2;
        return { id: t.id, s };
      });
      scored.sort((a, b) => b.s - a.s || a.id.localeCompare(b.id));
      const ids =
        scored.length >= 2 && reserve >= 2 ? [scored[0].id, scored[1].id] : [scored[0].id];
      return { cardId, score: 82 + (reserve >= 2 ? 6 : 0), payload: { territoryIds: ids } };
    }

    case 'action.build_hillfort': {
      const valid = present.filter((t) => getTerritoryDef(t.defId)?.canBuildCitadel);
      if (view.citadelsRemaining === 0 || valid.length === 0) return { cardId, score: 0, payload: {} };
      const best = [...valid].sort((a, b) => {
        const advA = getTerritoryDef(a.defId)?.advantageCardId;
        const advB = getTerritoryDef(b.defId)?.advantageCardId;
        const freeA = advA && !view.playedAdvantages.includes(advA) && !me.hand.includes(advA) ? 25 : 0;
        const freeB = advB && !view.playedAdvantages.includes(advB) && !me.hand.includes(advB) ? 25 : 0;
        const sa = freeA + (a.citadels === 0 ? 12 : 0) + a.sanctuaries * 5;
        const sb = freeB + (b.citadels === 0 ? 12 : 0) + b.sanctuaries * 5;
        return sb - sa || a.id.localeCompare(b.id);
      })[0];
      return { cardId, score: 76, payload: { territoryId: best.id } };
    }

    case 'action.talkoot': {
      const gain = Math.min(
        reserve,
        present.reduce((acc, t) => acc + t.totalCitadels, 0)
      );
      if (gain <= 0) return { cardId, score: 0, payload: {} };
      return { cardId, score: 62 + gain * 12, payload: {} };
    }

    case 'action.juhannus': {
      const valid = present.filter((t) => t.sanctuaries > 0);
      if (reserve === 0 || valid.length === 0) return { cardId, score: 0, payload: {} };
      const best = [...valid].sort((a, b) => b.sanctuaries - a.sanctuaries || a.id.localeCompare(b.id))[0];
      return { cardId, score: 68, payload: { territoryId: best.id } };
    }

    case 'action.wedding_guests': {
      if (reserve === 0 || present.length === 0) return { cardId, score: 0, payload: {} };
      let best = null;
      for (const t of present) {
        const oppEntry = Object.entries(t.clans || {})
          .filter(([c, cnt]) => c !== myColor && cnt >= 2)
          .sort((a, b) => (threats.has(b[0]) ? 100 : 0) + b[1] - ((threats.has(a[0]) ? 100 : 0) + a[1]))[0];
        const s = oppEntry
          ? 85 + (threats.has(oppEntry[0]) ? 15 : 0) + (t.hasCapital ? 10 : 0)
          : 58;
        if (!best || s > best.score) {
          best = {
            score: s,
            payload: oppEntry
              ? { territoryId: t.id, mode: 'REPLACE', targetColor: oppEntry[0] }
              : { territoryId: t.id, mode: 'PLACE' },
          };
        }
      }
      return best ? { cardId, score: best.score, payload: best.payload } : { cardId, score: 0, payload: {} };
    }

    case 'action.muster': {
      let best = null;
      for (const dest of all) {
        const feeders = dest.adjacent
          .map((id) => view.territories[id])
          .filter((a) => a && spareClans(a, myColor) > 0);
        if (feeders.length === 0) continue;
        const incoming = feeders.reduce((acc, f) => acc + spareClans(f, myColor), 0);
        const opp = oppClansIn(dest, myColor);
        const alreadyThere = clansOf(dest, myColor);
        let s = 35;
        if (alreadyThere === 0 && wantLand) s += 38;
        if (alreadyThere === 0 && dest.sanctuaries > 0 && wantReligion) s += dest.sanctuaries * 20;
        if (hasThreatIn(dest) && incoming + alreadyThere >= opp) s += 35;
        s += religionDenial(dest, incoming + alreadyThere);
        if (dest.hasCapital && dest.chieftainColor !== myColor && incoming + alreadyThere > opp) s += 25;
        if (opp > incoming + alreadyThere + 1) s -= 40;
        if (dest.defId === 'territory.fells') s -= 15;
        if (!best || s > best.score) {
          best = {
            score: s,
            payload: {
              toTerritoryId: dest.id,
              moves: feeders.map((f) => ({ fromTerritoryId: f.id, amount: spareClans(f, myColor) })),
            },
          };
        }
      }
      return best && best.score > 20 ? { cardId, score: best.score, payload: best.payload } : { cardId, score: 0, payload: {} };
    }

    case 'action.slash_and_burn': {
      // Slash and Burn may split clans across several adjacent territories, so spread one clan into each
      // useful empty neighbour (Land) and send any surplus to the best remaining target.
      const scoreDest = (t, sp) =>
        (clansOf(t, myColor) === 0 ? (wantLand ? 45 : 25) : 0) +
        (t.sanctuaries > 0 && clansOf(t, myColor) === 0 && wantReligion ? t.sanctuaries * 14 : 0) +
        (hasThreatIn(t) && sp >= oppClansIn(t, myColor) ? 25 : 0) -
        (oppClansIn(t, myColor) > sp ? 35 : 0) -
        (t.defId === 'territory.fells' ? 15 : 0);
      let best = null;
      for (const src of present) {
        const sp = spareClans(src, myColor);
        if (sp <= 0 || src.adjacent.length === 0) continue;
        const adj = src.adjacent
          .map((id) => view.territories[id])
          .filter(Boolean)
          .map((t) => ({ t, v: scoreDest(t, sp) }))
          .sort((x, y) => y.v - x.v || x.t.id.localeCompare(y.t.id));
        if (adj.length === 0 || adj[0].v <= 0) continue;
        const moves = [];
        let left = sp;
        let s = 35;
        for (const { t, v } of adj) {
          if (left <= 0) break;
          const fresh = clansOf(t, myColor) === 0 && oppClansIn(t, myColor) <= 1 && v > 0;
          if (!fresh) continue;
          moves.push({ toTerritoryId: t.id, amount: 1 });
          left -= 1;
          s += moves.length === 1 ? 36 : wantLand ? 22 : 8;
          if (t.sanctuaries > 0 && wantReligion) s += t.sanctuaries * 14;
        }
        if (left > 0) {
          const top = adj[0];
          const existing = moves.find((m) => m.toTerritoryId === top.t.id);
          if (existing) existing.amount += left;
          else moves.push({ toTerritoryId: top.t.id, amount: left });
          if (moves.length === 1) {
            if (clansOf(top.t, myColor) === 0) s += 36;
            if (hasThreatIn(top.t) && sp >= oppClansIn(top.t, myColor)) s += 28;
            if (oppClansIn(top.t, myColor) > sp + 1) s -= 40;
          }
        }
        if (!best || s > best.score) {
          best = { score: s, payload: { fromTerritoryId: src.id, moves } };
        }
      }
      return best && best.score > 20 ? { cardId, score: best.score, payload: best.payload } : { cardId, score: 0, payload: {} };
    }

    case 'action.ski_runner': {
      let best = null;
      for (const src of present) {
        if (clansOf(src, myColor) < 2) continue;
        for (const adjId of src.adjacent) {
          const dest = view.territories[adjId];
          if (!dest) continue;
          let s = 40;
          if (clansOf(dest, myColor) === 0) s += 42;
          if (dest.sanctuaries > 0 && clansOf(dest, myColor) === 0) s += dest.sanctuaries * 22;
          if (dest.defId === 'territory.fells') s -= 20;
          if (!best || s > best.score) {
            best = { score: s, payload: { fromTerritoryId: src.id, toTerritoryId: dest.id } };
          }
        }
      }
      return best ? { cardId, score: best.score, payload: best.payload } : { cardId, score: 0, payload: {} };
    }

    case 'action.sage': {
      const disc = (view.actionDiscard || []).filter((c) => c !== 'action.sage');
      if (disc.length === 0) return { cardId, score: 0, payload: {} };
      const bestCid = bestCard(disc);
      return { cardId, score: 74, payload: { pickCardId: bestCid } };
    }

    case 'action.forge_hand':
      return { cardId, score: 72, payload: {} };

    case 'action.trackers': {
      const opp = view.players
        .filter((p) => p.id !== me.id)
        .sort((a, b) => b.actionCount - a.actionCount)[0];
      const payload = opp ? { targetPlayerId: opp.id } : {};
      // Optionally also add a good move
      for (const src of present) {
        const sp = spareClans(src, myColor);
        if (sp <= 0) continue;
        const dest = src.adjacent
          .map((id) => view.territories[id])
          .find((d) => d && clansOf(d, myColor) === 0 && oppClansIn(d, myColor) <= sp && d.defId !== 'territory.fells');
        if (dest) {
          payload.fromTerritoryId = src.id;
          payload.toTerritoryId = dest.id;
          payload.amount = sp;
          return { cardId, score: 80, payload };
        }
      }
      return { cardId, score: 52, payload };
    }

    case 'action.sword_bearer': {
      const contested = present.filter((t) => oppClansIn(t, myColor) > 0);
      let best = null;
      for (const t of contested) {
        const mine = clansOf(t, myColor);
        const opp = oppClansIn(t, myColor);
        if (mine < opp && !hasThreatIn(t)) continue;
        const s = 55 + (mine - opp) * 12 + (hasThreatIn(t) ? 25 : 0);
        if (!best || s > best.score) best = { score: s, payload: { territoryId: t.id } };
      }
      return best ? { cardId, score: best.score, payload: best.payload } : { cardId, score: 0, payload: {} };
    }

    // Advantage Season cards
    case 'advantage.open_fields': {
      const plains = all.find((t) => t.defId === 'territory.open_fields');
      if (!plains || spareClans(plains, myColor) <= 0) return { cardId, score: 0, payload: {} };
      const dest = plains.adjacent
        .map((id) => view.territories[id])
        .filter(Boolean)
        .sort((a, b) => (clansOf(a, myColor) === 0 ? -1 : 1) || a.id.localeCompare(b.id))[0];
      if (!dest) return { cardId, score: 0, payload: {} };
      return {
        cardId,
        score: clansOf(dest, myColor) === 0 ? 78 : 50,
        payload: { toTerritoryId: dest.id, amount: spareClans(plains, myColor) },
      };
    }

    case 'advantage.foggy_lake': {
      const myActions = me.hand.filter((c) => getCardDef(c)?.type === CARD_TYPE.ACTION);
      if (myActions.length < 2) return { cardId, score: 0, payload: {} };
      return { cardId, score: 66, payload: { cardIds: [worstCard(myActions)] } };
    }

    case 'advantage.mire':
      return { cardId, score: 0, payload: {} }; // only play when forced

    // Epic Tale Season cards
    case 'epic.mielikkis_blessing': {
      const sCount = present.filter((t) => t.sanctuaries > 0).length;
      if (reserve === 0 || sCount === 0) return { cardId, score: 0, payload: {} };
      return { cardId, score: 70 + Math.min(3, sCount) * 10, payload: {} };
    }

    case 'epic.tapios_grove': {
      const valid = present.filter((t) => t.sanctuaries === 0);
      if (valid.length === 0 || (reserve === 0 && view.sanctuariesRemaining === 0)) {
        return { cardId, score: 0, payload: {} };
      }
      return { cardId, score: 88, payload: { territoryId: valid[0].id } };
    }

    case 'epic.the_sampo': {
      const valid = present.filter((t) => t.sanctuaries > 0);
      if (valid.length === 0) return { cardId, score: 0, payload: {} };
      const best = [...valid].sort((a, b) => b.sanctuaries - a.sanctuaries || (hasThreatIn(b) ? 1 : 0) - (hasThreatIn(a) ? 1 : 0))[0];
      return { cardId, score: 86, payload: { territoryId: best.id } };
    }

    case 'epic.louhis_plague': {
      const target = all
        .filter((t) => oppClansIn(t, myColor) > 0)
        .sort(
          (a, b) =>
            (hasThreatIn(b) ? 20 : 0) +
            (b.hasCapital ? 10 : 0) -
            ((hasThreatIn(a) ? 20 : 0) + (a.hasCapital ? 10 : 0))
        )[0];
      if (!target) return { cardId, score: 0, payload: {} };
      const victimColor = Object.entries(target.clans || {})
        .filter(([c, cnt]) => c !== myColor && cnt > 0)
        .sort((a, b) => (threats.has(b[0]) ? 50 : 0) - (threats.has(a[0]) ? 50 : 0) || a[1] - b[1])[0]?.[0];
      return { cardId, score: 80 + (hasThreatIn(target) ? 14 : 0), payload: { territoryId: target.id, targetColor: victimColor } };
    }

    case 'epic.maiden_of_pohjola': {
      const anyOppEpic = view.players.some((p) => p.id !== me.id && p.epicCount > 0);
      const totalMine = present.reduce((s, t) => s + clansOf(t, myColor), 0);
      if (!anyOppEpic || totalMine < 4) return { cardId, score: 0, payload: {} };
      const sacrificial = [...present].sort((a, b) => clansOf(b, myColor) - clansOf(a, myColor))[0];
      return { cardId, score: 62, payload: { territoryId: sacrificial.id } };
    }

    case 'epic.vainamoinens_kantele': {
      const otherEpics = me.hand.filter((c) => c !== cardId && getCardDef(c)?.type === CARD_TYPE.EPIC_TALE).length;
      if (reserve === 0 || otherEpics === 0 || present.length === 0) return { cardId, score: 0, payload: {} };
      return { cardId, score: 68 + Math.min(3, otherEpics) * 10, payload: { territoryId: present[0].id } };
    }

    case 'epic.antero_vipunen':
      return { cardId, score: 80, payload: {} };

    case 'epic.louhi_of_the_north': {
      const contested = all.filter((t) => Object.keys(t.clans || {}).length >= 2);
      const good = contested.find(
        (t) => hasThreatIn(t) && (clansOf(t, myColor) >= oppClansIn(t, myColor) || clansOf(t, myColor) === 0)
      );
      if (!good) return { cardId, score: 0, payload: {} };
      return { cardId, score: 76, payload: { territoryId: good.id, reverseOrder: false } };
    }

    case 'epic.wedding_at_pohjola':
      return view.hasSetAsideActionCard ? { cardId, score: 75, payload: {} } : { cardId, score: 0, payload: {} };

    case 'epic.the_great_oak': {
      if (reserve === 0) return { cardId, score: 0, payload: {} };
      return { cardId, score: 87, payload: { amount: Math.min(2, reserve) } };
    }

    case 'epic.the_world_egg': {
      if (view.unexploredCount === 0) return { cardId, score: 0, payload: {} };
      const hexes = view.validExploreHexes || [];
      if (hexes.length === 0) return { cardId, score: 0, payload: {} };
      return { cardId, score: 84, payload: { exploreHex: { q: hexes[0].q, r: hexes[0].r } } };
    }

    case 'epic.hiisis_elk': {
      const target = present.find((t) => oppClansIn(t, myColor) > 0 && t.adjacent.length > 0);
      if (!target) return { cardId, score: 0, payload: {} };
      return { cardId, score: 74, payload: { fromTerritoryId: target.id } };
    }

    case 'epic.the_copper_boat': {
      const src = [...present].sort((a, b) => spareClans(b, myColor) - spareClans(a, myColor))[0];
      if (!src || spareClans(src, myColor) <= 0) return { cardId, score: 0, payload: {} };
      const dest = all
        .filter((t) => t.id !== src.id && t.defId !== 'territory.fells')
        .sort((a, b) => {
          const scoreT = (t) =>
            (clansOf(t, myColor) === 0 ? 50 : 0) +
            t.sanctuaries * 20 +
            (hasThreatIn(t) ? 20 : 0) -
            oppClansIn(t, myColor) * 10;
          return scoreT(b) - scoreT(a) || a.id.localeCompare(b.id);
        })[0];
      if (!dest) return { cardId, score: 0, payload: {} };
      return {
        cardId,
        score: 88,
        payload: {
          fromTerritoryId: src.id,
          toTerritoryId: dest.id,
          amount: Math.min(3, spareClans(src, myColor)),
        },
      };
    }

    case 'epic.sampsa_sows_the_land': {
      if (reserve === 0) return { cardId, score: 0, payload: {} };
      const dest = [...all].sort((a, b) => {
        const scoreT = (t) =>
          (clansOf(t, myColor) === 0 ? 50 : 0) +
          (clansOf(t, myColor) === 0 ? t.sanctuaries * 25 : 0) +
          (t.hasCapital && t.chieftainColor !== myColor ? 20 : 0);
        return scoreT(b) - scoreT(a) || a.id.localeCompare(b.id);
      })[0];
      return { cardId, score: 86, payload: { territoryId: dest.id } };
    }

    case 'epic.the_golden_bride': {
      const anyOppAction = view.players.some((p) => p.id !== me.id && p.actionCount > 0);
      return anyOppAction ? { cardId, score: 65, payload: {} } : { cardId, score: 0, payload: {} };
    }

    case 'epic.vainamoinens_return': {
      const gain = all
        .filter((t) => t.chieftainColor === myColor)
        .reduce((acc, t) => acc + Object.keys(t.clans || {}).filter((c) => c !== myColor).length, 0);
      if (reserve === 0 || gain <= 0) return { cardId, score: 0, payload: {} };
      return { cardId, score: 70 + gain * 12, payload: {} };
    }

    default:
      return { cardId, score: 0, payload: {} };
  }
}

// ---------------------------------------------------------------------------
// Clash
// ---------------------------------------------------------------------------

function chooseClashShelter(view, me) {
  const maxShelter = view.legal.maxShelter || 0;
  if (maxShelter <= 0) return { type: 'CLASH_SHELTER', payload: { shelter: false } };
  const clash = view.clash;
  const myExposed = clash.exposedByPlayer[me.id] || 0;
  const maxOpp = Math.max(
    0,
    ...Object.entries(clash.exposedByPlayer)
      .filter(([pid]) => pid !== me.id)
      .map(([, cnt]) => cnt)
  );
  // Shelter all we can if outmatched or tied, or shelter 1 to protect presence!
  if (myExposed <= maxOpp) {
    return { type: 'CLASH_SHELTER', payload: { shelter: true, count: maxShelter } };
  }
  return { type: 'CLASH_SHELTER', payload: { shelter: true, count: 1 } };
}

function chooseClashManeuver(view, me) {
  const legal = view.legal;
  const clash = view.clash;
  const myExposed = legal.myExposed || 0;
  const threats = getThreatColors(view, me.id);
  const triskels = legal.triskelCards || [];

  const oppExposedList = (legal.attackTargets || []).map((pid) => {
    const p = view.players.find((x) => x.id === pid);
    return {
      pid,
      exposed: clash.exposedByPlayer[pid] || 0,
      isThreat: p ? threats.has(p.color) : false,
      actionCount: p ? p.actionCount : 0,
    };
  });
  // In a Sanctuary territory, knocking out a player close to Religion matters most.
  const clashTerritory = view.territories[clash.territoryId];
  const religionRivals = getReligionRivals(view, me.id);
  for (const o of oppExposedList) {
    const p = view.players.find((x) => x.id === o.pid);
    o.denyReligion = Boolean(clashTerritory?.sanctuaries > 0 && p && religionRivals.has(p.color));
  }
  oppExposedList.sort(
    (a, b) =>
      (b.denyReligion ? 1 : 0) - (a.denyReligion ? 1 : 0) ||
      (b.isThreat ? 1 : 0) - (a.isThreat ? 1 : 0) ||
      b.exposed - a.exposed ||
      a.pid.localeCompare(b.pid)
  );
  const strongestOpp = oppExposedList[0]?.exposed || 0;
  const primaryTarget = oppExposedList[0];

  // Clash Triskels
  if (triskels.includes('epic.lemminkainens_duel')) {
    return {
      type: 'CLASH_TRISKEL',
      payload: { cardId: 'epic.lemminkainens_duel', targetPlayerId: primaryTarget?.pid },
    };
  }
  if (triskels.includes('epic.theft_of_the_sampo') && myExposed <= strongestOpp) {
    return { type: 'CLASH_TRISKEL', payload: { cardId: 'epic.theft_of_the_sampo' } };
  }
  if (triskels.includes('epic.vainamoinens_word') && myExposed < strongestOpp) {
    return { type: 'CLASH_TRISKEL', payload: { cardId: 'epic.vainamoinens_word' } };
  }
  if (triskels.includes('action.sword_bearer') && myExposed <= strongestOpp) {
    return {
      type: 'CLASH_TRISKEL',
      payload: { cardId: 'action.sword_bearer', targetPlayerId: me.id },
    };
  }

  // Withdraw when clearly outmatched
  if (myExposed < strongestOpp) {
    if (legal.withdrawTargets && legal.withdrawTargets.length > 0) {
      return {
        type: 'CLASH_WITHDRAW',
        payload: { toTerritoryId: legal.withdrawTargets[0], amount: myExposed },
      };
    }
    if (triskels.includes('epic.lemminkainens_skis')) {
      return { type: 'CLASH_TRISKEL', payload: { cardId: 'epic.lemminkainens_skis' } };
    }
  }

  // Accept peace if an opponent proposed peace and we are not dominating a threat
  if (
    clash.agreedToEnd.length > 0 &&
    !clash.agreedToEnd.includes(me.id) &&
    myExposed <= strongestOpp &&
    !(primaryTarget && primaryTarget.isThreat)
  ) {
    return { type: 'CLASH_PEACE', payload: {} };
  }

  // Propose peace if both sides are low (1 vs 1) and neither is a Pretender threat
  if (
    myExposed === 1 &&
    strongestOpp === 1 &&
    !(primaryTarget && primaryTarget.isThreat) &&
    !clash.agreedToEnd.includes(me.id) &&
    clash.maneuversMade >= 1
  ) {
    return { type: 'CLASH_PEACE', payload: {} };
  }

  // Attack primary target (using Bog Iron Works if target has Action cards)
  if (primaryTarget) {
    const useIronMine = Boolean(legal.canUseIronMine && primaryTarget.actionCount > 0);
    return {
      type: 'CLASH_ATTACK',
      payload: { targetPlayerId: primaryTarget.pid, useIronMine },
    };
  }

  return { type: 'CLASH_PEACE', payload: {} };
}

function chooseAttackResponse(view, me) {
  const legal = view.legal;
  const def = legal.defenceTriskels || [];

  // Free ignore attacks first!
  if (def.includes('advantage.birch_hill')) {
    return { type: 'ATTACK_RESPONSE', payload: { choice: 'PLAY_TRISKEL', cardId: 'advantage.birch_hill' } };
  }
  if (def.includes('epic.ilmarinens_armour')) {
    return { type: 'ATTACK_RESPONSE', payload: { choice: 'PLAY_TRISKEL', cardId: 'epic.ilmarinens_armour' } };
  }
  if (def.includes('epic.lemminkainens_escape')) {
    return { type: 'ATTACK_RESPONSE', payload: { choice: 'PLAY_TRISKEL', cardId: 'epic.lemminkainens_escape' } };
  }
  if (def.includes('epic.lemminkainens_mother')) {
    return { type: 'ATTACK_RESPONSE', payload: { choice: 'PLAY_TRISKEL', cardId: 'epic.lemminkainens_mother' } };
  }

  // Save our last clan in this territory by discarding worst Action card if possible
  const t = view.territories[legal.territoryId];
  const myHere = t ? clansOf(t, me.color) : 1;
  if (legal.canDiscardAction && myHere <= 1 && legal.actionCards.length > 0) {
    return {
      type: 'ATTACK_RESPONSE',
      payload: { choice: 'DISCARD_ACTION', cardId: worstCard(legal.actionCards) },
    };
  }

  return {
    type: 'ATTACK_RESPONSE',
    payload: {
      choice: 'REMOVE_CLAN',
      cardId: legal.ironMine && legal.actionCards.length > 0 ? worstCard(legal.actionCards) : undefined,
    },
  };
}

// ---------------------------------------------------------------------------
// Triskel Reactions & Pending Choices
// ---------------------------------------------------------------------------

function chooseReaction(view, me) {
  const r = view.reaction;
  const legalCards = r.legalCardIds || [];
  if (legalCards.length === 0) return { type: 'REACT', payload: { pass: true } };

  for (const cid of legalCards) {
    if (cid === 'action.binding_spell' || cid === 'epic.ukko_the_thunderer') {
      const subject = view.players.find((p) => p.id === r.subjectPlayerId);
      const isThreat = Boolean(subject && (subject.hasPretender || subject.progress.meetsAny));
      if (isThreat || HIGH_PRIORITY_COUNTERS.has(r.subjectCardId)) {
        return { type: 'REACT', payload: { cardId: cid } };
      }
      continue;
    }

    if (cid === 'advantage.rock_paintings') {
      const sc = territoriesList(view).find((t) => t.defId === 'territory.rock_paintings');
      if (sc && clansOf(sc, me.color) >= 2) {
        return { type: 'REACT', payload: { cardId: cid } };
      }
      continue;
    }

    if (cid === 'epic.kullervos_rage') {
      // Worth it only when opponents have more clans hiding in Citadels than we do.
      const sheltered = view.clash?.sheltered || {};
      const mine = sheltered[me.color] || 0;
      const theirs = Object.entries(sheltered)
        .filter(([color]) => color !== me.color)
        .reduce((sum, [, n]) => sum + n, 0);
      if (theirs > mine) return { type: 'REACT', payload: { cardId: cid } };
      continue;
    }

    if (cid === 'advantage.esker') {
      return { type: 'REACT', payload: { cardId: cid, targetPlayerId: me.id } };
    }

    if (cid === 'advantage.rapids') {
      const present = territoriesList(view)
        .filter((t) => clansOf(t, me.color) > 0)
        .sort((a, b) => clansOf(a, me.color) - clansOf(b, me.color));
      if (present.length > 0) {
        return { type: 'REACT', payload: { cardId: cid, territoryId: present[0].id } };
      }
      continue;
    }

    // All other Triskels (Forest, Hay Field, Fells, River of Tuonela, Kantele Player, Lemminkäinen’s Boast,
    // Ambush, Ilmarinen the Smith, Joukahainen’s Challenge, Forge Hand, Cove, The Bleeding Brush, Tar Kiln, Hidden Lake)
    return { type: 'REACT', payload: { cardId: cid } };
  }

  return { type: 'REACT', payload: { pass: true } };
}

function choosePendingChoice(view, me) {
  const ch = view.pendingChoice;
  switch (ch.kind) {
    case 'FELLS_TOLL': {
      const t = view.territories[ch.territoryId];
      const myHere = t ? clansOf(t, me.color) : 1;
      if (myHere <= 1 && ch.actionCardIds && ch.actionCardIds.length > 0) {
        return {
          type: 'RESOLVE_CHOICE',
          payload: { choice: 'DISCARD_ACTION', cardId: worstCard(ch.actionCardIds) },
        };
      }
      return { type: 'RESOLVE_CHOICE', payload: { choice: 'REMOVE_CLAN' } };
    }

    case 'CHOOSE_EPIC_KEEP': {
      return { type: 'RESOLVE_CHOICE', payload: { cardId: bestCard(ch.cards) } };
    }

    case 'CHOOSE_ACTION_SWAP':
    case 'CHOOSE_MAEVE_RETURN': {
      return { type: 'RESOLVE_CHOICE', payload: { cardId: worstCard(ch.actionCardIds) } };
    }

    case 'ZERO_CLANS_RECOVERY': {
      const best = territoriesList(view).sort((a, b) => {
        const scoreT = (t) =>
          (clansOf(t, me.color) === 0 ? 40 : 0) +
          t.sanctuaries * 20 -
          oppClansIn(t, me.color) * 5;
        return scoreT(b) - scoreT(a) || a.id.localeCompare(b.id);
      })[0];
      return { type: 'RESOLVE_CHOICE', payload: { territoryId: best.id } };
    }

    default:
      throw new Error(`Bot cannot resolve choice kind: ${ch.kind}`);
  }
}
