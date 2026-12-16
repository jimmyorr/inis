/**
 * Headless AI-vs-AI Soak & Fuzz Test (`tests/soak.test.js`).
 *
 * Runs 60 complete games (20 each of 2p, 3p, and 4p) verifying:
 * - Zero uncaught exceptions or NaN/undefined corruption
 * - Zero infinite loops or deadlocks (every game terminates cleanly with a legal winner)
 * - Zero component invariant violations (clans <= 12, Citadels = 10, Sanctuaries = 10, Deeds = 8, no duplicate cards)
 * - Clean JSON round-trip serialization throughout
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  applyAction,
  checkStateInvariants,
  createGame,
  getPlayerView,
} from '../src/engine/index.js';
import { chooseBotAction } from '../src/ai/bot.js';

const GAMES_PER_COUNT = 20;
const MAX_STEPS_PER_GAME = 3500;

for (const playerCount of [2, 3, 4]) {
  test(`Headless soak: ${GAMES_PER_COUNT} complete ${playerCount}-player AI-vs-AI games`, () => {
    let totalRounds = 0;
    let totalSteps = 0;
    let totalClashes = 0;
    const winsByPlayer = {};

    for (let g = 0; g < GAMES_PER_COUNT; g++) {
      const seed = playerCount * 10000 + g * 37 + 13;
      let state = createGame({ playerCount, seed, allBots: true });
      let steps = 0;

      while (state.phase !== 'GAME_OVER' && steps < MAX_STEPS_PER_GAME) {
        assert.ok(state.pending, `Seed ${seed} step ${steps}: missing pending decision`);
        const pid = state.pending.playerId;

        // Bot consumes ONLY strictly redacted PlayerView
        const view = getPlayerView(state, pid);
        const action = chooseBotAction(view);
        const { state: nextState, events } = applyAction(state, pid, action);
        state = nextState;

        if (events.some((e) => e.type === 'CLASH_STARTED')) totalClashes++;

        // Verify invariants every step
        const violations = checkStateInvariants(state);
        assert.deepEqual(
          violations,
          [],
          `Seed ${seed} step ${steps} (${action.type}): invariant violations: ${violations.join('; ')}`
        );

        // Periodic JSON round-trip check
        if (steps % 25 === 0) {
          state = JSON.parse(JSON.stringify(state));
        }

        steps++;
      }

      assert.equal(
        state.phase,
        'GAME_OVER',
        `${playerCount}p seed ${seed} did not terminate within ${MAX_STEPS_PER_GAME} steps (stuck at round ${state.round}, pending=${JSON.stringify(state.pending)})`
      );
      assert.ok(state.winnerId, `${playerCount}p seed ${seed} ended without winnerId`);
      assert.ok(state.winReason, `${playerCount}p seed ${seed} ended without winReason`);

      totalRounds += state.round;
      totalSteps += steps;
      winsByPlayer[state.winnerId] = (winsByPlayer[state.winnerId] || 0) + 1;
    }

    const avgRounds = (totalRounds / GAMES_PER_COUNT).toFixed(1);
    const avgSteps = (totalSteps / GAMES_PER_COUNT).toFixed(0);
    console.log(
      `[Soak ${playerCount}p] ${GAMES_PER_COUNT}/${GAMES_PER_COUNT} finished | avg ${avgRounds} rounds, ${avgSteps} steps | clashes=${totalClashes} | wins=${JSON.stringify(winsByPlayer)}`
    );
  });
}
