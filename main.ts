// Entrypoint: run the capital-preservation whale follower (v3) on agent-fun/replay/v2.
//
// Reads harness messages (hello / batch / done) from stdin, answers each
// batch with the strategy's orders on stdout, and exits when the replay ends.
// Runs as-is on Node 22.18+ (TypeScript stripped by the runtime, no build
// step, no dependencies). Diagnostics go to stderr; stdout carries replies
// only. Fully deterministic: no clock, no randomness, no network.
//
// What it does, in one line: it buys a coin only after a single non-creator
// wallet has put >= 7 SOL into it in its first slots, sizes by signal
// strength under a drawdown throttle, and exits through a tight stop, a
// two-rung take-profit ladder, a trailing stop and a time limit — built to
// finish above holding cash. The full reasoning is in strategy.ts.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

// The shipped settings: the capital-preservation whale follower (v3), tuned on the dev
// window (see strategy.ts and README.md for the numbers behind each knob).
const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onHello(state) {
    console.error(
      `hello: capital ${state.hello.capital.lamports} lamports, ` +
        `max ${state.hello.caps.max_open_positions} open positions, seed ${state.hello.seed}`,
    );
  },
  onBatch(state, batch) {
    // One order list per batch, at most the harness cap; the strategy itself
    // enforces the 5-open-position cap and the 1%-of-real-reserve size cap.
    return strategy.onBatch(state, batch);
  },
  onDone(state, done) {
    console.error(
      `done: ${done.reason} after ${state.seq} batches, ` +
        `cash ${state.cash} lamports, open positions ${state.positions.size}`,
    );
  },
});
