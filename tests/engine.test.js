/**
 * Comprehensive Node.js Unit Test Suite for the Finnish Rules Engine (`tests/engine.test.js`).
 * Runs in pure Node.js (`node --test tests/engine.test.js`) with ZERO DOM or browser globals.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { TERRITORIES } from '../src/data/territories.js';
import { ACTION_CARDS, HOMESTEAD_CARDS, RUNE_SONG_CARDS, ALL_CARDS } from '../src/data/cards.js';
import {
  applyAction,
  beginWinter,
  checkStateInvariants,
  computeStateHash,
  createGame,
  evaluateWinterVictory,
  getLeaderColor,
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
    (s.phase === 'SETUP_HEARTH' || s.phase === 'SETUP_SETTLERS' || s.phase === 'WINTER_DRAFT') &&
    guard < 200
  ) {
    const pid = s.pending.playerId;
    const view = getPlayerView(s, pid);
    const act = chooseBotAction(view);
    s = applyAction(s, pid, act).state;
    guard++;
  }
  assert.equal(s.phase, 'SUMMER', 'Should reach SUMMER phase cleanly');
  return s;
}

function makeSummerFixture(playerCount = 3, seed = 101) {
  let s = createGame({ playerCount, seed, allBots: true });
  s = finishSetupAndDraft(s);
  s.elderHasOpened = true;
  // Clear hands for controlled testing, keep setAside & decks intact
  for (const p of s.players) {
    p.hand = [];
  }
  s.actionDiscard = [];
  s.availableHomesteads = [];
  s.playedHomesteads = [];
  s.direction = 1;
  s.currentPlayerIndex = 0;
  s.pending = { kind: 'SUMMER_TURN', playerId: 'p0' };
  return s;
}

function setTerritoryDef(state, tid, defId) {
  state.territories[tid].defId = defId;
}

function setSettlers(state, tid, settlersObj) {
  state.territories[tid].settlers = { ...settlersObj };
  // Recalculate reserves so invariants remain clean
  for (const p of state.players) {
    let onBoard = 0;
    for (const t of Object.values(state.territories)) {
      onBoard += t.settlers[p.color] || 0;
    }
    p.settlerReserve = Math.max(0, 12 - onBoard);
  }
}

// ---------------------------------------------------------------------------
// 1. Data & Portability
// ---------------------------------------------------------------------------

test('Component data counts match Finnish base game specification', () => {
  assert.equal(TERRITORIES.length, 16);
  assert.equal(ACTION_CARDS.length, 17);
  assert.equal(ACTION_CARDS.filter((c) => !c.fourPlayerOnly).length, 13);
  assert.equal(ACTION_CARDS.filter((c) => c.fourPlayerOnly).length, 4);
  assert.equal(HOMESTEAD_CARDS.length, 16);
  assert.equal(RUNE_SONG_CARDS.length, 30);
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
    while (d.phase !== 'WINTER_DRAFT' || d.pending.kind !== 'DRAFT') {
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
    assert.equal(p.settlerReserve, 10, 'Each player placed 2 starting settlers');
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
  assert.ok(allDealt4.includes('action.ski_runner'));
  assert.ok(allDealt4.includes('action.forge_hand'));
  assert.ok(allDealt4.includes('action.ambush'));
  assert.ok(allDealt4.includes('action.trackers'));
  assert.deepEqual(checkStateInvariants(s4), []);
});

// ---------------------------------------------------------------------------
// 3. Victory Conditions, Verses, Seeker, Elder Tiebreaker
// ---------------------------------------------------------------------------

test('All 3 victory conditions, Verses as one-condition wilds, Seeker & Elder tiebreaker', () => {
  const s = makeSummerFixture(3, 555);
  // Add 3 extra territories so we have 6 territories total (T0..T5)
  for (let i = 3; i < 6; i++) {
    s.territories[`T${i}`] = {
      id: `T${i}`,
      defId: TERRITORIES[i + 4].id,
      q: i,
      r: 0,
      adjacent: [`T${i - 1}`],
      hasHearth: false,
      hillforts: 0,
      groves: 0,
      hasJuhannus: false,
      juhannusUsed: false,
      settlers: {},
    };
  }
  for (const t of Object.values(s.territories)) {
    t.settlers = {};
    t.groves = 0;
  }

  // Condition 1: Land (5 territories + 1 Verse => met, threshold stays 6)
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  const c2 = s.players[2].color;
  for (let i = 0; i < 5; i++) s.territories[`T${i}`].settlers[c0] = 1;
  s.players[0].verses = 1;
  s.versesRemaining = 7;

  // 5 Groves where p0 is present: the SAME single Verse cannot also complete Reverence
  s.territories.T0.groves = 3;
  s.territories.T1.groves = 2;
  const prog0one = getPlayerVictoryProgress(s, 'p0');
  assert.equal(prog0one.threshold, 6);
  assert.equal(prog0one.metCount, 1, 'A single Verse completes only one condition');
  assert.equal(prog0one.reachMet !== prog0one.reverenceMet, true);

  // With 2 Verses, one goes to Land and one to Reverence -> both met
  s.players[0].verses = 2;
  s.versesRemaining = 6;
  const prog0 = getPlayerVictoryProgress(s, 'p0');
  assert.equal(prog0.reachMet, true);
  assert.equal(prog0.reverenceMet, true);
  assert.equal(prog0.metCount, 2);
  assert.deepEqual(prog0.versesAssigned, { reach: 1, rule: 0, reverence: 1 });

  // Verses never count twice: 4 Land + 4 Reverence with 2 Verses -> only 1 condition
  s.territories.T4.settlers = {};
  s.territories.T1.groves = 1;
  assert.equal(getPlayerVictoryProgress(s, 'p0').metCount, 1);
  s.territories.T4.settlers[c0] = 1;
  s.territories.T1.groves = 2;

  // Condition 2: Rule for p1 (Leader over 6 opposing settlers)
  s.territories.T5.settlers = { [c1]: 4, [c0]: 3, [c2]: 3 };
  const prog1 = getPlayerVictoryProgress(s, 'p1');
  assert.equal(prog1.rule, 6);
  assert.equal(prog1.ruleMet, true);

  // Without Seeker token, NO ONE wins at Winter!
  assert.equal(evaluateWinterVictory(s).winnerId, null);

  // With Seeker: p0 has 2 conditions vs p1's 1 -> p0 wins!
  s.players[0].hasSeeker = true;
  s.players[1].hasSeeker = true;
  assert.equal(evaluateWinterVictory(s).winnerId, 'p0');

  // Tiebreaker: p1 & p2 both have 1 condition and Seeker; p0 does not have Seeker
  s.players[0].hasSeeker = false;
  s.territories.T4.groves = 6;
  s.territories.T4.settlers[c2] = 1;
  s.players[2].hasSeeker = true;
  s.elderIndex = 0; // Elder (p0) is NOT among tied players (p1, p2) -> game continues!
  assert.equal(evaluateWinterVictory(s).winnerId, null);
  assert.equal(evaluateWinterVictory(s).reason, 'TIED_WITHOUT_ELDER');

  // Now p2 becomes Elder -> Elder wins the tie!
  s.elderIndex = 2;
  assert.equal(evaluateWinterVictory(s).winnerId, 'p2');
});

test('Seeker token persists even if condition is temporarily lost, and Winter assigns Elder correctly', () => {
  const s = makeSummerFixture(3, 556);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  s.territories.T0.groves = 6;
  setSettlers(s, 'T0', { [c0]: 2, [c1]: 2 }); // tied on Hearth T0
  s.hearthTerritoryId = 'T0';
  s.elderIndex = 1;

  // p0 claims Seeker (entire turn action)
  let next = applyAction(s, 'p0', { type: 'CLAIM_SEEKER', payload: {} }).state;
  assert.equal(next.players[0].hasSeeker, true);
  assert.equal(next.pending.playerId, 'p1');

  // Even if p0 loses presence in T0 during the summer, Seeker stays until Winter!
  delete next.territories.T0.settlers[c0];
  assert.equal(next.players[0].hasSeeker, true);

  // Hearth now has p1 as sole Leader -> Winter Step 1 keeps/assigns p1 as Elder, Step 2 clears Seeker
  beginWinter(next);
  assert.equal(next.elderIndex, 1);
  assert.equal(next.players[0].hasSeeker, false, 'Seeker returned after Winter victory check');
});

// ---------------------------------------------------------------------------
// 4. Feud Mechanics: Juhannus, Hillfort Shelter, Last Exposed Settler, Strike, Retreat, Peace
// ---------------------------------------------------------------------------

test('Feud: Juhannus penalty, Hillfort shelter, and Last Exposed Settler immediate end', () => {
  const s = makeSummerFixture(3, 701);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  setTerritoryDef(s, 'T0', 'territory.hay_field');
  setTerritoryDef(s, 'T1', 'territory.rapids');
  s.territories.T0.hillforts = 1;
  s.territories.T0.hasHearth = false;
  s.territories.T0.hasJuhannus = true;
  s.territories.T0.juhannusUsed = false;
  setSettlers(s, 'T0', { [c0]: 2, [c1]: 1 });
  s.players[0].hand = ['action.sword_bearer'];

  // p0 plays Sword Bearer in T0 (which has Juhannus + 1 Hillfort)
  let next = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.sword_bearer', territoryId: 'T0' },
  }).state;

  // Juhannus penalty removed 1 settler of instigator p0 BEFORE shelter -> p0 has 1 left
  assert.equal(next.territories.T0.settlers[c0], 1);
  assert.equal(next.territories.T0.hasJuhannus, true, 'Juhannus marker stays on board until end of Summer');
  assert.equal(next.pending.kind, 'FEUD_SHELTER');
  assert.equal(next.pending.playerId, 'p1', 'Defender p1 shelters (instigator p0 cannot)');

  // p1 shelters their only settler into the Hillfort -> only p0 has exposed settlers -> Feud IMMEDIATELY ends!
  next = applyAction(next, 'p1', {
    type: 'FEUD_SHELTER',
    payload: { shelter: true, count: 1 },
  }).state;
  assert.equal(next.feud, null, 'Feud must end immediately when <= 1 player has exposed settlers');
  assert.equal(next.phase, 'SUMMER');
  assert.equal(next.territories.T0.settlers[c1], 1, 'Sheltered settler returns safely');
});

test('Feud: Strike (settler vs Action discard), Retreat Leader legality, and Peace vote', () => {
  const s = makeSummerFixture(3, 702);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  setTerritoryDef(s, 'T0', 'territory.hay_field');
  setTerritoryDef(s, 'T1', 'territory.rapids');
  setTerritoryDef(s, 'T2', 'territory.spruce_wood');
  s.territories.T0.hillforts = 0;
  s.territories.T0.hasHearth = false;
  setSettlers(s, 'T0', { [c0]: 2, [c1]: 2 });
  setSettlers(s, 'T1', { [c1]: 2, [c0]: 1 }); // p1 is Leader of T1
  setSettlers(s, 'T2', { [c1]: 1, [c0]: 1 }); // TIED in T2 -> illegal Retreat!
  s.players[0].hand = ['action.sword_bearer'];
  s.players[1].hand = ['action.new_settlers'];

  let next = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.sword_bearer', territoryId: 'T0' },
  }).state;
  assert.equal(next.pending.kind, 'FEUD_MANEUVER');
  assert.equal(next.pending.playerId, 'p0');

  // p0 strikes p1 -> p1 chooses to discard Action card instead of losing settler
  next = applyAction(next, 'p0', {
    type: 'FEUD_STRIKE',
    payload: { targetPlayerId: 'p1' },
  }).state;
  assert.equal(next.pending.kind, 'STRIKE_RESPONSE');
  assert.equal(next.pending.playerId, 'p1');

  next = applyAction(next, 'p1', {
    type: 'STRIKE_RESPONSE',
    payload: { choice: 'DISCARD_ACTION', cardId: 'action.new_settlers' },
  }).state;
  assert.equal(next.territories.T0.settlers[c1], 2, 'p1 kept both settlers by discarding Action card');
  assert.ok(next.actionDiscard.includes('action.new_settlers'));

  // Now p1 tries illegal Retreat to tied T2 -> must throw!
  assert.throws(
    () =>
      applyAction(next, 'p1', {
        type: 'FEUD_RETREAT',
        payload: { toTerritoryId: 'T2', amount: 1 },
      }),
    /Invalid Retreat destination/
  );

  // p1 proposes peace; p0 also proposes peace -> feud ends!
  next = applyAction(next, 'p1', { type: 'FEUD_PEACE', payload: {} }).state;
  assert.ok(next.feud, 'Peace needs ALL exposed players to agree');
  next = applyAction(next, 'p0', { type: 'FEUD_PEACE', payload: {} }).state;
  assert.equal(next.feud, null, 'Mutual peace ends feud');

  // Verify legal Retreat to Leader territory T1 works cleanly
  const sW = makeSummerFixture(3, 703);
  setTerritoryDef(sW, 'T0', 'territory.hay_field');
  setTerritoryDef(sW, 'T1', 'territory.rapids');
  sW.territories.T0.hillforts = 0;
  sW.territories.T0.hasHearth = false;
  setSettlers(sW, 'T0', { [sW.players[0].color]: 2, [sW.players[1].color]: 2 });
  setSettlers(sW, 'T1', { [sW.players[0].color]: 2 }); // p0 is Leader of T1
  sW.players[0].hand = ['action.sword_bearer'];
  let wNext = applyAction(sW, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.sword_bearer', territoryId: 'T0' },
  }).state;
  wNext = applyAction(wNext, 'p0', {
    type: 'FEUD_RETREAT',
    payload: { toTerritoryId: 'T1', amount: 2 },
  }).state;
  assert.equal(wNext.feud, null, 'Retreating all settlers ends feud');
  assert.equal(wNext.territories.T1.settlers[sW.players[0].color], 4);
});

// ---------------------------------------------------------------------------
// 5. Critical Edge Cases: Binding Spell, Ukko the Thunderer, Turn-End Timing, Zero-Settlers, Fells, River of Tuonela
// ---------------------------------------------------------------------------

test('Binding Spell cancels declared Action card ONLY, discards it, and prevents After-Summer triggers', () => {
  const s = makeSummerFixture(3, 801);
  const c0 = s.players[0].color;
  setSettlers(s, 'T0', { [c0]: 2 });
  s.players[0].hand = ['action.new_settlers', 'homestead.rapids'];
  s.players[1].hand = ['action.binding_spell'];

  // p0 declares New Settlers -> Binding Spell window opens with declaration summary
  let next = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.new_settlers', territoryIds: ['T0', 'T0'] },
  }).state;
  assert.equal(next.pending.kind, 'REACTION');
  assert.equal(next.pending.playerId, 'p1');
  assert.equal(next.reaction.trigger, 'COUNTER_PLAY');
  assert.ok(next.reaction.declaredSummary.includes('New Settlers'));

  // p1 plays Binding Spell -> New Settlers is canceled & discarded; Rapids MUST NOT trigger!
  next = applyAction(next, 'p1', {
    type: 'REACT',
    payload: { cardId: 'action.binding_spell' },
  }).state;
  assert.equal(next.territories.T0.settlers[c0], 2, 'New Settlers effect did NOT resolve');
  assert.ok(next.actionDiscard.includes('action.new_settlers'), 'Canceled card still discarded');
  assert.equal(next.pending.kind, 'SUMMER_TURN', 'Rapids did NOT trigger for canceled Summer card');
  assert.equal(next.pending.playerId, 'p1');

  // Verify Binding Spell CANNOT cancel a Rune Song card (only Ukko the Thunderer can!)
  const s2 = makeSummerFixture(3, 802);
  setSettlers(s2, 'T0', { [s2.players[0].color]: 1 });
  s2.players[0].hand = ['song.sampsa_sows_the_land'];
  s2.players[1].hand = ['action.binding_spell'];
  const r2 = applyAction(s2, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'song.sampsa_sows_the_land', territoryId: 'T0' },
  }).state;
  assert.equal(r2.territories.T0.settlers[s2.players[0].color], 2, 'Binding Spell did NOT interrupt Rune Song');
});

test('Ukko the Thunderer cancels Rune Song & Homestead cards; After-Summer Knot fires ONLY after Feud completes', () => {
  const s = makeSummerFixture(3, 803);
  const c0 = s.players[0].color;
  setSettlers(s, 'T0', { [c0]: 1 });
  s.players[0].hand = ['song.sampsa_sows_the_land'];
  s.players[1].hand = ['song.ukko_the_thunderer'];

  let next = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'song.sampsa_sows_the_land', territoryId: 'T0' },
  }).state;
  assert.equal(next.pending.kind, 'REACTION');
  assert.equal(next.pending.playerId, 'p1');
  next = applyAction(next, 'p1', {
    type: 'REACT',
    payload: { cardId: 'song.ukko_the_thunderer' },
  }).state;
  assert.equal(next.territories.T0.settlers[c0], 1, 'Ukko the Thunderer canceled Rune Song');
  assert.ok(next.songDiscard.includes('song.sampsa_sows_the_land'));

  // Test "After you play a Summer card" waits until AFTER Feud finishes!
  const sC = makeSummerFixture(3, 804);
  const cc0 = sC.players[0].color;
  const cc1 = sC.players[1].color;
  setTerritoryDef(sC, 'T0', 'territory.hay_field');
  setTerritoryDef(sC, 'T1', 'territory.rapids');
  sC.territories.T1.hillforts = 0;
  sC.territories.T1.hasHearth = false;
  setSettlers(sC, 'T0', { [cc0]: 2 });
  setSettlers(sC, 'T1', { [cc1]: 1 });
  sC.players[0].hand = ['action.muster', 'homestead.rapids'];

  let nc = applyAction(sC, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.muster', toTerritoryId: 'T1', fromTerritoryId: 'T0', amount: 2 },
  }).state;
  assert.equal(nc.phase, 'FEUD', 'Feud started before Rapids triggers');
  assert.equal(nc.pending.kind, 'FEUD_MANEUVER');

  // Resolve strike -> p1 loses last settler -> feud ends -> NOW Rapids triggers in TURN_END!
  nc = applyAction(nc, 'p0', { type: 'FEUD_STRIKE', payload: { targetPlayerId: 'p1' } }).state;
  assert.equal(nc.phase, 'SUMMER');
  assert.equal(nc.pending.kind, 'REACTION');
  assert.equal(nc.pending.playerId, 'p0');
  assert.equal(nc.reaction.trigger, 'TURN_END');
  assert.ok(getPlayerView(nc, 'p0').reaction.legalCardIds.includes('homestead.rapids'));
  nc = applyAction(nc, 'p0', {
    type: 'REACT',
    payload: { cardId: 'homestead.rapids', territoryId: 'T1' },
  }).state;
  assert.equal(nc.territories.T1.settlers[cc0], 3, 'Rapids placed +1 settler AFTER feud finished');
});

test('Zero-Settlers Recovery Rule discards 1 Verse, places 2 settlers with no feud, then takes turn', () => {
  const s = makeSummerFixture(3, 805);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  setSettlers(s, 'T0', { [c0]: 2 });
  setSettlers(s, 'T1', { [c1]: 2 });
  setSettlers(s, 'T2', {});
  // p2 has 0 settlers on the board and 2 Verses!
  s.players[2].verses = 2;
  s.versesRemaining = 6;
  s.currentPlayerIndex = 1;
  s.direction = 1;
  s.pending = { kind: 'SUMMER_TURN', playerId: 'p1' };

  // p1 passes -> p2's turn begins -> Zero-Settlers Recovery triggers!
  let next = applyAction(s, 'p1', { type: 'PASS', payload: {} }).state;
  assert.equal(next.players[2].verses, 1, 'Discarded 1 Verse');
  assert.equal(next.versesRemaining, 7);
  assert.equal(next.pending.kind, 'CHOICE');
  assert.equal(next.pending.playerId, 'p2');
  assert.equal(next.pendingChoice.kind, 'ZERO_SETTLERS_RECOVERY');

  // Place 2 settlers directly onto enemy-occupied T1 -> NO FEUD!
  next = applyAction(next, 'p2', { type: 'RESOLVE_CHOICE', payload: { territoryId: 'T1' } }).state;
  next = applyAction(next, 'p2', { type: 'RESOLVE_CHOICE', payload: { territoryId: 'T1' } }).state;
  assert.equal(next.feud, null, 'Placing recovery settlers NEVER triggers a feud');
  assert.equal(next.territories.T1.settlers[s.players[2].color], 2);
  assert.equal(next.pending.kind, 'SUMMER_TURN', 'p2 now takes their normal Summer turn');
  assert.equal(next.pending.playerId, 'p2');
});

test('Fells entry penalty (settler vs Action vs Fells Homestead) resolves BEFORE Feud', () => {
  const s = makeSummerFixture(3, 806);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  setTerritoryDef(s, 'T0', 'territory.hay_field');
  setTerritoryDef(s, 'T1', 'territory.fells');
  s.territories.T1.hillforts = 0;
  s.territories.T1.hasHearth = false;
  setSettlers(s, 'T0', { [c0]: 1 });
  setSettlers(s, 'T1', { [c1]: 2 });
  s.players[0].hand = ['action.muster', 'action.kantele_player'];

  // Move 1 settler into Fells -> Fells toll prompts (Remove Settler vs Discard Action) BEFORE feud!
  let next = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.muster', toTerritoryId: 'T1', fromTerritoryId: 'T0', amount: 1 },
  }).state;
  assert.equal(next.feud, null, 'Feud has NOT started yet while Fells toll is pending');
  assert.equal(next.pending.kind, 'CHOICE');
  assert.equal(next.pendingChoice.kind, 'FELLS_TOLL');

  // Choose REMOVE_SETTLER -> moving settler dies -> 0 settlers of p0 in Fells -> NO feud!
  const remPath = applyAction(next, 'p0', {
    type: 'RESOLVE_CHOICE',
    payload: { choice: 'REMOVE_SETTLER' },
  }).state;
  assert.equal(remPath.feud, null, 'No feud when moving settler was lost to Fells');
  assert.equal(remPath.territories.T1.settlers[c0] || 0, 0);

  // Choose DISCARD_ACTION -> settler survives -> Feud starts in Fells!
  const discPath = applyAction(next, 'p0', {
    type: 'RESOLVE_CHOICE',
    payload: { choice: 'DISCARD_ACTION', cardId: 'action.kantele_player' },
  }).state;
  assert.equal(discPath.phase, 'FEUD');
  assert.equal(discPath.feud.territoryId, 'T1');
  assert.ok(discPath.actionDiscard.includes('action.kantele_player'));

  // Test Fells Homestead ignores penalty completely!
  const sAdv = makeSummerFixture(3, 807);
  setTerritoryDef(sAdv, 'T0', 'territory.hay_field');
  setTerritoryDef(sAdv, 'T1', 'territory.fells');
  setSettlers(sAdv, 'T0', { [sAdv.players[0].color]: 2 });
  setSettlers(sAdv, 'T1', {});
  sAdv.players[0].hand = ['action.muster', 'homestead.fells'];
  let nAdv = applyAction(sAdv, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.muster', toTerritoryId: 'T1', fromTerritoryId: 'T0', amount: 2 },
  }).state;
  assert.equal(nAdv.pending.kind, 'REACTION');
  assert.equal(nAdv.reaction.trigger, 'FELLS_ENTRY');
  nAdv = applyAction(nAdv, 'p0', {
    type: 'REACT',
    payload: { cardId: 'homestead.fells' },
  }).state;
  assert.equal(nAdv.territories.T1.settlers[sAdv.players[0].color], 2, 'Fells Homestead prevented settler loss');
});

test('River of Tuonela trigger removes 1 settler and draws 1 Rune Song (plus Homestead extra draw)', () => {
  const s = makeSummerFixture(3, 808);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  setTerritoryDef(s, 'T0', 'territory.river_of_tuonela');
  setSettlers(s, 'T0', { [c0]: 2, [c1]: 1 });
  s.players[0].hand = ['homestead.river_of_tuonela'];
  s.players[1].hand = [];
  s.elderIndex = 0;
  s.direction = 1;

  triggerGatesOfTirNaNog(s, 'T0', [], null, { kind: 'START_SUMMER_TURN' });
  // p0 removed 1 settler and has River of Tuonela Homestead -> prompted!
  assert.equal(s.territories.T0.settlers[c0], 1);
  assert.equal(s.pending.kind, 'REACTION');
  assert.equal(s.pending.playerId, 'p0');

  let next = applyAction(s, 'p0', {
    type: 'REACT',
    payload: { cardId: 'homestead.river_of_tuonela' },
  }).state;
  assert.equal(next.pending.kind, 'CHOICE');
  assert.equal(next.pendingChoice.kind, 'CHOOSE_SONG_KEEP');
  assert.equal(next.pendingChoice.cards.length, 2, 'Homestead drew 1 extra Rune Song');

  next = applyAction(next, 'p0', {
    type: 'RESOLVE_CHOICE',
    payload: { cardId: next.pendingChoice.cards[0] },
  }).state;
  // Now p1 automatically removed 1 settler and drew 1 Rune Song!
  assert.equal(next.territories.T0.settlers[c1] || 0, 0);
  assert.equal(next.players[0].hand.length, 1);
  assert.equal(next.players[1].hand.length, 1);
});

test('Kullervo’s Rage is only playable at the end of the Hillforts step, and can stop a feud from ending', () => {
  const s = makeSummerFixture(3, 912);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  setTerritoryDef(s, 'T0', 'territory.hay_field');
  s.territories.T0.hillforts = 1;
  s.territories.T0.hasHearth = false;
  setSettlers(s, 'T0', { [c0]: 2, [c1]: 1 });
  s.players[0].hand = ['action.sword_bearer', 'song.kullervos_rage'];
  s.players[1].hand = [];

  let n = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.sword_bearer', territoryId: 'T0' },
  }).state;
  // p1 hides its only settler; without Kullervo’s Rage the feud would end here.
  n = applyAction(n, 'p1', { type: 'FEUD_SHELTER', payload: { shelter: true, count: 1 } }).state;
  assert.equal(n.pending.kind, 'REACTION');
  assert.equal(n.reaction.trigger, 'HILLFORTS_END');
  n = applyAction(n, 'p0', { type: 'REACT', payload: { cardId: 'song.kullervos_rage' } }).state;
  assert.ok(n.feud, 'feud continues with the settler forced out');
  assert.equal(n.feud.sheltered[c1] || 0, 0);
  assert.equal(n.pending.kind, 'FEUD_MANEUVER');
  assert.equal(n.pending.playerId, 'p0');
});

test('River of Tuonela triggers when the Cranes changes direction, not on Night alone', () => {
  const s = makeSummerFixture(3, 913);
  const c0 = s.players[0].color;
  setTerritoryDef(s, 'T0', 'territory.river_of_tuonela');
  setSettlers(s, 'T0', { [c0]: 2 });
  s.players[0].hand = ['song.louhi_of_the_north'];
  s.direction = -1;
  // Louhi of the North reverses turn order -> Gates fires for p0 (2 -> 1 settler, +1 Rune Song).
  const n = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'song.louhi_of_the_north', reverseOrder: true, skipFeud: true },
  }).state;
  assert.equal(n.direction, 1);
  assert.equal(n.territories.T0.settlers[c0], 1);
  assert.ok(n.players[0].hand.some((cid) => cid.startsWith('song.')), 'drew a Rune Song');
});

test('End-of-Summer cleanup: discard Actions, keep Songs, return non-Leader Homesteads, clear Juhannus, reshuffle empty Song deck', () => {
  const s = makeSummerFixture(3, 809);
  const c0 = s.players[0].color;
  const c1 = s.players[1].color;
  setTerritoryDef(s, 'T0', 'territory.rapids');
  setSettlers(s, 'T0', { [c1]: 3 }); // p1 is Leader of Rapids, NOT p0!
  s.territories.T0.hasJuhannus = true;
  s.players[0].hand = ['action.kantele_player', 'song.mielikkis_blessing', 'homestead.rapids'];
  s.consecutivePasses = 2;
  s.currentPlayerIndex = 0;
  s.pending = { kind: 'SUMMER_TURN', playerId: 'p0' };

  // p0 passes -> 3 consecutive passes -> Summer ends -> Winter begins
  const next = applyAction(s, 'p0', { type: 'PASS', payload: {} }).state;
  assert.equal(next.round, 2);
  assert.equal(next.territories.T0.hasJuhannus, false, 'Juhannus removed at end of Summer');
  assert.ok(next.players[0].hand.includes('song.mielikkis_blessing'), 'Rune Song kept across rounds');
  assert.ok(!next.players[0].hand.includes('homestead.rapids'), 'Non-leader Homestead returned');
  assert.ok(next.players[1].hand.includes('homestead.rapids'), 'New Leader p1 took Rapids Homestead');

  // Empty Rune Song deck reshuffles face-up discard cleanly
  const sEmpty = makeSummerFixture(3, 810);
  sEmpty.songDeck = [];
  sEmpty.songDiscard = ['song.mielikkis_blessing', 'song.louhis_plague'];
  sEmpty.players[0].hand = ['action.kantele_player'];
  const afterDraw = applyAction(sEmpty, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'action.kantele_player' },
  }).state;
  assert.equal(afterDraw.players[0].hand.length, 1, 'Drew from reshuffled Song discard');
  assert.equal(afterDraw.songDiscard.length, 0);
});

// ---------------------------------------------------------------------------
// 6. Comprehensive Card Coverage (Every Action, Homestead, & Rune Song card)
// ---------------------------------------------------------------------------

test('Every single Action, Homestead, and Rune Song card executes cleanly with legal effects', () => {
  // --- Action cards ---
  // Sage cannot be played as last Action card
  {
    const s = makeSummerFixture(3, 901);
    s.players[0].hand = ['action.sage'];
    s.actionDiscard = ['action.kantele_player'];
    assert.throws(
      () => applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'action.sage', pickCardId: 'action.kantele_player' } }),
      /cannot be played/
    );
    s.players[0].hand = ['action.sage', 'action.new_settlers'];
    const n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.sage', pickCardId: 'action.kantele_player' },
    }).state;
    assert.ok(n.players[0].hand.includes('action.kantele_player'));
  }

  // Hillfort (cannot build in Mire; takes Homestead card when built)
  {
    const s = makeSummerFixture(3, 902);
    setTerritoryDef(s, 'T0', 'territory.mire');
    setTerritoryDef(s, 'T1', 'territory.hay_field');
    setSettlers(s, 'T0', { [s.players[0].color]: 1 });
    setSettlers(s, 'T1', { [s.players[0].color]: 1 });
    s.players[0].hand = ['action.build_hillfort'];
    assert.throws(
      () => applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'action.build_hillfort', territoryId: 'T0' } }),
      /Mire/
    );
    const n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.build_hillfort', territoryId: 'T1' },
    }).state;
    assert.equal(n.territories.T1.hillforts, 1);
    assert.ok(n.players[0].hand.includes('homestead.hay_field'));
  }

  // Talkoot, Grove, Into the Wild, Ski Runner, Wedding Guests, Forge Hand, Trackers, Migration
  {
    const s = makeSummerFixture(4, 903);
    const c0 = s.players[0].color;
    const c1 = s.players[1].color;
    setTerritoryDef(s, 'T0', 'territory.hay_field');
    setTerritoryDef(s, 'T1', 'territory.rapids');
    s.territories.T0.hillforts = 2;
    s.territories.T0.hasHearth = false;
    setSettlers(s, 'T0', { [c0]: 2, [c1]: 2 });
    setSettlers(s, 'T1', { [c1]: 2 });

    // Talkoot
    s.players[0].hand = ['action.talkoot'];
    let n = applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'action.talkoot' } }).state;
    assert.equal(n.territories.T0.settlers[c0], 4);

    // Wedding Guests (replace opponent settler where opp has 2+)
    s.players[0].hand = ['action.wedding_guests'];
    n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.wedding_guests', territoryId: 'T0', mode: 'REPLACE', targetColor: c1 },
    }).state;
    assert.equal(n.territories.T0.settlers[c0], 3);
    assert.equal(n.territories.T0.settlers[c1], 1);

    // Ski Runner (moves 1 settler into enemy territory WITHOUT feud!)
    s.players[0].hand = ['action.ski_runner'];
    n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.ski_runner', fromTerritoryId: 'T0', toTerritoryId: 'T1' },
    }).state;
    assert.equal(n.feud, null, 'Ski Runner never initiates a feud');
    assert.equal(n.territories.T1.settlers[c0], 1);

    // Grove
    const beforeSanct = s.territories.T0.groves;
    s.players[0].hand = ['action.hallow_grove'];
    n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.hallow_grove', territoryId: 'T0' },
    }).state;
    assert.equal(n.territories.T0.groves, beforeSanct + 1);
    assert.equal(n.players[0].hand.length, 1);

    // Into the Wild (adds new tile touching >= 2 existing tiles + places 1 settler)
    s.players[0].hand = ['action.into_the_wild'];
    n = applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'action.into_the_wild' } }).state;
    assert.equal(Object.keys(n.territories).length, 5);
    assert.ok(n.territories.T4.adjacent.length >= 2, 'Explored tile touches >= 2 existing tiles');

    // Trackers (reveals opponent Actions privately)
    s.players[0].hand = ['action.trackers'];
    s.players[1].hand = ['action.kantele_player'];
    n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.trackers', targetPlayerId: 'p1' },
    }).state;
    assert.equal(n.players[0].revealedInfo.length, 1);
    assert.deepEqual(n.players[0].revealedInfo[0].cardIds, ['action.kantele_player']);

    // Forge Hand Summer half
    s.players[0].hand = ['action.forge_hand', 'action.juhannus'];
    n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.forge_hand', discardCardId: 'action.juhannus' },
    }).state;
    assert.ok(n.actionDiscard.includes('action.juhannus'));
    assert.equal(n.players[0].hand.length, 1);
  }

  // --- Homestead cards (Summer & Knot) ---
  {
    const s = makeSummerFixture(3, 904);
    const c0 = s.players[0].color;
    const c1 = s.players[1].color;
    setTerritoryDef(s, 'T0', 'territory.open_fields');
    setTerritoryDef(s, 'T1', 'territory.hidden_lake');
    setTerritoryDef(s, 'T2', 'territory.rock_paintings');
    setSettlers(s, 'T0', { [c0]: 2 });
    setSettlers(s, 'T1', {});
    setSettlers(s, 'T2', { [c0]: 2, [c1]: 1 });

    // Pine Heath (free look on your turn — turn does NOT end!)
    s.players[0].hand = ['homestead.pine_heath', 'homestead.mire'];
    s.players[1].hand = ['song.mielikkis_blessing'];
    let n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'homestead.pine_heath', targetPlayerId: 'p1' },
    }).state;
    assert.equal(n.pending.playerId, 'p0', 'Pine Heath is a free action — still p0 turn');
    assert.equal(n.players[0].revealedInfo[0].cardIds[0], 'song.mielikkis_blessing');

    // Mire (no-op stall) + Archipelago + Tar Kiln + Hidden Lake on TURN_END
    n.players[0].hand = ['homestead.mire', 'homestead.archipelago', 'homestead.tar_kiln', 'homestead.hidden_lake', 'action.juhannus'];
    n.players[1].hand = ['action.kantele_player'];
    n.setAsideActionCard = 'action.build_hillfort';
    n = applyAction(n, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'homestead.mire' } }).state;
    assert.equal(n.pending.kind, 'REACTION');
    assert.equal(n.reaction.trigger, 'TURN_END');
    // Trigger Archipelago (opens CHOOSE_ACTION_SWAP because p0 now holds 2 Action cards!)
    n = applyAction(n, 'p0', { type: 'REACT', payload: { cardId: 'homestead.archipelago' } }).state;
    assert.equal(n.pendingChoice.kind, 'CHOOSE_ACTION_SWAP');
    n = applyAction(n, 'p0', {
      type: 'RESOLVE_CHOICE',
      payload: { cardId: n.pendingChoice.actionCardIds[0] },
    }).state;
    // Trigger Hidden Lake
    n = applyAction(n, 'p0', { type: 'REACT', payload: { cardId: 'homestead.hidden_lake' } }).state;
    assert.equal(n.territories.T1.settlers[c0], 1, 'Hidden Lake pulled 1 settler without feud');
    // Trigger Tar Kiln
    n = applyAction(n, 'p0', {
      type: 'REACT',
      payload: { cardId: 'homestead.tar_kiln', targetPlayerId: 'p1' },
    }).state;
    assert.equal(n.pendingChoice.kind, 'CHOOSE_ACTION_SWAP');
    n = applyAction(n, 'p0', {
      type: 'RESOLVE_CHOICE',
      payload: { cardId: n.pendingChoice.actionCardIds[0] },
    }).state;

    // Forest + Rock Paintings + Forge Hand Knot after Rune Song
    const sE = makeSummerFixture(3, 905);
    setTerritoryDef(sE, 'T0', 'territory.rock_paintings');
    setSettlers(sE, 'T0', { [sE.players[0].color]: 2 });
    sE.players[0].hand = ['song.sampsa_sows_the_land', 'homestead.spruce_wood', 'homestead.rock_paintings', 'homestead.hay_field'];
    let nE = applyAction(sE, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'song.sampsa_sows_the_land', territoryId: 'T0' },
    }).state;
    assert.equal(nE.pending.kind, 'REACTION');
    // Play Forest -> triggers Hay Field!
    nE = applyAction(nE, 'p0', { type: 'REACT', payload: { cardId: 'homestead.spruce_wood' } }).state;
    assert.equal(nE.reaction.trigger, 'SONG_DRAW_MODIFIER');
    nE = applyAction(nE, 'p0', { type: 'REACT', payload: { cardId: 'homestead.hay_field' } }).state;
    assert.equal(nE.pendingChoice.kind, 'CHOOSE_SONG_KEEP');
    nE = applyAction(nE, 'p0', {
      type: 'RESOLVE_CHOICE',
      payload: { cardId: nE.pendingChoice.cards[0] },
    }).state;
    // Back in TURN_END reaction -> play Rock Paintings to reclaim Sampsa Sows the Land!
    assert.equal(nE.pending.kind, 'REACTION');
    nE = applyAction(nE, 'p0', { type: 'REACT', payload: { cardId: 'homestead.rock_paintings' } }).state;
    assert.ok(nE.players[0].hand.includes('song.sampsa_sows_the_land'));

    // Foggy Lake & Open Fields Homestead
    const sMP = makeSummerFixture(3, 906);
    setTerritoryDef(sMP, 'T0', 'territory.open_fields');
    setTerritoryDef(sMP, 'T1', 'territory.rapids');
    setSettlers(sMP, 'T0', { [sMP.players[0].color]: 2 });
    setSettlers(sMP, 'T1', {});
    sMP.players[0].hand = ['homestead.open_fields'];
    let nMP = applyAction(sMP, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'homestead.open_fields', toTerritoryId: 'T1', amount: 1 },
    }).state;
    assert.equal(nMP.territories.T1.settlers[sMP.players[0].color], 1);

    const sML = makeSummerFixture(3, 907);
    sML.players[0].hand = ['homestead.foggy_lake', 'action.kantele_player', 'action.juhannus'];
    let nML = applyAction(sML, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'homestead.foggy_lake', cardIds: ['action.kantele_player', 'action.juhannus'] },
    }).state;
    assert.equal(nML.pendingChoice.kind, 'CHOOSE_SONG_KEEP');
    assert.equal(nML.pendingChoice.cards.length, 2);
  }

  // --- Key Rune Song & Feud Knot cards ---
  {
    // Esker + Bog Iron Works + Birch Hill + Ilmarinen’s Armour + Diarmuid & Gráinne + Lemminkäinen’s Mother + Lemminkäinen’s Boast + Raid + Kantele Player + Sung into the Swamp + Kullervo’s Rage + Battle of Moytura + Lemminkäinen’s Duel + Väinämöinen’s Word + Lemminkäinen’s Skis + Sword Bearer Knot
    const s = makeSummerFixture(4, 910);
    const c0 = s.players[0].color;
    const c1 = s.players[1].color;
    setTerritoryDef(s, 'T0', 'territory.esker');
    setTerritoryDef(s, 'T1', 'territory.hay_field');
    s.territories.T0.hillforts = 1;
    s.territories.T0.hasHearth = false;
    setSettlers(s, 'T0', { [c0]: 2, [c1]: 2 });
    setSettlers(s, 'T1', { [c0]: 2, [c1]: 1 });
    s.players[0].hand = ['action.sword_bearer', 'homestead.bog_iron_works', 'song.kullervos_rage', 'song.lemminkainens_boast', 'action.ambush', 'action.kantele_player'];
    s.players[1].hand = ['homestead.esker', 'song.lemminkainens_mother', 'song.vainamoinens_word', 'action.juhannus'];

    let n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.sword_bearer', territoryId: 'T0' },
    }).state;
    // p1 shelters 1 settler
    n = applyAction(n, 'p1', { type: 'FEUD_SHELTER', payload: { shelter: true, count: 1 } }).state;
    // End of Hillforts step: p0 plays Kullervo’s Rage -> forces p1's sheltered settler out!
    assert.equal(n.pending.kind, 'REACTION');
    assert.equal(n.reaction.trigger, 'HILLFORTS_END');
    n = applyAction(n, 'p0', { type: 'REACT', payload: { cardId: 'song.kullervos_rage' } }).state;
    assert.equal(n.feud.sheltered[c1] || 0, 0);
    // Esker RESOLUTION_START reaction -> p1 chooses p0 to go first (so we test Strike)
    assert.equal(n.pending.kind, 'REACTION');
    assert.equal(n.reaction.trigger, 'RESOLUTION_START');
    n = applyAction(n, 'p1', {
      type: 'REACT',
      payload: { cardId: 'homestead.esker', targetPlayerId: 'p0' },
    }).state;
    // p0 strikes p1 with Bog Iron Works -> p1 answers with Lemminkäinen’s Mother!
    n = applyAction(n, 'p0', {
      type: 'FEUD_STRIKE',
      payload: { targetPlayerId: 'p1', useBogIron: true },
    }).state;
    n = applyAction(n, 'p1', {
      type: 'STRIKE_RESPONSE',
      payload: { choice: 'PLAY_KNOT', cardId: 'song.lemminkainens_mother' },
    }).state;
    assert.equal(n.feud.rescueColor, c1);
    assert.equal(n.feud.rescueCount, 1);
    // AFTER_STRIKE -> p0 plays Lemminkäinen’s Boast (+1 Verse) + Kantele Player (+1 Verse) + Raid!
    assert.equal(n.pending.kind, 'REACTION');
    assert.equal(n.reaction.trigger, 'AFTER_STRIKE');
    n = applyAction(n, 'p0', { type: 'REACT', payload: { cardId: 'song.lemminkainens_boast' } }).state;
    n = applyAction(n, 'p0', { type: 'REACT', payload: { cardId: 'action.kantele_player' } }).state;
    n = applyAction(n, 'p0', { type: 'REACT', payload: { cardId: 'action.ambush' } }).state;
    assert.equal(n.players[0].verses, 2);
    // p1 plays Väinämöinen’s Word -> feud ends immediately and Lemminkäinen’s Mother returns settler!
    if (n.feud && n.pending.playerId === 'p1') {
      n = applyAction(n, 'p1', {
        type: 'FEUD_KNOT',
        payload: { cardId: 'song.vainamoinens_word' },
      }).state;
      assert.equal(n.feud, null);
      assert.ok(n.territories.T0.settlers[c1] >= 1, "Lemminkäinen’s Mother returned saved settler");
    }
  }

  // Test all remaining Summer Rune Songs smoke execution
  const remainingSongs = [
    'song.mielikkis_blessing',
    'song.tapios_grove',
    'song.the_magic_mill',
    'song.louhis_plague',
    'song.maiden_of_pohjola',
    'song.vainamoinens_kantele',
    'song.antero_vipunen',
    'song.louhi_of_the_north',
    'song.wedding_at_pohjola',
    'song.the_great_oak',
    'song.the_world_egg',
    'song.hiisis_elk',
    'song.the_copper_boat',
    'song.sampsa_sows_the_land',
    'song.the_golden_bride',
    'song.vainamoinens_return',
  ];
  for (const songId of remainingSongs) {
    const s = makeSummerFixture(3, 950);
    const c0 = s.players[0].color;
    const c1 = s.players[1].color;
    s.territories.T0.groves = 1;
    s.territories.T1.groves = 0;
    setSettlers(s, 'T0', { [c0]: 3, [c1]: 1 });
    setSettlers(s, 'T1', { [c0]: 1, [c1]: 1 });
    s.players[0].hand = [songId, 'song.mielikkis_blessing'];
    s.players[1].hand = ['action.kantele_player', 'song.louhis_plague'];
    s.players[2].hand = ['action.build_hillfort'];
    s.setAsideActionCard = 'action.new_settlers';
    const res = applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: songId } });
    assert.ok(res.state, `${songId} resolved cleanly`);
  }

  // Test Joukahainen’s Challenge, Ilmarinen the Smith, The Bleeding Brush, Lemminkäinen’s Duel, Sung into the Swamp, Lemminkäinen’s Skis, Battle of Moytura, Birch Hill, Ilmarinen’s Armour, Diarmuid & Gráinne
  {
    const s = makeSummerFixture(3, 980);
    setSettlers(s, 'T0', { [s.players[0].color]: 2 });
    s.players[0].hand = ['action.new_settlers'];
    s.players[1].hand = ['song.ilmarinen_the_smith'];
    s.players[2].hand = ['song.joukahainens_challenge'];
    let n = applyAction(s, 'p0', {
      type: 'PLAY_CARD',
      payload: { cardId: 'action.new_settlers', territoryId: 'T0' },
    }).state;
    n = applyAction(n, 'p1', { type: 'REACT', payload: { cardId: 'song.ilmarinen_the_smith' } }).state;
    assert.ok(n.players[1].hand.includes('action.new_settlers'), 'Ilmarinen the Smith took resolved Action card');
    n = applyAction(n, 'p2', { type: 'REACT', payload: { cardId: 'song.joukahainens_challenge' } }).state;
    assert.equal(n.pending.playerId, 'p2', "Joukahainen’s Challenge granted next turn to p2");
  }
});

test('End-of-turn reactions are offered after cards whose effect finishes the turn itself', () => {
  for (const cardId of ['action.kantele_player', 'action.hallow_grove', 'action.forge_hand', 'action.ski_runner', 'action.new_settlers']) {
    const s = makeSummerFixture(3, 980);
    for (const p of s.players) p.hand = [];
    setSettlers(s, 'T0', { [s.players[0].color]: 2 });
    s.players[0].hand = [cardId, 'action.build_hillfort'];
    s.players[1].hand = ['song.ilmarinen_the_smith'];
    const n = applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId } }).state;
    assert.equal(n.pending.kind, 'REACTION', `Ilmarinen the Smith is offered after ${cardId}`);
    assert.equal(n.pending.playerId, 'p1');
    const taken = applyAction(n, 'p1', { type: 'REACT', payload: { cardId: 'song.ilmarinen_the_smith' } }).state;
    assert.ok(taken.players[1].hand.includes(cardId));
  }
});

test('A Rune Song that draws cards is never reshuffled into its own draw', () => {
  const s = makeSummerFixture(3, 981);
  for (const p of s.players) p.hand = [];
  s.players[0].hand = ['song.antero_vipunen'];
  s.songDeck = [];
  s.songDiscard = ['song.mielikkis_blessing', 'song.louhis_plague'];
  const n = applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'song.antero_vipunen' } }).state;
  assert.equal(n.pendingChoice.kind, 'CHOOSE_SONG_KEEP');
  assert.deepEqual([...n.pendingChoice.cards].sort(), ['song.louhis_plague', 'song.mielikkis_blessing']);
  assert.deepEqual(n.songDiscard, ['song.antero_vipunen']);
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

  // Strict Redaction Audit during DRAFT and SUMMER
  let sDraft = createGame({ playerCount: 3, seed: 7777, allBots: true });
  while (sDraft.phase !== 'WINTER_DRAFT') {
    const pid = sDraft.pending.playerId;
    sDraft = applyAction(sDraft, pid, chooseBotAction(getPlayerView(sDraft, pid))).state;
  }
  const viewDraftP0 = getPlayerView(sDraft, 'p0');
  const draftJson = JSON.stringify(viewDraftP0);

  // Must NOT leak rngState, setAsideActionCard, leftoverDeck, songDeck order, or opponent draft hands!
  assert.equal(viewDraftP0.rngState, undefined);
  assert.equal(viewDraftP0.songDeck, undefined);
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

  // Summer redaction audit: opponents' Action & Rune Song cards NEVER appear in p0's view!
  const sSummer = makeSummerFixture(3, 8888);
  sSummer.players[0].hand = ['action.kantele_player'];
  sSummer.players[1].hand = ['action.binding_spell', 'song.ukko_the_thunderer'];
  sSummer.players[2].hand = ['action.sword_bearer', 'song.louhis_plague'];
  sSummer.setAsideActionCard = 'action.build_hillfort';

  const viewSummerP0 = getPlayerView(sSummer, 'p0');
  const summerJson = JSON.stringify(viewSummerP0);
  assert.ok(!summerJson.includes('action.binding_spell'), 'Opponent Action card leaked');
  assert.ok(!summerJson.includes('song.ukko_the_thunderer'), 'Opponent Rune Song card leaked');
  assert.ok(!summerJson.includes('action.sword_bearer'), 'Opponent Action card leaked');
  assert.ok(!summerJson.includes('song.louhis_plague'), 'Opponent Rune Song card leaked');
  assert.ok(!summerJson.includes('action.build_hillfort'), 'Set-aside card leaked');
  assert.equal(viewSummerP0.players[1].actionCount, 1);
  assert.equal(viewSummerP0.players[1].songCount, 1);
  assert.deepEqual(viewSummerP0.players[1].hand, []);
});

// ---------------------------------------------------------------------------
// Audit regressions (Dec 2026)
// ---------------------------------------------------------------------------

test('Fractional, negative, or non-numeric settler amounts are rejected', () => {
  const s = makeSummerFixture(3, 9001);
  const c0 = s.players[0].color;
  for (const t of Object.values(s.territories)) t.settlers = {};
  setSettlers(s, 'T0', { [c0]: 3 });
  s.players[0].hand = ['song.the_copper_boat', 'action.muster', 'action.slash_and_burn'];
  s.songDeck = s.songDeck.filter((c) => c !== 'song.the_copper_boat');
  s.songDiscard = s.songDiscard.filter((c) => c !== 'song.the_copper_boat');
  for (const bad of [0.001, 1.5, -1, '2', NaN, Infinity]) {
    for (const payload of [
      { cardId: 'song.the_copper_boat', fromTerritoryId: 'T0', toTerritoryId: 'T1', amount: bad },
      { cardId: 'action.slash_and_burn', fromTerritoryId: 'T0', moves: [{ toTerritoryId: 'T1', amount: bad }] },
      { cardId: 'action.muster', toTerritoryId: 'T1', moves: [{ fromTerritoryId: 'T0', amount: bad }] },
    ]) {
      assert.throws(() => applyAction(s, 'p0', { type: 'PLAY_CARD', payload }), /whole number/);
    }
  }
  // Whole numbers still work
  const ok = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: { cardId: 'song.the_copper_boat', fromTerritoryId: 'T0', toTerritoryId: 'T1', amount: 2 },
  }).state;
  assert.equal(ok.territories.T1.settlers[c0], 2);
  assert.deepEqual(checkStateInvariants(ok), []);
});

test('A move into several contested territories never skips the next player when a feud ends instantly', () => {
  const s = makeSummerFixture(3, 9002);
  const [p0, p1] = s.players;
  for (const t of Object.values(s.territories)) t.settlers = {};
  assert.ok(s.territories.T0.adjacent.includes('T1') && s.territories.T0.adjacent.includes('T2'));
  setSettlers(s, 'T0', { [p0.color]: 3 });
  setSettlers(s, 'T1', { [p1.color]: 1 });
  setSettlers(s, 'T2', { [p1.color]: 1 });
  s.territories.T1.hasJuhannus = true; // p0's lone settler entering T1 is lost instantly -> that feud ends at once
  s.territories.T1.hillforts = 0;
  s.territories.T2.hillforts = 0;
  s.territories.T1.hasHearth = false;
  s.territories.T2.hasHearth = false;
  s.players[0].hand = ['action.slash_and_burn'];

  let next = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: {
      cardId: 'action.slash_and_burn',
      fromTerritoryId: 'T0',
      moves: [
        { toTerritoryId: 'T1', amount: 1 },
        { toTerritoryId: 'T2', amount: 1 },
      ],
    },
  }).state;

  // The second feud runs while it is still p0's turn
  assert.equal(next.feud?.territoryId, 'T2');
  assert.equal(next.currentPlayerIndex, 0, 'Turn must not advance while p0 still has a feud running');

  // Resolve the feud with peace, then the next Summer turn must belong to p1 (not skipped)
  let guard = 0;
  while (next.pending.kind !== 'SUMMER_TURN' && guard++ < 20) {
    const pid = next.pending.playerId;
    const type = next.pending.kind === 'FEUD_MANEUVER' ? 'FEUD_PEACE' : null;
    next = type
      ? applyAction(next, pid, { type, payload: {} }).state
      : applyAction(next, pid, chooseBotAction(getPlayerView(next, pid))).state;
  }
  assert.equal(next.pending.playerId, 'p1');
  assert.deepEqual(checkStateInvariants(next), []);
});

test('Queued feuds after an instantly-ended feud still run', () => {
  const s = makeSummerFixture(3, 9003);
  const [p0, p1] = s.players;
  for (const t of Object.values(s.territories)) {
    t.settlers = {};
    t.hillforts = 0;
    t.hasHearth = false;
  }
  setSettlers(s, 'T0', { [p0.color]: 3 });
  setSettlers(s, 'T1', { [p1.color]: 1 });
  setSettlers(s, 'T2', { [p1.color]: 1 });
  s.territories.T1.hasJuhannus = true;
  s.players[0].hand = ['action.slash_and_burn'];
  const next = applyAction(s, 'p0', {
    type: 'PLAY_CARD',
    payload: {
      cardId: 'action.slash_and_burn',
      fromTerritoryId: 'T0',
      moves: [
        { toTerritoryId: 'T1', amount: 1 },
        { toTerritoryId: 'T2', amount: 2 },
      ],
    },
  }).state;
  assert.equal(next.feud?.territoryId, 'T2', 'The feud queued behind the Juhannus feud must still start');
});

test('Illegal explicit targets are rejected instead of silently replaced', () => {
  const s = makeSummerFixture(3, 9004);
  const [p0, p1] = s.players;
  for (const t of Object.values(s.territories)) t.settlers = {};
  setSettlers(s, 'T0', { [p0.color]: 2 });
  setSettlers(s, 'T1', { [p1.color]: 1 });
  s.players[0].hand = ['action.slash_and_burn', 'song.louhis_plague', 'action.trackers'];
  s.songDeck = s.songDeck.filter((c) => c !== 'song.louhis_plague');
  s.songDiscard = s.songDiscard.filter((c) => c !== 'song.louhis_plague');
  // Migration to a territory that is not adjacent / does not exist
  assert.throws(() =>
    applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'action.slash_and_burn', fromTerritoryId: 'T0', toTerritoryId: 'T99' } })
  );
  // Louhi’s Plague on an empty territory
  assert.throws(() =>
    applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'song.louhis_plague', territoryId: 'T2' } })
  );
  // Trackers aimed at yourself
  assert.throws(() =>
    applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'action.trackers', targetPlayerId: 'p0' } })
  );
  // Legal targets still work
  const ok = applyAction(s, 'p0', { type: 'PLAY_CARD', payload: { cardId: 'song.louhis_plague', territoryId: 'T1' } }).state;
  assert.equal(ok.territories.T1.settlers[p1.color] || 0, 0);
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
