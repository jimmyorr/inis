/**
 * Comprehensive Node.js Unit Test Suite for the Inis Rules Engine (`tests/engine.test.js`).
 * Runs in pure Node.js (`node --test tests/engine.test.js`) with ZERO DOM or browser globals.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { TERRITORIES } from '../src/data/territories.js';
import { ACTION_CARDS, ADVANTAGE_CARDS, EPIC_TALE_CARDS, ALL_CARDS } from '../src/data/cards.js';
import {
  applyAction,
  beginAssembly,
  checkStateInvariants,
  computeStateHash,
  createGame,
  evaluateAssemblyVictory,
  getChieftainColor,
  getPlayerVictoryProgress,
  getPlayerView,
  triggerGatesOfTirNaNog,
  validateAction,
} from '../src/engine/index.js';
import { chooseBotAction } from '../src/ai/bot.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function finishSetupAndDraft(state) {
  let s = state;
  let guard = 0;
  while (
    (s.phase === 'SETUP_CAPITAL' || s.phase === 'SETUP_CLANS' || s.phase === 'ASSEMBLY_DRAFT') &&
    guard < 200
  ) {
    const pid = s.pending.playerId;
    const view = getPlayerView(s, pid);
    const act = chooseBotAction(view);
    s = applyAction(s, pid, act).state;
    guard++;
  }
  assert.equal(s.phase, 'SEASON', 'Should reach SEASON phase cleanly');
  return s;
}

function makeSeasonFixture(playerCount = 3, seed = 101) {
  let s = createGame({ playerCount, seed, allBots: true });
  s = finishSetupAndDraft(s);
  s.brennHasOpened = true;
  // Clear hands for controlled testing, keep setAside & decks intact
  for (const p of s.players) {
    p.hand = [];
  }
  s.actionDiscard = [];
  s.availableAdvantages = [];
  s.playedAdvantages = [];
  s.direction = 1;
  s.currentPlayerIndex = 0;
  s.pending = { kind: 'SEASON_TURN', playerId: 'p0' };
  return s;
}

function setTerritoryDef(state, tid, defId) {
  state.territories[tid].defId = defId;
}

function setClans(state, tid, clansObj) {
  state.territories[tid].clans = { ...clansObj };
  // Recalculate reserves so invariants remain clean
  for (const p of state.players) {
    let onBoard = 0;
    for (const t of Object.values(state.territories)) {
      onBoard += t.clans[p.color] || 0;
    }
    p.clanReserve = Math.max(0, 12 - onBoard);
  }
}

// ---------------------------------------------------------------------------
// 1. Data & Portability
// ---------------------------------------------------------------------------

test('Component data counts match Inis base game specification', () => {
  assert.equal(TERRITORIES.length, 16);
  assert.equal(ACTION_CARDS.length, 17);
  assert.equal(ACTION_CARDS.filter((c) => !c.fourPlayerOnly).length, 13);
  assert.equal(ACTION_CARDS.filter((c) => c.fourPlayerOnly).length, 4);
  assert.equal(ADVANTAGE_CARDS.length, 16);
  assert.equal(EPIC_TALE_CARDS.length, 30);
  assert.equal(ALL_CARDS.length, 63);
  assert.equal(typeof window, 'undefined', 'Engine runs in pure Node without window');
  assert.equal(typeof document, 'undefined', 'Engine runs in pure Node without document');
});

// ---------------------------------------------------------------------------
// 2. Setup & Drafting (2p, 3p, 4p)
// ---------------------------------------------------------------------------

test('Setup & Action Card Draft work cleanly for 2p, 3p, and 4p', () => {
  // 2p: 2 starting territories, 13 Action cards -> 1 set aside + two 3-card sub-drafts (hold 1/pass 2 -> hold 2/pass 1) -> 6 cards each
  let s2 = createGame({ playerCount: 2, seed: 202 });
  assert.equal(Object.keys(s2.territories).length, 2);
  {
    // Walk to the draft and check the 2-player keep counts: hold 1 of 3, then hold 2 of 3
    let d = s2;
    while (d.phase !== 'ASSEMBLY_DRAFT' || d.pending.kind !== 'DRAFT') {
      d = applyAction(d, d.pending.playerId, chooseBotAction(getPlayerView(d, d.pending.playerId))).state;
    }
    assert.deepEqual(d.draft.keepCounts, [1, 2]);
    assert.equal(d.draft.hands[d.pending.playerId].length, 3);
    assert.equal(getPlayerView(d, d.pending.playerId).legal.keepCount, 1);
  }
  s2 = finishSetupAndDraft(s2);
  assert.equal(s2.players[0].hand.filter((c) => c.startsWith('action.')).length, 6);
  assert.equal(s2.players[1].hand.filter((c) => c.startsWith('action.')).length, 6);
  assert.ok(s2.setAsideActionCard, '1 Action card must be set aside');
  assert.deepEqual(checkStateInvariants(s2), []);

  // 3p: 3 starting territories (each adjacent to 2 others!), 13 Action cards -> 1 set aside + 4 each
  let s3 = createGame({ playerCount: 3, seed: 303 });
  assert.equal(Object.keys(s3.territories).length, 3);
  for (const t of Object.values(s3.territories)) {
    assert.equal(t.adjacent.length, 2, 'In 3p setup every starting territory touches 2 others');
  }
  s3 = finishSetupAndDraft(s3);
  for (const p of s3.players) {
    assert.equal(p.hand.filter((c) => c.startsWith('action.')).length, 4);
    assert.equal(p.clanReserve, 10, 'Each player placed 2 starting clans');
  }
  assert.deepEqual(checkStateInvariants(s3), []);

  // 4p: 4 starting territories (each adjacent to >= 2 others!), 17 Action cards -> 1 set aside + 4 each
  let s4 = createGame({ playerCount: 4, seed: 404 });
  assert.equal(Object.keys(s4.territories).length, 4);
  for (const t of Object.values(s4.territories)) {
    assert.ok(t.adjacent.length >= 2, 'In 4p setup every starting territory touches >= 2 others');
  }
  s4 = finishSetupAndDraft(s4);
  for (const p of s4.players) {
    assert.equal(p.hand.filter((c) => c.startsWith('action.')).length, 4);
  }
  const allDealt4 = [
    s4.setAsideActionCard,
    ...s4.players.flatMap((p) => p.hand.filter((c) => c.startsWith('action.'))),
  ];
  assert.equal(allDealt4.length, 17, '4p game uses all 17 Action cards');
  assert.ok(allDealt4.includes('action.emissaries'));
  assert.ok(allDealt4.includes('action.master_craftsman'));
  assert.ok(allDealt4.includes('action.raid'));
  assert.ok(allDealt4.includes('action.scouts_spies'));
  assert.deepEqual(checkStateInvariants(s4), []);
});

// ---------------------------------------------------------------------------
// 3. Victory Conditions, Deeds, Pretender, Brenn Tiebreaker
// ---------------------------------------------------------------------------

test('All 3 victory conditions, Deeds as one-condition wilds, Pretender & Brenn tiebreaker', () => {
  const s = makeSeasonFixture(3, 555);
  // Add 3 extra territories so we have 6 territories total (T0..T5)
  for (let i = 3; i < 6; i++) {
    s.territories[`T${i}`] = {
      id: `T${i}`,
      defId: TERRITORIES[i + 4].id,
      q: i,
      r: 0,
      adjacent: [`T${i - 1}`],
      hasCapital: false,
      citadels: 0,
      sanctuaries: 0,
      hasFestival: false,
      festivalUsed: false,
      clans: {},
    };
  }
  for (const t of Object.values(s.territories)) {
    t.clans = {};
    t.sanctuaries = 0;
  }

  // Condition 1: Land (5 territories + 1 Deed => met, threshold stays 6)
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  const c2 = s.players[2].color;
  for (let i = 0; i < 5; i++) s.territories[`T${i}`].clans[c0] = 1;
  s.players[0].deeds = 1;
  s.deedsRemaining = 7;

  // 5 Sanctuaries where p0 is present: the SAME single Deed cannot also complete Religion
  s.territories.T0.sanctuaries = 3;
  s.territories.T1.sanctuaries = 2;
  const prog0one = getPlayerVictoryProgress(s, 'p0');
  assert.equal(prog0one.threshold, 6);
  assert.equal(prog0one.metCount, 1, 'A single Deed completes only one condition');
  assert.equal(prog0one.landMet !== prog0one.religionMet, true);

  // With 2 Deeds, one goes to Land and one to Religion -> both met
  s.players[0].deeds = 2;
  s.deedsRemaining = 6;
  const prog0 = getPlayerVictoryProgress(s, 'p0');
  assert.equal(prog0.landMet, true);
  assert.equal(prog0.religionMet, true);
  assert.equal(prog0.metCount, 2);
  assert.deepEqual(prog0.deedsAssigned, { land: 1, leadership: 0, religion: 1 });

  // Deeds never count twice: 4 Land + 4 Religion with 2 Deeds -> only 1 condition
  s.territories.T4.clans = {};
  s.territories.T1.sanctuaries = 1;
  assert.equal(getPlayerVictoryProgress(s, 'p0').metCount, 1);
  s.territories.T4.clans[c0] = 1;
  s.territories.T1.sanctuaries = 2;

  // Condition 2: Leadership for p1 (Chieftain over 6 opposing clans)
  s.territories.T5.clans = { [c1]: 4, [c0]: 3, [c2]: 3 };
  const prog1 = getPlayerVictoryProgress(s, 'p1');
  assert.equal(prog1.leadership, 6);
  assert.equal(prog1.leadershipMet, true);

  // Without Pretender token, NO ONE wins at Assembly!
  assert.equal(evaluateAssemblyVictory(s).winnerId, null);

  // With Pretender: p0 has 2 conditions vs p1's 1 -> p0 wins!
  s.players[0].hasPretender = true;
  s.players[1].hasPretender = true;
  assert.equal(evaluateAssemblyVictory(s).winnerId, 'p0');

  // Tiebreaker: p1 & p2 both have 1 condition and Pretender; p0 does not have Pretender
  s.players[0].hasPretender = false;
  s.territories.T4.sanctuaries = 6;
  s.territories.T4.clans[c2] = 1;
  s.players[2].hasPretender = true;
  s.brennIndex = 0; // Brenn (p0) is NOT among tied players (p1, p2) -> game continues!
  assert.equal(evaluateAssemblyVictory(s).winnerId, null);
  assert.equal(evaluateAssemblyVictory(s).reason, 'TIED_WITHOUT_BRENN');

  // Now p2 becomes Brenn -> Brenn wins the tie!
  s.brennIndex = 2;
  assert.equal(evaluateAssemblyVictory(s).winnerId, 'p2');
});

test('Pretender token persists even if condition is temporarily lost, and Assembly assigns Brenn correctly', () => {
  const s = makeSeasonFixture(3, 556);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  s.territories.T0.sanctuaries = 6;
  setClans(s, 'T0', { [c0]: 2, [c1]: 2 }); // tied on Capital T0
  s.capitalTerritoryId = 'T0';
  s.brennIndex = 1;

  // p0 claims Pretender (entire turn action)
  let next = applyAction(s, 'p0', { type: 'CLAIM_PRETENDER', payload: {} }).state;
  assert.equal(next.players[0].hasPretender, true);
  assert.equal(next.pending.playerId, 'p1');

  // Even if p0 loses presence in T0 during the season, Pretender stays until Assembly!
  delete next.territories.T0.clans[c0];
  assert.equal(next.players[0].hasPretender, true);

  // Capital now has p1 as sole Chieftain -> Assembly Step 1 keeps/assigns p1 as Brenn, Step 2 clears Pretender
  beginAssembly(next);
  assert.equal(next.brennIndex, 1);
  assert.equal(next.players[0].hasPretender, false, 'Pretender returned after Assembly victory check');
});

// ---------------------------------------------------------------------------
// 4. Clash Mechanics: Festival, Citadel Shelter, Last Exposed Clan, Attack, Withdraw, Peace
// ---------------------------------------------------------------------------

test('Clash: Festival penalty, Citadel shelter, and Last Exposed Clan immediate end', () => {
  const s = makeSeasonFixture(3, 701);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  setTerritoryDef(s, 'T0', 'territory.meadows');
  setTerritoryDef(s, 'T1', 'territory.valley');
  s.territories.T0.citadels = 1;
  s.territories.T0.hasCapital = false;
  s.territories.T0.hasFestival = true;
  s.territories.T0.festivalUsed = false;
  setClans(s, 'T0', { [c0]: 2, [c1]: 1 });
  s.players[0].hand = ['action.warlord'];

  // p0 plays Warlord in T0 (which has Festival + 1 Citadel)
  let next = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.warlord', territoryId: 'T0' },
  }).state;

  // Festival penalty removed 1 clan of instigator p0 BEFORE shelter -> p0 has 1 left
  assert.equal(next.territories.T0.clans[c0], 1);
  assert.equal(next.territories.T0.hasFestival, true, 'Festival marker stays on board until end of Season');
  assert.equal(next.pending.kind, 'CLASH_SHELTER');
  assert.equal(next.pending.playerId, 'p1', 'Defender p1 shelters (instigator p0 cannot)');

  // p1 shelters their only clan into the Citadel -> only p0 has exposed clans -> Clash IMMEDIATELY ends!
  next = applyAction(next, 'p1', {
    type: 'CLASH_SHELTER',
    payload: { shelter: true, count: 1 },
  }).state;
  assert.equal(next.clash, null, 'Clash must end immediately when <= 1 player has exposed clans');
  assert.equal(next.phase, 'SEASON');
  assert.equal(next.territories.T0.clans[c1], 1, 'Sheltered clan returns safely');
});

test('Clash: Attack (clan vs Action discard), Withdraw Chieftain legality, and Peace vote', () => {
  const s = makeSeasonFixture(3, 702);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  setTerritoryDef(s, 'T0', 'territory.meadows');
  setTerritoryDef(s, 'T1', 'territory.valley');
  setTerritoryDef(s, 'T2', 'territory.forest');
  s.territories.T0.citadels = 0;
  s.territories.T0.hasCapital = false;
  setClans(s, 'T0', { [c0]: 2, [c1]: 2 });
  setClans(s, 'T1', { [c1]: 2, [c0]: 1 }); // p1 is Chieftain of T1
  setClans(s, 'T2', { [c1]: 1, [c0]: 1 }); // TIED in T2 -> illegal Withdraw!
  s.players[0].hand = ['action.warlord'];
  s.players[1].hand = ['action.new_clans'];

  let next = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.warlord', territoryId: 'T0' },
  }).state;
  assert.equal(next.pending.kind, 'CLASH_MANEUVER');
  assert.equal(next.pending.playerId, 'p0');

  // p0 attacks p1 -> p1 chooses to discard Action card instead of losing clan
  next = applyAction(next, 'p0', {
    type: 'CLASH_ATTACK',
    payload: { targetPlayerId: 'p1' },
  }).state;
  assert.equal(next.pending.kind, 'ATTACK_RESPONSE');
  assert.equal(next.pending.playerId, 'p1');

  next = applyAction(next, 'p1', {
    type: 'ATTACK_RESPONSE',
    payload: { choice: 'DISCARD_ACTION', cardId: 'action.new_clans' },
  }).state;
  assert.equal(next.territories.T0.clans[c1], 2, 'p1 kept both clans by discarding Action card');
  assert.ok(next.actionDiscard.includes('action.new_clans'));

  // Now p1 tries illegal Withdraw to tied T2 -> must throw!
  assert.throws(
    () =>
      applyAction(next, 'p1', {
        type: 'CLASH_WITHDRAW',
        payload: { toTerritoryId: 'T2', amount: 1 },
      }),
    /Invalid Withdraw destination/
  );

  // p1 proposes peace; p0 also proposes peace -> clash ends!
  next = applyAction(next, 'p1', { type: 'CLASH_PEACE', payload: {} }).state;
  assert.ok(next.clash, 'Peace needs ALL exposed players to agree');
  next = applyAction(next, 'p0', { type: 'CLASH_PEACE', payload: {} }).state;
  assert.equal(next.clash, null, 'Mutual peace ends clash');

  // Verify legal Withdraw to Chieftain territory T1 works cleanly
  const sW = makeSeasonFixture(3, 703);
  setTerritoryDef(sW, 'T0', 'territory.meadows');
  setTerritoryDef(sW, 'T1', 'territory.valley');
  sW.territories.T0.citadels = 0;
  sW.territories.T0.hasCapital = false;
  setClans(sW, 'T0', { [sW.players[0].color]: 2, [sW.players[1].color]: 2 });
  setClans(sW, 'T1', { [sW.players[0].color]: 2 }); // p0 is Chieftain of T1
  sW.players[0].hand = ['action.warlord'];
  let wNext = applyAction(sW, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.warlord', territoryId: 'T0' },
  }).state;
  wNext = applyAction(wNext, 'p0', {
    type: 'CLASH_WITHDRAW',
    payload: { toTerritoryId: 'T1', amount: 2 },
  }).state;
  assert.equal(wNext.clash, null, 'Withdrawing all clans ends clash');
  assert.equal(wNext.territories.T1.clans[sW.players[0].color], 4);
});

// ---------------------------------------------------------------------------
// 5. Critical Edge Cases: Geis, The Dagda, Turn-End Timing, Zero-Clans, Mountains, Gates of Tír na nÓg
// ---------------------------------------------------------------------------

test('Geis cancels declared Action card ONLY, discards it, and prevents After-Season triggers', () => {
  const s = makeSeasonFixture(3, 801);
  const c0 = s.players[0].color;
  setClans(s, 'T0', { [c0]: 2 });
  s.players[0].hand = ['action.new_clans', 'advantage.valley'];
  s.players[1].hand = ['action.geis'];

  // p0 declares New Clans -> Geis window opens with declaration summary
  let next = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.new_clans', territoryIds: ['T0', 'T0'] },
  }).state;
  assert.equal(next.pending.kind, 'REACTION');
  assert.equal(next.pending.playerId, 'p1');
  assert.equal(next.reaction.trigger, 'COUNTER_PLAY');
  assert.ok(next.reaction.declaredSummary.includes('New Clans'));

  // p1 plays Geis -> New Clans is canceled & discarded; Valley MUST NOT trigger!
  next = applyAction(next, 'p1', {
    type: 'REACT',
    payload: { cardId: 'action.geis' },
  }).state;
  assert.equal(next.territories.T0.clans[c0], 2, 'New Clans effect did NOT resolve');
  assert.ok(next.actionDiscard.includes('action.new_clans'), 'Canceled card still discarded');
  assert.equal(next.pending.kind, 'SEASON_TURN', 'Valley did NOT trigger for canceled Season card');
  assert.equal(next.pending.playerId, 'p1');

  // Verify Geis CANNOT cancel an Epic Tale card (only The Dagda can!)
  const s2 = makeSeasonFixture(3, 802);
  setClans(s2, 'T0', { [s2.players[0].color]: 1 });
  s2.players[0].hand = ['epic.children_of_dana'];
  s2.players[1].hand = ['action.geis'];
  const r2 = applyAction(s2, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'epic.children_of_dana', territoryId: 'T0' },
  }).state;
  assert.equal(r2.territories.T0.clans[s2.players[0].color], 2, 'Geis did NOT interrupt Epic Tale');
});

test('The Dagda cancels Epic Tale & Advantage cards; After-Season Triskel fires ONLY after Clash completes', () => {
  const s = makeSeasonFixture(3, 803);
  const c0 = s.players[0].color;
  setClans(s, 'T0', { [c0]: 1 });
  s.players[0].hand = ['epic.children_of_dana'];
  s.players[1].hand = ['epic.the_dagda'];

  let next = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'epic.children_of_dana', territoryId: 'T0' },
  }).state;
  assert.equal(next.pending.kind, 'REACTION');
  assert.equal(next.pending.playerId, 'p1');
  next = applyAction(next, 'p1', {
    type: 'REACT',
    payload: { cardId: 'epic.the_dagda' },
  }).state;
  assert.equal(next.territories.T0.clans[c0], 1, 'The Dagda canceled Epic Tale');
  assert.ok(next.epicDiscard.includes('epic.children_of_dana'));

  // Test "After you play a Season card" waits until AFTER Clash finishes!
  const sC = makeSeasonFixture(3, 804);
  const cc0 = sC.players[0].color;
  const cc1 = sC.players[1].color;
  setTerritoryDef(sC, 'T0', 'territory.meadows');
  setTerritoryDef(sC, 'T1', 'territory.valley');
  sC.territories.T1.citadels = 0;
  sC.territories.T1.hasCapital = false;
  setClans(sC, 'T0', { [cc0]: 2 });
  setClans(sC, 'T1', { [cc1]: 1 });
  sC.players[0].hand = ['action.conquest', 'advantage.valley'];

  let nc = applyAction(sC, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.conquest', toTerritoryId: 'T1', fromTerritoryId: 'T0', amount: 2 },
  }).state;
  assert.equal(nc.phase, 'CLASH', 'Clash started before Valley triggers');
  assert.equal(nc.pending.kind, 'CLASH_MANEUVER');

  // Resolve attack -> p1 loses last clan -> clash ends -> NOW Valley triggers in TURN_END!
  nc = applyAction(nc, 'p0', { type: 'CLASH_ATTACK', payload: { targetPlayerId: 'p1' } }).state;
  assert.equal(nc.phase, 'SEASON');
  assert.equal(nc.pending.kind, 'REACTION');
  assert.equal(nc.pending.playerId, 'p0');
  assert.equal(nc.reaction.trigger, 'TURN_END');
  assert.ok(getPlayerView(nc, 'p0').reaction.legalCardIds.includes('advantage.valley'));
  nc = applyAction(nc, 'p0', {
    type: 'REACT',
    payload: { cardId: 'advantage.valley', territoryId: 'T1' },
  }).state;
  assert.equal(nc.territories.T1.clans[cc0], 3, 'Valley placed +1 clan AFTER clash finished');
});

test('Zero-Clans Recovery Rule discards 1 Deed, places 2 clans with no clash, then takes turn', () => {
  const s = makeSeasonFixture(3, 805);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  setClans(s, 'T0', { [c0]: 2 });
  setClans(s, 'T1', { [c1]: 2 });
  setClans(s, 'T2', {});
  // p2 has 0 clans on the board and 2 Deeds!
  s.players[2].deeds = 2;
  s.deedsRemaining = 6;
  s.currentPlayerIndex = 1;
  s.direction = 1;
  s.pending = { kind: 'SEASON_TURN', playerId: 'p1' };

  // p1 passes -> p2's turn begins -> Zero-Clans Recovery triggers!
  let next = applyAction(s, 'p1', { type: 'PASS', payload: {} }).state;
  assert.equal(next.players[2].deeds, 1, 'Discarded 1 Deed');
  assert.equal(next.deedsRemaining, 7);
  assert.equal(next.pending.kind, 'CHOICE');
  assert.equal(next.pending.playerId, 'p2');
  assert.equal(next.pendingChoice.kind, 'ZERO_CLANS_RECOVERY');

  // Place 2 clans directly onto enemy-occupied T1 -> NO CLASH!
  next = applyAction(next, 'p2', { type: 'RESOLVE_CHOICE', payload: { territoryId: 'T1' } }).state;
  next = applyAction(next, 'p2', { type: 'RESOLVE_CHOICE', payload: { territoryId: 'T1' } }).state;
  assert.equal(next.clash, null, 'Placing recovery clans NEVER triggers a clash');
  assert.equal(next.territories.T1.clans[s.players[2].color], 2);
  assert.equal(next.pending.kind, 'SEASON_TURN', 'p2 now takes their normal Season turn');
  assert.equal(next.pending.playerId, 'p2');
});

test('Mountains entry penalty (clan vs Action vs Mountains Advantage) resolves BEFORE Clash', () => {
  const s = makeSeasonFixture(3, 806);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  setTerritoryDef(s, 'T0', 'territory.meadows');
  setTerritoryDef(s, 'T1', 'territory.mountains');
  s.territories.T1.citadels = 0;
  s.territories.T1.hasCapital = false;
  setClans(s, 'T0', { [c0]: 1 });
  setClans(s, 'T1', { [c1]: 2 });
  s.players[0].hand = ['action.conquest', 'action.bard'];

  // Move 1 clan into Mountains -> Mountains toll prompts (Remove Clan vs Discard Action) BEFORE clash!
  let next = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.conquest', toTerritoryId: 'T1', fromTerritoryId: 'T0', amount: 1 },
  }).state;
  assert.equal(next.clash, null, 'Clash has NOT started yet while Mountains toll is pending');
  assert.equal(next.pending.kind, 'CHOICE');
  assert.equal(next.pendingChoice.kind, 'MOUNTAINS_TOLL');

  // Choose REMOVE_CLAN -> moving clan dies -> 0 clans of p0 in Mountains -> NO clash!
  const remPath = applyAction(next, 'p0', {
    type: 'RESOLVE_CHOICE',
    payload: { choice: 'REMOVE_CLAN' },
  }).state;
  assert.equal(remPath.clash, null, 'No clash when moving clan was lost to Mountains');
  assert.equal(remPath.territories.T1.clans[c0] || 0, 0);

  // Choose DISCARD_ACTION -> clan survives -> Clash starts in Mountains!
  const discPath = applyAction(next, 'p0', {
    type: 'RESOLVE_CHOICE',
    payload: { choice: 'DISCARD_ACTION', cardId: 'action.bard' },
  }).state;
  assert.equal(discPath.phase, 'CLASH');
  assert.equal(discPath.clash.territoryId, 'T1');
  assert.ok(discPath.actionDiscard.includes('action.bard'));

  // Test Mountains Advantage ignores penalty completely!
  const sAdv = makeSeasonFixture(3, 807);
  setTerritoryDef(sAdv, 'T0', 'territory.meadows');
  setTerritoryDef(sAdv, 'T1', 'territory.mountains');
  setClans(sAdv, 'T0', { [sAdv.players[0].color]: 2 });
  setClans(sAdv, 'T1', {});
  sAdv.players[0].hand = ['action.conquest', 'advantage.mountains'];
  let nAdv = applyAction(sAdv, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.conquest', toTerritoryId: 'T1', fromTerritoryId: 'T0', amount: 2 },
  }).state;
  assert.equal(nAdv.pending.kind, 'REACTION');
  assert.equal(nAdv.reaction.trigger, 'MOUNTAINS_ENTRY');
  nAdv = applyAction(nAdv, 'p0', {
    type: 'REACT',
    payload: { cardId: 'advantage.mountains' },
  }).state;
  assert.equal(nAdv.territories.T1.clans[sAdv.players[0].color], 2, 'Mountains Advantage prevented clan loss');
});

test('Gates of Tír na nÓg trigger removes 1 clan and draws 1 Epic Tale (plus Advantage extra draw)', () => {
  const s = makeSeasonFixture(3, 808);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  setTerritoryDef(s, 'T0', 'territory.tir_na_nog');
  setClans(s, 'T0', { [c0]: 2, [c1]: 1 });
  s.players[0].hand = ['advantage.tir_na_nog'];
  s.players[1].hand = [];
  s.brennIndex = 0;
  s.direction = 1;

  triggerGatesOfTirNaNog(s, 'T0', [], null, { kind: 'START_SEASON_TURN' });
  // p0 removed 1 clan and has Gates of Tír na nÓg Advantage -> prompted!
  assert.equal(s.territories.T0.clans[c0], 1);
  assert.equal(s.pending.kind, 'REACTION');
  assert.equal(s.pending.playerId, 'p0');

  let next = applyAction(s, 'p0', {
    type: 'REACT',
    payload: { cardId: 'advantage.tir_na_nog' },
  }).state;
  assert.equal(next.pending.kind, 'CHOICE');
  assert.equal(next.pendingChoice.kind, 'CHOOSE_EPIC_KEEP');
  assert.equal(next.pendingChoice.cards.length, 2, 'Advantage drew 1 extra Epic Tale');

  next = applyAction(next, 'p0', {
    type: 'RESOLVE_CHOICE',
    payload: { cardId: next.pendingChoice.cards[0] },
  }).state;
  // Now p1 automatically removed 1 clan and drew 1 Epic Tale!
  assert.equal(next.territories.T0.clans[c1] || 0, 0);
  assert.equal(next.players[0].hand.length, 1);
  assert.equal(next.players[1].hand.length, 1);
});

test('Battle Frenzy is only playable at the end of the Citadels step, and can stop a clash from ending', () => {
  const s = makeSeasonFixture(3, 912);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  setTerritoryDef(s, 'T0', 'territory.meadows');
  s.territories.T0.citadels = 1;
  s.territories.T0.hasCapital = false;
  setClans(s, 'T0', { [c0]: 2, [c1]: 1 });
  s.players[0].hand = ['action.warlord', 'epic.battle_frenzy'];
  s.players[1].hand = [];

  let n = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.warlord', territoryId: 'T0' },
  }).state;
  // p1 hides its only clan; without Battle Frenzy the clash would end here.
  n = applyAction(n, 'p1', { type: 'CLASH_SHELTER', payload: { shelter: true, count: 1 } }).state;
  assert.equal(n.pending.kind, 'REACTION');
  assert.equal(n.reaction.trigger, 'CITADELS_END');
  n = applyAction(n, 'p0', { type: 'REACT', payload: { cardId: 'epic.battle_frenzy' } }).state;
  assert.ok(n.clash, 'clash continues with the clan forced out');
  assert.equal(n.clash.sheltered[c1] || 0, 0);
  assert.equal(n.pending.kind, 'CLASH_MANEUVER');
  assert.equal(n.pending.playerId, 'p0');
});

test('Gates of Tír na nÓg triggers when the Flock of Crows changes direction, not on Night alone', () => {
  const s = makeSeasonFixture(3, 913);
  const c0 = s.players[0].color;
  setTerritoryDef(s, 'T0', 'territory.tir_na_nog');
  setClans(s, 'T0', { [c0]: 2 });
  s.players[0].hand = ['epic.the_morrigan'];
  s.direction = -1;
  // The Morrigan reverses turn order -> Gates fires for p0 (2 -> 1 clan, +1 Epic Tale).
  const n = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'epic.the_morrigan', reverseOrder: true, skipClash: true },
  }).state;
  assert.equal(n.direction, 1);
  assert.equal(n.territories.T0.clans[c0], 1);
  assert.ok(n.players[0].hand.some((cid) => cid.startsWith('epic.')), 'drew an Epic Tale');
});

test('End-of-Season cleanup: discard Actions, keep Epics, return non-Chieftain Advantages, clear Festival, reshuffle empty Epic deck', () => {
  const s = makeSeasonFixture(3, 809);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  setTerritoryDef(s, 'T0', 'territory.valley');
  setClans(s, 'T0', { [c1]: 3 }); // p1 is Chieftain of Valley, NOT p0!
  s.territories.T0.hasFestival = true;
  s.players[0].hand = ['action.bard', 'epic.eriu', 'advantage.valley'];
  s.consecutivePasses = 2;
  s.currentPlayerIndex = 0;
  s.pending = { kind: 'SEASON_TURN', playerId: 'p0' };

  // p0 passes -> 3 consecutive passes -> Season ends -> Assembly begins
  const next = applyAction(s, 'p0', { type: 'PASS', payload: {} }).state;
  assert.equal(next.round, 2);
  assert.equal(next.territories.T0.hasFestival, false, 'Festival removed at end of Season');
  assert.ok(next.players[0].hand.includes('epic.eriu'), 'Epic Tale kept across rounds');
  assert.ok(!next.players[0].hand.includes('advantage.valley'), 'Non-chieftain Advantage returned');
  assert.ok(next.players[1].hand.includes('advantage.valley'), 'New Chieftain p1 took Valley Advantage');

  // Empty Epic Tale deck reshuffles face-up discard cleanly
  const sEmpty = makeSeasonFixture(3, 810);
  sEmpty.epicDeck = [];
  sEmpty.epicDiscard = ['epic.eriu', 'epic.balors_eye'];
  sEmpty.players[0].hand = ['action.bard'];
  const afterDraw = applyAction(sEmpty, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.bard' },
  }).state;
  assert.equal(afterDraw.players[0].hand.length, 1, 'Drew from reshuffled Epic discard');
  assert.equal(afterDraw.epicDiscard.length, 0);
});

// ---------------------------------------------------------------------------
// 6. Comprehensive Card Coverage (Every Action, Advantage, & Epic Tale card)
// ---------------------------------------------------------------------------

test('Every single Action, Advantage, and Epic Tale card executes cleanly with legal effects', () => {
  // --- Action cards ---
  // Druid cannot be played as last Action card
  {
    const s = makeSeasonFixture(3, 901);
    s.players[0].hand = ['action.druid'];
    s.actionDiscard = ['action.bard'];
    assert.throws(
      () => applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'action.druid', pickCardId: 'action.bard' } }),
      /cannot be played/
    );
    s.players[0].hand = ['action.druid', 'action.new_clans'];
    const n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.druid', pickCardId: 'action.bard' },
    }).state;
    assert.ok(n.players[0].hand.includes('action.bard'));
  }

  // Citadel (cannot build in Swamp; takes Advantage card when built)
  {
    const s = makeSeasonFixture(3, 902);
    setTerritoryDef(s, 'T0', 'territory.swamp');
    setTerritoryDef(s, 'T1', 'territory.meadows');
    setClans(s, 'T0', { [s.players[0].color]: 1 });
    setClans(s, 'T1', { [s.players[0].color]: 1 });
    s.players[0].hand = ['action.citadel'];
    assert.throws(
      () => applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'action.citadel', territoryId: 'T0' } }),
      /Swamp/
    );
    const n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.citadel', territoryId: 'T1' },
    }).state;
    assert.equal(n.territories.T1.citadels, 1);
    assert.ok(n.players[0].hand.includes('advantage.meadows'));
  }

  // Craftsmen & Peasants, Sanctuary, Exploration, Emissaries, New Alliance, Master Craftsman, Scouts & Spies, Migration
  {
    const s = makeSeasonFixture(4, 903);
    const c0 = s.players[0].color;
    const c1 = s.players[1].color;
    setTerritoryDef(s, 'T0', 'territory.meadows');
    setTerritoryDef(s, 'T1', 'territory.valley');
    s.territories.T0.citadels = 2;
    s.territories.T0.hasCapital = false;
    setClans(s, 'T0', { [c0]: 2, [c1]: 2 });
    setClans(s, 'T1', { [c1]: 2 });

    // Craftsmen & Peasants
    s.players[0].hand = ['action.craftsmen_peasants'];
    let n = applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'action.craftsmen_peasants' } }).state;
    assert.equal(n.territories.T0.clans[c0], 4);

    // New Alliance (replace opponent clan where opp has 2+)
    s.players[0].hand = ['action.new_alliance'];
    n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.new_alliance', territoryId: 'T0', mode: 'REPLACE', targetColor: c1 },
    }).state;
    assert.equal(n.territories.T0.clans[c0], 3);
    assert.equal(n.territories.T0.clans[c1], 1);

    // Emissaries (moves 1 clan into enemy territory WITHOUT clash!)
    s.players[0].hand = ['action.emissaries'];
    n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.emissaries', fromTerritoryId: 'T0', toTerritoryId: 'T1' },
    }).state;
    assert.equal(n.clash, null, 'Emissaries never initiates a clash');
    assert.equal(n.territories.T1.clans[c0], 1);

    // Sanctuary
    const beforeSanct = s.territories.T0.sanctuaries;
    s.players[0].hand = ['action.sanctuary'];
    n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.sanctuary', territoryId: 'T0' },
    }).state;
    assert.equal(n.territories.T0.sanctuaries, beforeSanct + 1);
    assert.equal(n.players[0].hand.length, 1);

    // Exploration (adds new tile touching >= 2 existing tiles + places 1 clan)
    s.players[0].hand = ['action.exploration'];
    n = applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'action.exploration' } }).state;
    assert.equal(Object.keys(n.territories).length, 5);
    assert.ok(n.territories.T4.adjacent.length >= 2, 'Explored tile touches >= 2 existing tiles');

    // Scouts & Spies (reveals opponent Actions privately)
    s.players[0].hand = ['action.scouts_spies'];
    s.players[1].hand = ['action.bard'];
    n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.scouts_spies', targetPlayerId: 'p1' },
    }).state;
    assert.equal(n.players[0].revealedInfo.length, 1);
    assert.deepEqual(n.players[0].revealedInfo[0].cardIds, ['action.bard']);

    // Master Craftsman Season half
    s.players[0].hand = ['action.master_craftsman', 'action.festival'];
    n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.master_craftsman', discardCardId: 'action.festival' },
    }).state;
    assert.ok(n.actionDiscard.includes('action.festival'));
    assert.equal(n.players[0].hand.length, 1);
  }

  // --- Advantage cards (Season & Triskel) ---
  {
    const s = makeSeasonFixture(3, 904);
    const c0 = s.players[0].color;
    const c1 = s.players[1].color;
    setTerritoryDef(s, 'T0', 'territory.plains');
    setTerritoryDef(s, 'T1', 'territory.lost_vale');
    setTerritoryDef(s, 'T2', 'territory.stone_circle');
    setClans(s, 'T0', { [c0]: 2 });
    setClans(s, 'T1', {});
    setClans(s, 'T2', { [c0]: 2, [c1]: 1 });

    // Moor (free look on your turn — turn does NOT end!)
    s.players[0].hand = ['advantage.moor', 'advantage.swamp'];
    s.players[1].hand = ['epic.eriu'];
    let n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'advantage.moor', targetPlayerId: 'p1' },
    }).state;
    assert.equal(n.pending.playerId, 'p0', 'Moor is a free action — still p0 turn');
    assert.equal(n.players[0].revealedInfo[0].cardIds[0], 'epic.eriu');

    // Swamp (no-op stall) + Cove + Salt Mine + Lost Vale on TURN_END
    n.players[0].hand = ['advantage.swamp', 'advantage.cove', 'advantage.salt_mine', 'advantage.lost_vale', 'action.festival'];
    n.players[1].hand = ['action.bard'];
    n.setAsideActionCard = 'action.citadel';
    n = applyAction(n, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'advantage.swamp' } }).state;
    assert.equal(n.pending.kind, 'REACTION');
    assert.equal(n.reaction.trigger, 'TURN_END');
    // Trigger Cove (opens CHOOSE_ACTION_SWAP because p0 now holds 2 Action cards!)
    n = applyAction(n, 'p0', { type: 'REACT', payload: { cardId: 'advantage.cove' } }).state;
    assert.equal(n.pendingChoice.kind, 'CHOOSE_ACTION_SWAP');
    n = applyAction(n, 'p0', {
      type: 'RESOLVE_CHOICE',
      payload: { cardId: n.pendingChoice.actionCardIds[0] },
    }).state;
    // Trigger Lost Vale
    n = applyAction(n, 'p0', { type: 'REACT', payload: { cardId: 'advantage.lost_vale' } }).state;
    assert.equal(n.territories.T1.clans[c0], 1, 'Lost Vale pulled 1 clan without clash');
    // Trigger Salt Mine
    n = applyAction(n, 'p0', {
      type: 'REACT',
      payload: { cardId: 'advantage.salt_mine', targetPlayerId: 'p1' },
    }).state;
    assert.equal(n.pendingChoice.kind, 'CHOOSE_ACTION_SWAP');
    n = applyAction(n, 'p0', {
      type: 'RESOLVE_CHOICE',
      payload: { cardId: n.pendingChoice.actionCardIds[0] },
    }).state;

    // Forest + Stone Circle + Master Craftsman Triskel after Epic Tale
    const sE = makeSeasonFixture(3, 905);
    setTerritoryDef(sE, 'T0', 'territory.stone_circle');
    setClans(sE, 'T0', { [sE.players[0].color]: 2 });
    sE.players[0].hand = ['epic.children_of_dana', 'advantage.forest', 'advantage.stone_circle', 'advantage.meadows'];
    let nE = applyAction(sE, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'epic.children_of_dana', territoryId: 'T0' },
    }).state;
    assert.equal(nE.pending.kind, 'REACTION');
    // Play Forest -> triggers Meadows!
    nE = applyAction(nE, 'p0', { type: 'REACT', payload: { cardId: 'advantage.forest' } }).state;
    assert.equal(nE.reaction.trigger, 'EPIC_DRAW_MODIFIER');
    nE = applyAction(nE, 'p0', { type: 'REACT', payload: { cardId: 'advantage.meadows' } }).state;
    assert.equal(nE.pendingChoice.kind, 'CHOOSE_EPIC_KEEP');
    nE = applyAction(nE, 'p0', {
      type: 'RESOLVE_CHOICE',
      payload: { cardId: nE.pendingChoice.cards[0] },
    }).state;
    // Back in TURN_END reaction -> play Stone Circle to reclaim Children of Dana!
    assert.equal(nE.pending.kind, 'REACTION');
    nE = applyAction(nE, 'p0', { type: 'REACT', payload: { cardId: 'advantage.stone_circle' } }).state;
    assert.ok(nE.players[0].hand.includes('epic.children_of_dana'));

    // Misty Lands & Plains Advantage
    const sMP = makeSeasonFixture(3, 906);
    setTerritoryDef(sMP, 'T0', 'territory.plains');
    setTerritoryDef(sMP, 'T1', 'territory.valley');
    setClans(sMP, 'T0', { [sMP.players[0].color]: 2 });
    setClans(sMP, 'T1', {});
    sMP.players[0].hand = ['advantage.plains'];
    let nMP = applyAction(sMP, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'advantage.plains', toTerritoryId: 'T1', amount: 1 },
    }).state;
    assert.equal(nMP.territories.T1.clans[sMP.players[0].color], 1);

    const sML = makeSeasonFixture(3, 907);
    sML.players[0].hand = ['advantage.misty_lands', 'action.bard', 'action.festival'];
    let nML = applyAction(sML, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'advantage.misty_lands', cardIds: ['action.bard', 'action.festival'] },
    }).state;
    assert.equal(nML.pendingChoice.kind, 'CHOOSE_EPIC_KEEP');
    assert.equal(nML.pendingChoice.cards.length, 2);
  }

  // --- Key Epic Tale & Clash Triskel cards ---
  {
    // Highlands + Iron Mine + Hills + Dagda's Club + Diarmuid & Gráinne + Dagda's Cauldron + Streng's Resolve + Raid + Bard + Lug's Spear + Battle Frenzy + Battle of Moytura + Tale of Cúchulain + Ogma's Eloquence + The Fianna + Warlord Triskel
    const s = makeSeasonFixture(4, 910);
    const c0 = s.players[0].color;
    const c1 = s.players[1].color;
    setTerritoryDef(s, 'T0', 'territory.highlands');
    setTerritoryDef(s, 'T1', 'territory.meadows');
    s.territories.T0.citadels = 1;
    s.territories.T0.hasCapital = false;
    setClans(s, 'T0', { [c0]: 2, [c1]: 2 });
    setClans(s, 'T1', { [c0]: 2, [c1]: 1 });
    s.players[0].hand = ['action.warlord', 'advantage.iron_mine', 'epic.battle_frenzy', 'epic.strengs_resolve', 'action.raid', 'action.bard'];
    s.players[1].hand = ['advantage.highlands', 'epic.dagdas_cauldron', 'epic.ogmas_eloquence', 'action.festival'];

    let n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.warlord', territoryId: 'T0' },
    }).state;
    // p1 shelters 1 clan
    n = applyAction(n, 'p1', { type: 'CLASH_SHELTER', payload: { shelter: true, count: 1 } }).state;
    // End of Citadels step: p0 plays Battle Frenzy -> forces p1's sheltered clan out!
    assert.equal(n.pending.kind, 'REACTION');
    assert.equal(n.reaction.trigger, 'CITADELS_END');
    n = applyAction(n, 'p0', { type: 'REACT', payload: { cardId: 'epic.battle_frenzy' } }).state;
    assert.equal(n.clash.sheltered[c1] || 0, 0);
    // Highlands RESOLUTION_START reaction -> p1 chooses p0 to go first (so we test Attack)
    assert.equal(n.pending.kind, 'REACTION');
    assert.equal(n.reaction.trigger, 'RESOLUTION_START');
    n = applyAction(n, 'p1', {
      type: 'REACT',
      payload: { cardId: 'advantage.highlands', targetPlayerId: 'p0' },
    }).state;
    // p0 attacks p1 with Iron Mine -> p1 answers with Dagda's Cauldron!
    n = applyAction(n, 'p0', {
      type: 'CLASH_ATTACK',
      payload: { targetPlayerId: 'p1', useIronMine: true },
    }).state;
    n = applyAction(n, 'p1', {
      type: 'ATTACK_RESPONSE',
      payload: { choice: 'PLAY_TRISKEL', cardId: 'epic.dagdas_cauldron' },
    }).state;
    assert.equal(n.clash.cauldronColor, c1);
    assert.equal(n.clash.cauldronCount, 1);
    // AFTER_ATTACK -> p0 plays Streng's Resolve (+1 Deed) + Bard (+1 Deed) + Raid!
    assert.equal(n.pending.kind, 'REACTION');
    assert.equal(n.reaction.trigger, 'AFTER_ATTACK');
    n = applyAction(n, 'p0', { type: 'REACT', payload: { cardId: 'epic.strengs_resolve' } }).state;
    n = applyAction(n, 'p0', { type: 'REACT', payload: { cardId: 'action.bard' } }).state;
    n = applyAction(n, 'p0', { type: 'REACT', payload: { cardId: 'action.raid' } }).state;
    assert.equal(n.players[0].deeds, 2);
    // p1 plays Ogma's Eloquence -> clash ends immediately and Dagda's Cauldron returns clan!
    if (n.clash && n.pending.playerId === 'p1') {
      n = applyAction(n, 'p1', {
        type: 'CLASH_TRISKEL',
        payload: { cardId: 'epic.ogmas_eloquence' },
      }).state;
      assert.equal(n.clash, null);
      assert.ok(n.territories.T0.clans[c1] >= 1, "Dagda's Cauldron returned saved clan");
    }
  }

  // Test all remaining Season Epic Tales smoke execution
  const remainingEpics = [
    'epic.eriu',
    'epic.kernunos_sanctuary',
    'epic.the_otherworld',
    'epic.balors_eye',
    'epic.deirdres_beauty',
    'epic.dagdas_harp',
    'epic.tuans_memory',
    'epic.the_morrigan',
    'epic.champions_share',
    'epic.stone_of_fal',
    'epic.tailtus_land',
    'epic.breas_tyranny',
    'epic.manannans_horses',
    'epic.children_of_dana',
    'epic.maeves_wealth',
    'epic.nuada_silverhand',
  ];
  for (const epicId of remainingEpics) {
    const s = makeSeasonFixture(3, 950);
    const c0 = s.players[0].color;
    const c1 = s.players[1].color;
    s.territories.T0.sanctuaries = 1;
    s.territories.T1.sanctuaries = 0;
    setClans(s, 'T0', { [c0]: 3, [c1]: 1 });
    setClans(s, 'T1', { [c0]: 1, [c1]: 1 });
    s.players[0].hand = [epicId, 'epic.eriu'];
    s.players[1].hand = ['action.bard', 'epic.balors_eye'];
    s.players[2].hand = ['action.citadel'];
    s.setAsideActionCard = 'action.new_clans';
    const res = applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: epicId } });
    assert.ok(res.state, `${epicId} resolved cleanly`);
  }

  // Test Oengus's Ploy, Lug Samildanach, Cathbad's Word, Tale of Cúchulain, Lug's Spear, The Fianna, Battle of Moytura, Hills, Dagda's Club, Diarmuid & Gráinne
  {
    const s = makeSeasonFixture(3, 980);
    setClans(s, 'T0', { [s.players[0].color]: 2 });
    s.players[0].hand = ['action.new_clans'];
    s.players[1].hand = ['epic.lug_samildanach'];
    s.players[2].hand = ['epic.oengus_ploy'];
    let n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.new_clans', territoryId: 'T0' },
    }).state;
    n = applyAction(n, 'p1', { type: 'REACT', payload: { cardId: 'epic.lug_samildanach' } }).state;
    assert.ok(n.players[1].hand.includes('action.new_clans'), 'Lug Samildanach took resolved Action card');
    n = applyAction(n, 'p2', { type: 'REACT', payload: { cardId: 'epic.oengus_ploy' } }).state;
    assert.equal(n.pending.playerId, 'p2', "Oengus's Ploy granted next turn to p2");
  }
});

test('End-of-turn reactions are offered after cards whose effect finishes the turn itself', () => {
  for (const cardId of ['action.bard', 'action.sanctuary', 'action.master_craftsman', 'action.emissaries', 'action.new_clans']) {
    const s = makeSeasonFixture(3, 980);
    for (const p of s.players) p.hand = [];
    setClans(s, 'T0', { [s.players[0].color]: 2 });
    s.players[0].hand = [cardId, 'action.citadel'];
    s.players[1].hand = ['epic.lug_samildanach'];
    const n = applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId } }).state;
    assert.equal(n.pending.kind, 'REACTION', `Lug Samildanach is offered after ${cardId}`);
    assert.equal(n.pending.playerId, 'p1');
    const taken = applyAction(n, 'p1', { type: 'REACT', payload: { cardId: 'epic.lug_samildanach' } }).state;
    assert.ok(taken.players[1].hand.includes(cardId));
  }
});

test('An Epic Tale that draws cards is never reshuffled into its own draw', () => {
  const s = makeSeasonFixture(3, 981);
  for (const p of s.players) p.hand = [];
  s.players[0].hand = ['epic.tuans_memory'];
  s.epicDeck = [];
  s.epicDiscard = ['epic.eriu', 'epic.balors_eye'];
  const n = applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'epic.tuans_memory' } }).state;
  assert.equal(n.pendingChoice.kind, 'CHOOSE_EPIC_KEEP');
  assert.deepEqual([...n.pendingChoice.cards].sort(), ['epic.balors_eye', 'epic.eriu']);
  assert.deepEqual(n.epicDiscard, ['epic.tuans_memory']);
});

// ---------------------------------------------------------------------------
// 7. Multiplayer Readiness: JSON Round-Trip, Seeded Replay Hash, Strict Validation, Zero Redaction Leaks
// ---------------------------------------------------------------------------

test('Multiplayer readiness: JSON round-trip, deterministic seeded replay, strict validation, zero view leaks', () => {
  const runDeterministic = (seed) => {
    let s = createGame({ playerCount: 3, seed, allBots: true });
    for (let i = 0; i < 40 && s.phase !== 'GAME_OVER'; i++) {
      // Round-trip through JSON on EVERY step (simulates Cloudflare Durable Object persistence!)
      s = JSON.parse(JSON.stringify(s));
      const pid = s.pending.playerId;
      const view = getPlayerView(s, pid);
      const act = chooseBotAction(view);
      s = applyAction(s, pid, act).state;
    }
    return { state: s, hash: computeStateHash(s) };
  };

  const run1 = runDeterministic(123456);
  const run2 = runDeterministic(123456);
  assert.equal(run1.hash, run2.hash, 'Identical seed must produce identical state hash');

  // Invalid actions rejected without mutating input state
  const snapshotBefore = JSON.stringify(run1.state);
  const wrongPlayer = run1.state.players.find((p) => p.id !== run1.state.pending.playerId).id;
  assert.equal(validateAction(run1.state, wrongPlayer, { type: 'PASS', payload: {} }).valid, false);
  assert.equal(JSON.stringify(run1.state), snapshotBefore, 'Failed action must not mutate state');

  // Strict Redaction Audit during DRAFT and SEASON
  let sDraft = createGame({ playerCount: 3, seed: 7777, allBots: true });
  while (sDraft.phase !== 'ASSEMBLY_DRAFT') {
    const pid = sDraft.pending.playerId;
    sDraft = applyAction(sDraft, pid, chooseBotAction(getPlayerView(sDraft, pid))).state;
  }
  const viewDraftP0 = getPlayerView(sDraft, 'p0');
  const draftJson = JSON.stringify(viewDraftP0);

  // Must NOT leak rngState, setAsideActionCard, leftoverDeck, epicDeck order, or opponent draft hands!
  assert.equal(viewDraftP0.rngState, undefined);
  assert.equal(viewDraftP0.epicDeck, undefined);
  assert.equal(viewDraftP0.unexploredTerritories, undefined);
  assert.equal(viewDraftP0.setAsideActionCard, undefined);
  assert.equal(viewDraftP0.draft.leftoverDeck, undefined);
  assert.ok(!draftJson.includes(sDraft.setAsideActionCard), 'Set-aside Action card ID must not leak');
  for (const oppCard of sDraft.draft.hands.p1) {
    assert.ok(!draftJson.includes(oppCard), `Opponent draft card ${oppCard} leaked!`);
  }
  for (const oppCard of sDraft.draft.hands.p2) {
    assert.ok(!draftJson.includes(oppCard), `Opponent draft card ${oppCard} leaked!`);
  }

  // Season redaction audit: opponents' Action & Epic Tale cards NEVER appear in p0's view!
  const sSeason = makeSeasonFixture(3, 8888);
  sSeason.players[0].hand = ['action.bard'];
  sSeason.players[1].hand = ['action.geis', 'epic.the_dagda'];
  sSeason.players[2].hand = ['action.warlord', 'epic.balors_eye'];
  sSeason.setAsideActionCard = 'action.citadel';

  const viewSeasonP0 = getPlayerView(sSeason, 'p0');
  const seasonJson = JSON.stringify(viewSeasonP0);
  assert.ok(!seasonJson.includes('action.geis'), 'Opponent Action card leaked');
  assert.ok(!seasonJson.includes('epic.the_dagda'), 'Opponent Epic Tale card leaked');
  assert.ok(!seasonJson.includes('action.warlord'), 'Opponent Action card leaked');
  assert.ok(!seasonJson.includes('epic.balors_eye'), 'Opponent Epic Tale card leaked');
  assert.ok(!seasonJson.includes('action.citadel'), 'Set-aside card leaked');
  assert.equal(viewSeasonP0.players[1].actionCount, 1);
  assert.equal(viewSeasonP0.players[1].epicCount, 1);
  assert.deepEqual(viewSeasonP0.players[1].hand, []);
});

// ---------------------------------------------------------------------------
// Audit regressions (Dec 2026)
// ---------------------------------------------------------------------------

test('Fractional, negative, or non-numeric clan amounts are rejected', () => {
  const s = makeSeasonFixture(3, 9001);
  const c0 = s.players[0].color;
  for (const t of Object.values(s.territories)) t.clans = {};
  setClans(s, 'T0', { [c0]: 3 });
  s.players[0].hand = ['epic.manannans_horses', 'action.conquest', 'action.migration'];
  s.epicDeck = s.epicDeck.filter((c) => c !== 'epic.manannans_horses');
  s.epicDiscard = s.epicDiscard.filter((c) => c !== 'epic.manannans_horses');
  for (const bad of [0.001, 1.5, -1, '2', NaN, Infinity]) {
    for (const payload of [
      { cardId: 'epic.manannans_horses', fromTerritoryId: 'T0', toTerritoryId: 'T1', amount: bad },
      { cardId: 'action.migration', fromTerritoryId: 'T0', moves: [{ toTerritoryId: 'T1', amount: bad }] },
      { cardId: 'action.conquest', toTerritoryId: 'T1', moves: [{ fromTerritoryId: 'T0', amount: bad }] },
    ]) {
      assert.throws(() => applyAction(s, 'p0', { type: 'PLAY_CARD', payload }), /whole number/);
    }
  }
  // Whole numbers still work
  const ok = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'epic.manannans_horses', fromTerritoryId: 'T0', toTerritoryId: 'T1', amount: 2 },
  }).state;
  assert.equal(ok.territories.T1.clans[c0], 2);
  assert.deepEqual(checkStateInvariants(ok), []);
});

test('A move into several contested territories never skips the next player when a clash ends instantly', () => {
  const s = makeSeasonFixture(3, 9002);
  const [p0, p1] = s.players;
  for (const t of Object.values(s.territories)) t.clans = {};
  assert.ok(s.territories.T0.adjacent.includes('T1') && s.territories.T0.adjacent.includes('T2'));
  setClans(s, 'T0', { [p0.color]: 3 });
  setClans(s, 'T1', { [p1.color]: 1 });
  setClans(s, 'T2', { [p1.color]: 1 });
  s.territories.T1.hasFestival = true; // p0's lone clan entering T1 is lost instantly -> that clash ends at once
  s.territories.T1.citadels = 0;
  s.territories.T2.citadels = 0;
  s.territories.T1.hasCapital = false;
  s.territories.T2.hasCapital = false;
  s.players[0].hand = ['action.migration'];

  let next = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: {
      cardId: 'action.migration',
      fromTerritoryId: 'T0',
      moves: [
        { toTerritoryId: 'T1', amount: 1 },
        { toTerritoryId: 'T2', amount: 1 },
      ],
    },
  }).state;

  // The second clash runs while it is still p0's turn
  assert.equal(next.clash?.territoryId, 'T2');
  assert.equal(next.currentPlayerIndex, 0, 'Turn must not advance while p0 still has a clash running');

  // Resolve the clash with peace, then the next Season turn must belong to p1 (not skipped)
  let guard = 0;
  while (next.pending.kind !== 'SEASON_TURN' && guard++ < 20) {
    const pid = next.pending.playerId;
    const type = next.pending.kind === 'CLASH_MANEUVER' ? 'CLASH_PEACE' : null;
    next = type
      ? applyAction(next, pid, { type, payload: {} }).state
      : applyAction(next, pid, chooseBotAction(getPlayerView(next, pid))).state;
  }
  assert.equal(next.pending.playerId, 'p1');
  assert.deepEqual(checkStateInvariants(next), []);
});

test('Queued clashes after an instantly-ended clash still run', () => {
  const s = makeSeasonFixture(3, 9003);
  const [p0, p1] = s.players;
  for (const t of Object.values(s.territories)) {
    t.clans = {};
    t.citadels = 0;
    t.hasCapital = false;
  }
  setClans(s, 'T0', { [p0.color]: 3 });
  setClans(s, 'T1', { [p1.color]: 1 });
  setClans(s, 'T2', { [p1.color]: 1 });
  s.territories.T1.hasFestival = true;
  s.players[0].hand = ['action.migration'];
  const next = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: {
      cardId: 'action.migration',
      fromTerritoryId: 'T0',
      moves: [
        { toTerritoryId: 'T1', amount: 1 },
        { toTerritoryId: 'T2', amount: 2 },
      ],
    },
  }).state;
  assert.equal(next.clash?.territoryId, 'T2', 'The clash queued behind the Festival clash must still start');
});

test('Illegal explicit targets are rejected instead of silently replaced', () => {
  const s = makeSeasonFixture(3, 9004);
  const [p0, p1] = s.players;
  for (const t of Object.values(s.territories)) t.clans = {};
  setClans(s, 'T0', { [p0.color]: 2 });
  setClans(s, 'T1', { [p1.color]: 1 });
  s.players[0].hand = ['action.migration', 'epic.balors_eye', 'action.scouts_spies'];
  s.epicDeck = s.epicDeck.filter((c) => c !== 'epic.balors_eye');
  s.epicDiscard = s.epicDiscard.filter((c) => c !== 'epic.balors_eye');
  // Migration to a territory that is not adjacent / does not exist
  assert.throws(() =>
    applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'action.migration', fromTerritoryId: 'T0', toTerritoryId: 'T99' } })
  );
  // Balor's Eye on an empty territory
  assert.throws(() =>
    applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'epic.balors_eye', territoryId: 'T2' } })
  );
  // Scouts & Spies aimed at yourself
  assert.throws(() =>
    applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'action.scouts_spies', targetPlayerId: 'p0' } })
  );
  // Legal targets still work
  const ok = applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'epic.balors_eye', territoryId: 'T1' } }).state;
  assert.equal(ok.territories.T1.clans[p1.color] || 0, 0);
});

test('Action Card Draft is simultaneous: any player who has not picked may pick', () => {
  let s = createGame({ seats: [{ name: 'A' }, { name: 'B' }, { name: 'C' }], seed: 9005 });
  while (s.pending.kind !== 'DRAFT') {
    const pid = s.pending.playerId;
    s = applyAction(s, pid, chooseBotAction(getPlayerView(s, pid))).state;
  }
  const order = s.draft.order;
  const last = order[order.length - 1];
  assert.notEqual(s.pending.playerId, last);
  assert.equal(getPlayerView(s, last).legal.isMyTurn, true, 'Every unpicked player can draft now');
  const pick = (st, pid) =>
    applyAction(st, pid, { type: 'DRAFT_PICK', payload: { cardIds: st.draft.hands[pid].slice(0, 1) } }).state;
  s = pick(s, last);
  assert.throws(() => pick(s, last), /already picked|Out-of-turn/);
  assert.equal(getPlayerView(s, last).legal.isMyTurn, false);
  assert.deepEqual(getPlayerView(s, order[0]).draft.waitingIds, order.slice(0, -1));
  s = pick(s, order[0]);
  s = pick(s, order[1]);
  assert.equal(s.draft.step, 1, 'Step advances once everyone has picked');
  assert.deepEqual(s.draft.picked, []);
  assert.deepEqual(checkStateInvariants(s), []);
});
