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
  'song.louhis_plague',
  'song.the_magic_mill',
  'song.the_copper_boat',
  'song.vainamoinens_return',
  'song.louhi_of_the_north',
  'song.mielikkis_blessing',
  'song.vainamoinens_kantele',
  'song.the_great_oak',
  'song.tapios_grove',
  'song.sampsa_sows_the_land',
  'homestead.open_fields',
  'homestead.foggy_lake',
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
    case 'SETUP_HEARTH':
      return chooseSetupHearth(view, me);
    case 'SETUP_SETTLER':
      return chooseSetupSettler(view, me);
    case 'DRAFT':
      return chooseDraftPick(view, me);
    case 'SUMMER_TURN':
      return chooseSummerTurn(view, me);
    case 'FEUD_SHELTER':
      return chooseFeudShelter(view, me);
    case 'FEUD_MANEUVER':
      return chooseFeudManeuver(view, me);
    case 'STRIKE_RESPONSE':
      return chooseStrikeResponse(view, me);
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

function settlersOf(territory, color) {
  return (territory.settlers && territory.settlers[color]) || 0;
}

function oppSettlersIn(territory, myColor) {
  let sum = 0;
  for (const [c, cnt] of Object.entries(territory.settlers || {})) {
    if (c !== myColor && cnt > 0) sum += cnt;
  }
  return sum;
}

function getThreatColors(view, myId) {
  const threats = new Set();
  for (const p of view.players) {
    if (p.id === myId) continue;
    const d = p.progress.verses || 0;
    if (
      p.hasSeeker ||
      p.progress.meetsAny ||
      p.progress.reach + d >= p.progress.threshold - 1 ||
      p.progress.rule + d >= p.progress.threshold - 1 ||
      p.progress.reverence + d >= p.progress.threshold - 2
    ) {
      threats.add(p.color);
    }
  }
  return threats;
}

/**
 * Opponents within 2 of Reverence (counting their Verses). Groves count for everyone present,
 * so the only way to stop Reverence is to push these players out of Grove territories.
 */
function getReverenceRivals(view, myId) {
  const rivals = new Map(); // color -> how many Groves short of Reverence (after Verses)
  for (const p of view.players) {
    if (p.id === myId) continue;
    const short = p.progress.threshold - p.progress.reverence - (p.progress.verses || 0);
    if (short <= 2) rivals.set(p.color, short);
  }
  return rivals;
}

