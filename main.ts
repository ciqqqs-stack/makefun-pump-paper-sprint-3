// Entrypoint: run the capital-preservation whale follower (v3) on
// agent-fun/replay/v2.
//
// Protocol
// --------
// The harness speaks first: a `hello` message carrying the capital,
// caps and seed, then a stream of `batch` messages (events, marks and
// fills for one slot range), and finally `done`. For every batch we
// answer on stdout with the strategy's order list for that batch —
// buys and sells the replay then executes against the bonding curves.
// Diagnostics go to stderr only; stdout carries replies and nothing
// else, so a stray log line can never corrupt the protocol.
//
// What the bot does, in one line: it buys a coin only after a single
// non-creator wallet has put >= 7 SOL into it in its first slots,
// sizes the stake by signal strength under a drawdown throttle, and
// exits through a -45% stop, a two-rung take-profit ladder, a trailing
// stop and a time limit — all built to finish above holding cash. The
// full reasoning, including which alternative rules were tested and
// rejected, is in strategy.ts; the numbers are in README.md.
//
// Runtime
// -------
// Runs as-is on Node 22.18+ (TypeScript stripped by the runtime, no
// build step, no dependencies). Fully deterministic: no clock, no
// randomness, no network, no filesystem access. The same batches in
// always produce the same orders out, so the two graded executions
// produce byte-identical action logs.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

// The shipped settings: the capital-preservation whale follower (v3),
// tuned on the dev window (see strategy.ts and README.md for the
// numbers behind each knob). One strategy instance for the whole run;
// all of its state is built from the batches it sees, starting empty
// — there is no warm-up data and nothing is read from disk.
const strategy = createStrategy(DEFAULT_PARAMS);

await runBot({
  onHello(state) {
    // One stderr line so a human watching the run can confirm the
    // capital and caps the harness actually granted.
    console.error(
      `hello: capital ${state.hello.capital.lamports} lamports, ` +
        `max ${state.hello.caps.max_open_positions} open positions, seed ${state.hello.seed}`,
    );
  },
  onBatch(state, batch) {
    // One order list per batch, at most the harness cap. The strategy
    // itself enforces the open-position cap and the per-reply size cap
    // (1% of a coin's real reserve), checks exits before entries, and
    // never returns orders for a coin it has already retired.
    return strategy.onBatch(state, batch);
  },
  onDone(state, done) {
    // Final stderr summary: why the replay ended, how many batches it
    // ran, and the cash/positions left on the table at the end.
    console.error(
      `done: ${done.reason} after ${state.seq} batches, ` +
        `cash ${state.cash} lamports, open positions ${state.positions.size}`,
    );
  },
});