function spareSettlers(t, myColor) {
  const mine = settlersOf(t, myColor);
  if (mine <= 1) return mine;
  return t.leaderColor === myColor || oppSettlersIn(t, myColor) === 0 ? mine - 1 : mine;
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

function chooseSetupHearth(view) {
  const valid = view.legal.validTerritories || [];
  // Prefer territory with high adjacency and useful Homestead (Rapids, Forest, Hills, Rock Paintings)
  const preferred = ['territory.rapids', 'territory.spruce_wood', 'territory.open_fields', 'territory.birch_hill'];
  const ranked = [...valid].sort((a, b) => {
    const ta = view.territories[a];
    const tb = view.territories[b];
    const pa = preferred.includes(ta.defId) ? 1 : 0;
    const pb = preferred.includes(tb.defId) ? 1 : 0;
    return tb.adjacent.length - ta.adjacent.length || pb - pa || a.localeCompare(b);
  });
  return { type: 'SETUP_HEARTH', payload: { territoryId: ranked[0] } };
}

function chooseSetupSettler(view, me) {
  const all = territoriesList(view);
  // Spread onto Hearth first if empty or uncontested, else spread to new territories for Land + Grove
  const scored = all.map((t) => {
    const mine = settlersOf(t, me.color);
    const opp = oppSettlersIn(t, me.color);
    let score = 0;
    if (mine === 0) score += 40; // expand presence
    if (t.hasHearth && mine === 0) score += 25;
    if (t.groves > 0 && mine === 0) score += 20;
    if (opp === 0) score += 15;
    if (t.defId === 'territory.fells') score -= 5;
    return { id: t.id, score };
  });
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return { type: 'SETUP_SETTLER', payload: { territoryId: scored[0].id } };
}

// ---------------------------------------------------------------------------
// Action Card Draft
// ---------------------------------------------------------------------------

function chooseDraftPick(view, me) {
  const pack = view.draft.myPack || [];
  const keepCount = view.draft.keepCount;
  const threats = getThreatColors(view, me.id);
  const present = territoriesList(view).filter((t) => settlersOf(t, me.color) > 0);
  const hasHillfort = present.some((t) => t.totalHillforts > 0);
  const hasGrove = present.some((t) => t.groves > 0);
  const canMove = present.some((t) => settlersOf(t, me.color) >= 2 && t.adjacent.length > 0);

  const scored = pack.map((cid, idx) => {
    let score = cardAiValue(cid);
    if (cid === 'action.hallow_grove' && view.grovesRemaining > 0) score += 14;
    if (cid === 'action.into_the_wild' && view.unexploredCount > 0 && me.settlerReserve > 0) {
      score += me.progress.reach < me.progress.threshold ? 12 : 4;
    }
    if (cid === 'action.new_settlers' && me.settlerReserve >= 2) score += 10;
    if (cid === 'action.talkoot') score += hasHillfort && me.settlerReserve > 0 ? 12 : -25;
    if (cid === 'action.juhannus') score += hasGrove && me.settlerReserve > 0 ? 4 : -20;
    if (cid === 'action.binding_spell') score += threats.size > 0 ? 16 : 2;
    if ((cid === 'action.muster' || cid === 'action.slash_and_burn') && canMove) {
      score += threats.size > 0 ? 14 : 8;
    }
    if (cid === 'action.build_hillfort' && view.hillfortsRemaining > 0) score += 8;
    if (cid === 'action.sage' && view.draft.step === 0) score -= 4;
    if (cid === 'action.kantele_player') score += 10;
    return { cid, idx, score };
  });

  scored.sort((a, b) => b.score - a.score || a.cid.localeCompare(b.cid));
  const picked = scored.slice(0, keepCount).map((x) => x.cid);
  return { type: 'DRAFT_PICK', payload: { cardIds: picked } };
}

// ---------------------------------------------------------------------------
// Summer Turn
// ---------------------------------------------------------------------------

function chooseSummerTurn(view, me) {
  const legal = view.legal;
  const threats = getThreatColors(view, me.id);
  const anyOppSeeker = view.players.some((p) => p.id !== me.id && p.hasSeeker);

  // 1. Claim Seeker token as soon as we qualify (especially if we can win!)
  if (legal.canClaimSeeker) {
    return { type: 'CLAIM_SEEKER', payload: {} };
  }

  // 2. If we already hold a Seeker token, currently satisfy victory, and are winning the tiebreak, consider passing!
  if (me.hasSeeker && me.progress.meetsAny && legal.canPass) {
    const oppBestMet = Math.max(
      0,
      ...view.players
        .filter((p) => p.id !== me.id && p.hasSeeker)
        .map((p) => p.progress.metCount)
    );
    const winningNow =
      me.progress.metCount > oppBestMet || (me.progress.metCount === oppBestMet && me.isElder);
    if (winningNow && !anyOppSeeker) {
      // Only pass if we don't urgently need to defend
      return { type: 'PASS', payload: {} };
    }
  }

  // 3. Evaluate every playable Summer card with concrete targets
  const candidates = [];
  for (const cid of legal.playableSummerCards || []) {
    const plan = planSummerCard(view, me, cid, threats);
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

  // 5. Forced to play as opening Elder: play lowest-value legal Summer card
  const fallbackCid = [...(legal.playableSummerCards || [])].sort(
    (a, b) => cardAiValue(a) - cardAiValue(b) || a.localeCompare(b)
  )[0];
  if (fallbackCid) {
    const plan = planSummerCard(view, me, fallbackCid, threats);
    return {
      type: 'PLAY_CARD',
      payload: { cardId: fallbackCid, ...(plan ? plan.payload : {}) },
    };
  }

  return { type: 'PASS', payload: {} };
}

function planSummerCard(view, me, cardId, threats) {
  const all = territoriesList(view);
  const present = all.filter((t) => settlersOf(t, me.color) > 0);
  const myColor = me.color;
  const reserve = me.settlerReserve;
  const wantReach = me.progress.reach < me.progress.threshold;
  const wantReverence = me.progress.reverence < me.progress.threshold;

  const hasThreatIn = (t) =>
    Object.entries(t.settlers || {}).some(([c, cnt]) => cnt > 0 && threats.has(c));
  const reverenceRivals = getReverenceRivals(view, me.id);
  // Which victory condition are we closest to? Bots lean into that one instead of always building Groves.
  const shortOf = {
    reach: me.progress.threshold - me.progress.reach,
    rule: me.progress.threshold - me.progress.rule,
    reverence: me.progress.threshold - me.progress.reverence,
  };
  const focus = Object.keys(shortOf).sort((a, b) => shortOf[a] - shortOf[b] || (a === 'reverence' ? 1 : b === 'reverence' ? -1 : 0))[0];
  // Bonus for contesting a Grove territory that a Reverence rival could be pushed out of.
  const reverenceDenial = (t, force) => {
    if (!t.groves) return 0;
    let v = 0;
    for (const [c, cnt] of Object.entries(t.settlers || {})) {
      if (c !== myColor && cnt > 0 && reverenceRivals.has(c) && force >= cnt) {
        v += (reverenceRivals.get(c) <= 1 ? 50 : 20) + t.groves * 10;
      }
    }
    return v;
  };

  switch (cardId) {
    case 'action.hallow_grove': {
      if (present.length === 0) return { cardId, score: 45, payload: {} };
      if (view.grovesRemaining === 0) return { cardId, score: 55, payload: { territoryId: present[0].id } };
      // A Grove counts toward Reverence for EVERY player present there, so weigh what it gives
      // opponents (especially ones already close to Reverence) against what it gives us.
      const opponents = view.players.filter((p) => p.id !== me.id);
      const placeValue = (t) => {
        let v = t.leaderColor === myColor ? 6 : 0;
        if (t.totalHillforts > 0) v += 2;
        for (const opp of opponents) {
          if (settlersOf(t, opp.color) === 0) continue;
          const oppShort = opp.progress.threshold - opp.progress.reverence;
          v -= oppShort <= 2 ? 14 : oppShort <= 3 ? 8 : 4;
          if (threats.has(opp.color)) v -= 6;
        }
        return v;
      };
      const best = [...present].sort((a, b) => placeValue(b) - placeValue(a) || a.id.localeCompare(b.id))[0];
      const myShort = me.progress.threshold - me.progress.reverence;
      // Chase Reverence harder the closer we are; otherwise the card is mostly an Song Tale draw.
      let score = wantReverence ? 60 + Math.max(0, 5 - myShort) * 8 : 50;
      if (focus !== 'reverence' && myShort >= 3) score -= 12;
      score += placeValue(best);
      // Don't hand a Grove to an opponent who is already close to Reverence: hold the card instead.
      const feedsRival = opponents.some(
        (opp) => settlersOf(best, opp.color) > 0 && opp.progress.threshold - opp.progress.reverence - (opp.progress.verses || 0) <= 3
      );
      if (feedsRival && myShort > 1) score = 0;
      // Only race for Reverence when we're in the race. Building while behind just stacks Groves the
      // leader can't be pushed off of, and Reverence ends up winning almost every game. In a 2-player game
      // we must be level or ahead; with more players, within 1 of the leader. Close to winning, always build.
      const rivalBest = Math.max(0, ...opponents.map((p) => p.progress.reverence));
      const slack = view.players.length === 2 ? 0 : 1;
      if (myShort > 2 && me.progress.reverence + slack < rivalBest) score = 0;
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
        score: (wantReach ? 92 : 70) + (focus === 'reach' ? 8 : 0),
        payload: { exploreHex: { q: bestHex.q, r: bestHex.r } },
      };
    }

    case 'action.new_settlers': {
      if (reserve === 0 || present.length === 0) return { cardId, score: 0, payload: {} };
      const scored = present.map((t) => {
        let s = 10;
        if (t.hasHearth && t.leaderColor !== myColor) s += 35;
        if (t.groves > 0 && settlersOf(t, myColor) === 1) s += 20;
        if (oppSettlersIn(t, myColor) > 0 && t.leaderColor !== myColor) s += 22;
        if (hasThreatIn(t)) s += 18;
        s -= settlersOf(t, myColor) * 2;
        return { id: t.id, s };
      });
      scored.sort((a, b) => b.s - a.s || a.id.localeCompare(b.id));
      const ids =
        scored.length >= 2 && reserve >= 2 ? [scored[0].id, scored[1].id] : [scored[0].id];
      return { cardId, score: 82 + (reserve >= 2 ? 6 : 0), payload: { territoryIds: ids } };
    }

    case 'action.build_hillfort': {
      const valid = present.filter((t) => getTerritoryDef(t.defId)?.canBuildHillfort);
      if (view.hillfortsRemaining === 0 || valid.length === 0) return { cardId, score: 0, payload: {} };
      const best = [...valid].sort((a, b) => {
        const advA = getTerritoryDef(a.defId)?.homesteadCardId;
        const advB = getTerritoryDef(b.defId)?.homesteadCardId;
        const freeA = advA && !view.playedHomesteads.includes(advA) && !me.hand.includes(advA) ? 25 : 0;
        const freeB = advB && !view.playedHomesteads.includes(advB) && !me.hand.includes(advB) ? 25 : 0;
        const sa = freeA + (a.hillforts === 0 ? 12 : 0) + a.groves * 5;
        const sb = freeB + (b.hillforts === 0 ? 12 : 0) + b.groves * 5;
        return sb - sa || a.id.localeCompare(b.id);
      })[0];
      return { cardId, score: 76, payload: { territoryId: best.id } };
    }

    case 'action.talkoot': {
      const gain = Math.min(
        reserve,
        present.reduce((acc, t) => acc + t.totalHillforts, 0)
      );
      if (gain <= 0) return { cardId, score: 0, payload: {} };
      return { cardId, score: 62 + gain * 12, payload: {} };
    }

    case 'action.juhannus': {
      const valid = present.filter((t) => t.groves > 0);
      if (reserve === 0 || valid.length === 0) return { cardId, score: 0, payload: {} };
      const best = [...valid].sort((a, b) => b.groves - a.groves || a.id.localeCompare(b.id))[0];
      return { cardId, score: 68, payload: { territoryId: best.id } };
    }

    case 'action.wedding_guests': {
      if (reserve === 0 || present.length === 0) return { cardId, score: 0, payload: {} };
      let best = null;
      for (const t of present) {
        const oppEntry = Object.entries(t.settlers || {})
          .filter(([c, cnt]) => c !== myColor && cnt >= 2)
          .sort((a, b) => (threats.has(b[0]) ? 100 : 0) + b[1] - ((threats.has(a[0]) ? 100 : 0) + a[1]))[0];
        const s = oppEntry
          ? 85 + (threats.has(oppEntry[0]) ? 15 : 0) + (t.hasHearth ? 10 : 0)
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
          .filter((a) => a && spareSettlers(a, myColor) > 0);
        if (feeders.length === 0) continue;
        const incoming = feeders.reduce((acc, f) => acc + spareSettlers(f, myColor), 0);
        const opp = oppSettlersIn(dest, myColor);
        const alreadyThere = settlersOf(dest, myColor);
        let s = 35;
        if (alreadyThere === 0 && wantReach) s += 38;
        if (alreadyThere === 0 && dest.groves > 0 && wantReverence) s += dest.groves * 20;
        if (hasThreatIn(dest) && incoming + alreadyThere >= opp) s += 35;
        s += reverenceDenial(dest, incoming + alreadyThere);
        if (dest.hasHearth && dest.leaderColor !== myColor && incoming + alreadyThere > opp) s += 25;
        if (opp > incoming + alreadyThere + 1) s -= 40;
        if (dest.defId === 'territory.fells') s -= 15;
        if (!best || s > best.score) {
          best = {
            score: s,
            payload: {
              toTerritoryId: dest.id,
              moves: feeders.map((f) => ({ fromTerritoryId: f.id, amount: spareSettlers(f, myColor) })),
            },
          };
        }
      }
      return best && best.score > 20 ? { cardId, score: best.score, payload: best.payload } : { cardId, score: 0, payload: {} };
    }

    case 'action.slash_and_burn': {
      // Slash and Burn may split settlers across several adjacent territories, so spread one settler into each
      // useful empty neighbour (Land) and send any surplus to the best remaining target.
      const scoreDest = (t, sp) =>
        (settlersOf(t, myColor) === 0 ? (wantReach ? 45 : 25) : 0) +
        (t.groves > 0 && settlersOf(t, myColor) === 0 && wantReverence ? t.groves * 14 : 0) +
        (hasThreatIn(t) && sp >= oppSettlersIn(t, myColor) ? 25 : 0) -
        (oppSettlersIn(t, myColor) > sp ? 35 : 0) -
        (t.defId === 'territory.fells' ? 15 : 0);
      let best = null;
      for (const src of present) {
        const sp = spareSettlers(src, myColor);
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
          const fresh = settlersOf(t, myColor) === 0 && oppSettlersIn(t, myColor) <= 1 && v > 0;
          if (!fresh) continue;
          moves.push({ toTerritoryId: t.id, amount: 1 });
          left -= 1;
          s += moves.length === 1 ? 36 : wantReach ? 22 : 8;
          if (t.groves > 0 && wantReverence) s += t.groves * 14;
        }
        if (left > 0) {
          const top = adj[0];
          const existing = moves.find((m) => m.toTerritoryId === top.t.id);
          if (existing) existing.amount += left;
          else moves.push({ toTerritoryId: top.t.id, amount: left });
          if (moves.length === 1) {
            if (settlersOf(top.t, myColor) === 0) s += 36;
            if (hasThreatIn(top.t) && sp >= oppSettlersIn(top.t, myColor)) s += 28;
            if (oppSettlersIn(top.t, myColor) > sp + 1) s -= 40;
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
        if (settlersOf(src, myColor) < 2) continue;
        for (const adjId of src.adjacent) {
          const dest = view.territories[adjId];
          if (!dest) continue;
          let s = 40;
          if (settlersOf(dest, myColor) === 0) s += 42;
          if (dest.groves > 0 && settlersOf(dest, myColor) === 0) s += dest.groves * 22;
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
        const sp = spareSettlers(src, myColor);
        if (sp <= 0) continue;
        const dest = src.adjacent
          .map((id) => view.territories[id])
          .find((d) => d && settlersOf(d, myColor) === 0 && oppSettlersIn(d, myColor) <= sp && d.defId !== 'territory.fells');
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
      const contested = present.filter((t) => oppSettlersIn(t, myColor) > 0);
      let best = null;
      for (const t of contested) {
        const mine = settlersOf(t, myColor);
        const opp = oppSettlersIn(t, myColor);
        if (mine < opp && !hasThreatIn(t)) continue;
        const s = 55 + (mine - opp) * 12 + (hasThreatIn(t) ? 25 : 0);
        if (!best || s > best.score) best = { score: s, payload: { territoryId: t.id } };
      }
      return best ? { cardId, score: best.score, payload: best.payload } : { cardId, score: 0, payload: {} };
    }

    // Homestead Summer cards
    case 'homestead.open_fields': {
      const fields = all.find((t) => t.defId === 'territory.open_fields');
      if (!fields || spareSettlers(fields, myColor) <= 0) return { cardId, score: 0, payload: {} };
      const dest = fields.adjacent
        .map((id) => view.territories[id])
        .filter(Boolean)
        .sort((a, b) => (settlersOf(a, myColor) === 0 ? -1 : 1) || a.id.localeCompare(b.id))[0];
      if (!dest) return { cardId, score: 0, payload: {} };
      return {
        cardId,
        score: settlersOf(dest, myColor) === 0 ? 78 : 50,
        payload: { toTerritoryId: dest.id, amount: spareSettlers(fields, myColor) },
      };
    }

    case 'homestead.foggy_lake': {
      const myActions = me.hand.filter((c) => getCardDef(c)?.type === CARD_TYPE.ACTION);
      if (myActions.length < 2) return { cardId, score: 0, payload: {} };
      return { cardId, score: 66, payload: { cardIds: [worstCard(myActions)] } };
    }

    case 'homestead.mire':
      return { cardId, score: 0, payload: {} }; // only play when forced

    // Song Tale Summer cards
    case 'song.mielikkis_blessing': {
      const sCount = present.filter((t) => t.groves > 0).length;
      if (reserve === 0 || sCount === 0) return { cardId, score: 0, payload: {} };
      return { cardId, score: 70 + Math.min(3, sCount) * 10, payload: {} };
    }

    case 'song.tapios_grove': {
      const valid = present.filter((t) => t.groves === 0);
      if (valid.length === 0 || (reserve === 0 && view.grovesRemaining === 0)) {
        return { cardId, score: 0, payload: {} };
      }
      return { cardId, score: 88, payload: { territoryId: valid[0].id } };
    }

    case 'song.the_magic_mill': {
      const valid = present.filter((t) => t.groves > 0);
      if (valid.length === 0) return { cardId, score: 0, payload: {} };
      const best = [...valid].sort((a, b) => b.groves - a.groves || (hasThreatIn(b) ? 1 : 0) - (hasThreatIn(a) ? 1 : 0))[0];
      return { cardId, score: 86, payload: { territoryId: best.id } };
    }

    case 'song.louhis_plague': {
      const target = all
        .filter((t) => oppSettlersIn(t, myColor) > 0)
        .sort(
          (a, b) =>
            (hasThreatIn(b) ? 20 : 0) +
            (b.hasHearth ? 10 : 0) -
            ((hasThreatIn(a) ? 20 : 0) + (a.hasHearth ? 10 : 0))
        )[0];
      if (!target) return { cardId, score: 0, payload: {} };
      const victimColor = Object.entries(target.settlers || {})
        .filter(([c, cnt]) => c !== myColor && cnt > 0)
        .sort((a, b) => (threats.has(b[0]) ? 50 : 0) - (threats.has(a[0]) ? 50 : 0) || a[1] - b[1])[0]?.[0];
      return { cardId, score: 80 + (hasThreatIn(target) ? 14 : 0), payload: { territoryId: target.id, targetColor: victimColor } };
    }

    case 'song.maiden_of_pohjola': {
      const anyOppSong = view.players.some((p) => p.id !== me.id && p.songCount > 0);
      const totalMine = present.reduce((s, t) => s + settlersOf(t, myColor), 0);
      if (!anyOppSong || totalMine < 4) return { cardId, score: 0, payload: {} };
      const sacrificial = [...present].sort((a, b) => settlersOf(b, myColor) - settlersOf(a, myColor))[0];
      return { cardId, score: 62, payload: { territoryId: sacrificial.id } };
    }

    case 'song.vainamoinens_kantele': {
      const otherSongs = me.hand.filter((c) => c !== cardId && getCardDef(c)?.type === CARD_TYPE.RUNE_SONG).length;
      if (reserve === 0 || otherSongs === 0 || present.length === 0) return { cardId, score: 0, payload: {} };
      return { cardId, score: 68 + Math.min(3, otherSongs) * 10, payload: { territoryId: present[0].id } };
    }

    case 'song.antero_vipunen':
      return { cardId, score: 80, payload: {} };

    case 'song.louhi_of_the_north': {
      const contested = all.filter((t) => Object.keys(t.settlers || {}).length >= 2);
      const good = contested.find(
        (t) => hasThreatIn(t) && (settlersOf(t, myColor) >= oppSettlersIn(t, myColor) || settlersOf(t, myColor) === 0)
      );
      if (!good) return { cardId, score: 0, payload: {} };
      return { cardId, score: 76, payload: { territoryId: good.id, reverseOrder: false } };
    }

    case 'song.wedding_at_pohjola':
      return view.hasSetAsideActionCard ? { cardId, score: 75, payload: {} } : { cardId, score: 0, payload: {} };

    case 'song.the_great_oak': {
      if (reserve === 0) return { cardId, score: 0, payload: {} };
      return { cardId, score: 87, payload: { amount: Math.min(2, reserve) } };
    }

    case 'song.the_world_egg': {
      if (view.unexploredCount === 0) return { cardId, score: 0, payload: {} };
      const hexes = view.validExploreHexes || [];
      if (hexes.length === 0) return { cardId, score: 0, payload: {} };
      return { cardId, score: 84, payload: { exploreHex: { q: hexes[0].q, r: hexes[0].r } } };
    }

    case 'song.hiisis_elk': {
      const target = present.find((t) => oppSettlersIn(t, myColor) > 0 && t.adjacent.length > 0);
      if (!target) return { cardId, score: 0, payload: {} };
      return { cardId, score: 74, payload: { fromTerritoryId: target.id } };
    }

    case 'song.the_copper_boat': {
      const src = [...present].sort((a, b) => spareSettlers(b, myColor) - spareSettlers(a, myColor))[0];
      if (!src || spareSettlers(src, myColor) <= 0) return { cardId, score: 0, payload: {} };
      const dest = all
        .filter((t) => t.id !== src.id && t.defId !== 'territory.fells')
        .sort((a, b) => {
          const scoreT = (t) =>
            (settlersOf(t, myColor) === 0 ? 50 : 0) +
            t.groves * 20 +
            (hasThreatIn(t) ? 20 : 0) -
            oppSettlersIn(t, myColor) * 10;
          return scoreT(b) - scoreT(a) || a.id.localeCompare(b.id);
        })[0];
      if (!dest) return { cardId, score: 0, payload: {} };
      return {
        cardId,
        score: 88,
        payload: {
          fromTerritoryId: src.id,
          toTerritoryId: dest.id,
          amount: Math.min(3, spareSettlers(src, myColor)),
        },
      };
    }

    case 'song.sampsa_sows_the_land': {
      if (reserve === 0) return { cardId, score: 0, payload: {} };
      const dest = [...all].sort((a, b) => {
        const scoreT = (t) =>
          (settlersOf(t, myColor) === 0 ? 50 : 0) +
          (settlersOf(t, myColor) === 0 ? t.groves * 25 : 0) +
          (t.hasHearth && t.leaderColor !== myColor ? 20 : 0);
        return scoreT(b) - scoreT(a) || a.id.localeCompare(b.id);
      })[0];
      return { cardId, score: 86, payload: { territoryId: dest.id } };
    }

    case 'song.the_golden_bride': {
      const anyOppAction = view.players.some((p) => p.id !== me.id && p.actionCount > 0);
      return anyOppAction ? { cardId, score: 65, payload: {} } : { cardId, score: 0, payload: {} };
    }

    case 'song.vainamoinens_return': {
      const gain = all
        .filter((t) => t.leaderColor === myColor)
        .reduce((acc, t) => acc + Object.keys(t.settlers || {}).filter((c) => c !== myColor).length, 0);
      if (reserve === 0 || gain <= 0) return { cardId, score: 0, payload: {} };
      return { cardId, score: 70 + gain * 12, payload: {} };
    }

    default:
      return { cardId, score: 0, payload: {} };
  }
}

// ---------------------------------------------------------------------------
// Feud
// ---------------------------------------------------------------------------

function chooseFeudShelter(view, me) {
  const maxShelter = view.legal.maxShelter || 0;
  if (maxShelter <= 0) return { type: 'FEUD_SHELTER', payload: { shelter: false } };
  const feud = view.feud;
  const myExposed = feud.exposedByPlayer[me.id] || 0;
  const maxOpp = Math.max(
    0,
    ...Object.entries(feud.exposedByPlayer)
      .filter(([pid]) => pid !== me.id)
      .map(([, cnt]) => cnt)
  );
  // Shelter all we can if outmatched or tied, or shelter 1 to protect presence!
  if (myExposed <= maxOpp) {
    return { type: 'FEUD_SHELTER', payload: { shelter: true, count: maxShelter } };
  }
  return { type: 'FEUD_SHELTER', payload: { shelter: true, count: 1 } };
}

function chooseFeudManeuver(view, me) {
  const legal = view.legal;
  const feud = view.feud;
  const myExposed = legal.myExposed || 0;
  const threats = getThreatColors(view, me.id);
  const knots = legal.knotCards || [];

  const oppExposedList = (legal.strikeTargets || []).map((pid) => {
    const p = view.players.find((x) => x.id === pid);
    return {
      pid,
      exposed: feud.exposedByPlayer[pid] || 0,
      isThreat: p ? threats.has(p.color) : false,
      actionCount: p ? p.actionCount : 0,
    };
  });
  // In a Grove territory, knocking out a player close to Reverence matters most.
  const feudTerritory = view.territories[feud.territoryId];
  const reverenceRivals = getReverenceRivals(view, me.id);
  for (const o of oppExposedList) {
    const p = view.players.find((x) => x.id === o.pid);
    o.denyReverence = Boolean(feudTerritory?.groves > 0 && p && reverenceRivals.has(p.color));
  }
  oppExposedList.sort(
    (a, b) =>
      (b.denyReverence ? 1 : 0) - (a.denyReverence ? 1 : 0) ||
      (b.isThreat ? 1 : 0) - (a.isThreat ? 1 : 0) ||
      b.exposed - a.exposed ||
      a.pid.localeCompare(b.pid)
  );
  const strongestOpp = oppExposedList[0]?.exposed || 0;
  const primaryTarget = oppExposedList[0];

  // Feud Knots
  if (knots.includes('song.lemminkainens_duel')) {
    return {
      type: 'FEUD_KNOT',
      payload: { cardId: 'song.lemminkainens_duel', targetPlayerId: primaryTarget?.pid },
    };
  }
  if (knots.includes('song.the_theft_of_the_mill') && myExposed <= strongestOpp) {
    return { type: 'FEUD_KNOT', payload: { cardId: 'song.the_theft_of_the_mill' } };
  }
  if (knots.includes('song.vainamoinens_word') && myExposed < strongestOpp) {
    return { type: 'FEUD_KNOT', payload: { cardId: 'song.vainamoinens_word' } };
  }
  if (knots.includes('action.sword_bearer') && myExposed <= strongestOpp) {
    return {
      type: 'FEUD_KNOT',
      payload: { cardId: 'action.sword_bearer', targetPlayerId: me.id },
    };
  }

  // Retreat when clearly outmatched
  if (myExposed < strongestOpp) {
    if (legal.retreatTargets && legal.retreatTargets.length > 0) {
      return {
        type: 'FEUD_RETREAT',
        payload: { toTerritoryId: legal.retreatTargets[0], amount: myExposed },
      };
    }
    if (knots.includes('song.lemminkainens_skis')) {
      return { type: 'FEUD_KNOT', payload: { cardId: 'song.lemminkainens_skis' } };
    }
  }

  // Accept peace if an opponent proposed peace and we are not dominating a threat
  if (
    feud.agreedToEnd.length > 0 &&
    !feud.agreedToEnd.includes(me.id) &&
    myExposed <= strongestOpp &&
    !(primaryTarget && primaryTarget.isThreat)
  ) {
    return { type: 'FEUD_PEACE', payload: {} };
  }

  // Propose peace if both sides are low (1 vs 1) and neither is a Seeker threat
  if (
    myExposed === 1 &&
    strongestOpp === 1 &&
    !(primaryTarget && primaryTarget.isThreat) &&
    !feud.agreedToEnd.includes(me.id) &&
    feud.maneuversMade >= 1
  ) {
    return { type: 'FEUD_PEACE', payload: {} };
  }

  // Strike primary target (using Bog Iron Works if target has Action cards)
  if (primaryTarget) {
    const useBogIron = Boolean(legal.canUseBogIron && primaryTarget.actionCount > 0);
    return {
      type: 'FEUD_STRIKE',
      payload: { targetPlayerId: primaryTarget.pid, useBogIron },
    };
  }

  return { type: 'FEUD_PEACE', payload: {} };
}

function chooseStrikeResponse(view, me) {
  const legal = view.legal;
  const def = legal.defenceKnots || [];

  // Free ignore strikes first!
  if (def.includes('homestead.birch_hill')) {
    return { type: 'STRIKE_RESPONSE', payload: { choice: 'PLAY_KNOT', cardId: 'homestead.birch_hill' } };
  }
  if (def.includes('song.ilmarinens_armour')) {
    return { type: 'STRIKE_RESPONSE', payload: { choice: 'PLAY_KNOT', cardId: 'song.ilmarinens_armour' } };
  }
  if (def.includes('song.lemminkainens_escape')) {
    return { type: 'STRIKE_RESPONSE', payload: { choice: 'PLAY_KNOT', cardId: 'song.lemminkainens_escape' } };
  }
  if (def.includes('song.lemminkainens_mother')) {
    return { type: 'STRIKE_RESPONSE', payload: { choice: 'PLAY_KNOT', cardId: 'song.lemminkainens_mother' } };
  }

  // Save our last settler in this territory by discarding worst Action card if possible
  const t = view.territories[legal.territoryId];
  const myHere = t ? settlersOf(t, me.color) : 1;
  if (legal.canDiscardAction && myHere <= 1 && legal.actionCards.length > 0) {
    return {
      type: 'STRIKE_RESPONSE',
      payload: { choice: 'DISCARD_ACTION', cardId: worstCard(legal.actionCards) },
    };
  }

  return {
    type: 'STRIKE_RESPONSE',
    payload: {
      choice: 'REMOVE_SETTLER',
      cardId: legal.bogIron && legal.actionCards.length > 0 ? worstCard(legal.actionCards) : undefined,
    },
  };
}

// ---------------------------------------------------------------------------
// Knot Reactions & Pending Choices
// ---------------------------------------------------------------------------

function chooseReaction(view, me) {
  const r = view.reaction;
  const legalCards = r.legalCardIds || [];
  if (legalCards.length === 0) return { type: 'REACT', payload: { pass: true } };

  for (const cid of legalCards) {
    if (cid === 'action.binding_spell' || cid === 'song.ukko_the_thunderer') {
      const subject = view.players.find((p) => p.id === r.subjectPlayerId);
      const isThreat = Boolean(subject && (subject.hasSeeker || subject.progress.meetsAny));
      if (isThreat || HIGH_PRIORITY_COUNTERS.has(r.subjectCardId)) {
        return { type: 'REACT', payload: { cardId: cid } };
      }
      continue;
    }

    if (cid === 'homestead.rock_paintings') {
      const sc = territoriesList(view).find((t) => t.defId === 'territory.rock_paintings');
      if (sc && settlersOf(sc, me.color) >= 2) {
        return { type: 'REACT', payload: { cardId: cid } };
      }
      continue;
    }

    if (cid === 'song.kullervos_rage') {
      // Worth it only when opponents have more settlers hiding in Hillforts than we do.
      const sheltered = view.feud?.sheltered || {};
      const mine = sheltered[me.color] || 0;
      const theirs = Object.entries(sheltered)
        .filter(([color]) => color !== me.color)
        .reduce((sum, [, n]) => sum + n, 0);
      if (theirs > mine) return { type: 'REACT', payload: { cardId: cid } };
      continue;
    }

    if (cid === 'homestead.esker') {
      return { type: 'REACT', payload: { cardId: cid, targetPlayerId: me.id } };
    }

    if (cid === 'homestead.rapids') {
      const present = territoriesList(view)
        .filter((t) => settlersOf(t, me.color) > 0)
        .sort((a, b) => settlersOf(a, me.color) - settlersOf(b, me.color));
      if (present.length > 0) {
        return { type: 'REACT', payload: { cardId: cid, territoryId: present[0].id } };
      }
      continue;
    }

    // All other Knots (Forest, Hay Field, Fells, River of Tuonela, Kantele Player, Lemminkäinen’s Boast,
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
      const myHere = t ? settlersOf(t, me.color) : 1;
      if (myHere <= 1 && ch.actionCardIds && ch.actionCardIds.length > 0) {
        return {
          type: 'RESOLVE_CHOICE',
          payload: { choice: 'DISCARD_ACTION', cardId: worstCard(ch.actionCardIds) },
        };
      }
      return { type: 'RESOLVE_CHOICE', payload: { choice: 'REMOVE_SETTLER' } };
    }

    case 'CHOOSE_SONG_KEEP': {
      return { type: 'RESOLVE_CHOICE', payload: { cardId: bestCard(ch.cards) } };
    }

    case 'CHOOSE_ACTION_SWAP':
    case 'CHOOSE_MAEVE_RETURN': {
      return { type: 'RESOLVE_CHOICE', payload: { cardId: worstCard(ch.actionCardIds) } };
    }

    case 'ZERO_SETTLERS_RECOVERY': {
      const best = territoriesList(view).sort((a, b) => {
        const scoreT = (t) =>
          (settlersOf(t, me.color) === 0 ? 40 : 0) +
          t.groves * 20 -
          oppSettlersIn(t, me.color) * 5;
        return scoreT(b) - scoreT(a) || a.id.localeCompare(b.id);
      })[0];
      return { type: 'RESOLVE_CHOICE', payload: { territoryId: best.id } };
    }

    default:
      throw new Error(`Bot cannot resolve choice kind: ${ch.kind}`);
  }
}
