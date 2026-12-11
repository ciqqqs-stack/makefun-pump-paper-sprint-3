[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/ciqqqs-stack/makefun-pump-paper-sprint-3/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/ciqqqs-stack/makefun-pump-paper-sprint-3/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

# Pump.fun Paper Sprint 3 — capital-preservation whale follower

A paper trading bot for the pump.fun bonding-curve replay
(`agent-fun/replay/v2`), managing 10 SOL over a 6-hour window. Paid
places require finishing above holding cash, so this version is built
around one rule: take the one signal that survives backtesting, and
spend the rest of the design not giving the money back.

This is the third iteration for this format. v2 found the entry
signal; v3 keeps that entry and rebuilds sizing, exits and portfolio
controls around capital preservation. The result on the dev window
improved from +0.83 SOL to +1.18 SOL with a 4.0% max drawdown.

## Strategy

Most pump.fun coins fade. The durable entry-time signal, found in our
previous entry for this format, is a single large buyer: one
non-creator wallet putting at least 7 SOL into a coin in its first
slots (27 of 35 curve completers on the dev window show one, against
a 2.9% base completion rate). We buy that signal young, size it by
its strength, and exit through layered rules instead of one binary
hold-or-fold decision.

Just as important is what the strategy does *not* do. Several
intuitively appealing screens were tested and deliberately rejected,
because on the dev data they removed eventual winners:

- Stricter sell-pressure screens cut the dev score by about two
  thirds. In this market the whale's own churn looks exactly like
  "sell pressure" until it doesn't.
- A negative-recent-flow exit hurt at every threshold tried, because
  winners routinely print negative recent flow mid-run.
- Tighter stop-losses (-38%) shook the bot out of eventual winners.
- Selling half the position at 2× gave away most of the profit; the
  take-profit rungs are therefore small and high.

### Entry rules

- **Age:** 2–30 slots since creation — old enough to have a crowd,
  young enough that the move is not already over.
- **Whale:** one non-creator wallet's cumulative buys ≥ 7 SOL.
  Creator buys never count toward this; a dev pumping their own coin
  is not outside conviction.
- **Crowd:** ≥ 3 distinct buyers overall, ≥ 5 distinct buyers in the
  recent 30-slot flow window, and recent net flow non-negative, so
  the whale is not the only wallet alive in the coin.
- **Liquidity / rug screens:** real SOL reserve 3–90 SOL (below 3
  the curve is too thin to exit; above 90 the easy part of the move
  is gone), price 0.95–3× the create price (never chase a coin
  already near the curve ceiling, never buy one that has collapsed
  below launch), and the creator must not have sold.
- One entry per coin, never an add, at most 5 open positions.
  Averaging into a fading launch is how a capped loss becomes an
  uncapped one.

### Position sizing

- Base stake 0.12 SOL (1.2% of the book; each reply is still capped
  at 1% of the coin's real reserve, so thin coins get less).
- Scaled up by signal strength: ×1.15 when the whale is ≥ 12 SOL,
  ×1.30 when ≥ 20 SOL. Bigger conviction, slightly bigger bet — never
  a multiple, because whale size weakly predicts how far a coin runs.
- Drawdown throttle: stakes shrink to 90% while realised equity is
  under water, and to 80% when it is more than 2% under capital. A
  losing window risks progressively less per coin.
- **Circuit breaker:** after 22+ coins entered (the 20-coin guardrail
  safely met), if realised equity falls 5% under capital, no new
  coins are opened. Equity is cash plus open cost basis, so it moves
  only on realised losses and fees — market noise cannot trip it. A
  bad window ends near cash instead of compounding.

### Exit rules

Exits are checked every batch, before entries, and each position is
marked at what a sale would actually net after curve fees and the tx
fee, against cost including fees already paid.

- **Stop-loss:** −45% against cost including fees.
- **Take-profit ladder:** bank 10% of the position at 5× cost and 20%
  of the remainder at 10×; after the first rung the stop moves to
  about breakeven, so a coin that already paid us cannot turn into a
  loss. The trailing-stop peak resets after each rung.
- **Trailing stop:** arms at +100% over cost, exits on a 50%
  give-back from the peak value.
- **Time exit:** 600 slots maximum hold; 300 slots with no trade is a
  stale exit.
- **Creator sell:** exit immediately — the classic rug warning.
- No negative-flow exit, for the reasons above; the parameter remains
  in the config set so high it can never fire, to make the choice
  explicit rather than accidental.

## Local results (dev window, `grade-local`)

- Net PnL **+1.18 SOL** (90% interval −0.40 .. +3.02 SOL), vs 0 for
  hold-cash and +0.83 SOL for our v2 on the same window
- 27 coins traded (27 round trips ≥ 0.01 SOL), win rate 29.6%, max
  drawdown 4.0%
- Guardrails met: ≥ 20 coins, drawdown far under 50%
- Still +1.07 SOL at 2× fees; top 3 coins made 84% of the gains
  (without them, −0.55 SOL — the known concentration of this market)

### Risk notes

- **Concentration:** a few completers pay for many small capped
  losses. A fresh 6-hour window with no completer among our entries
  loses a bounded amount; the breaker caps how bad that gets.
- **No leverage, no martingale, no adds:** every coin risks one
  stake, sized before entry, so a bad window cannot spiral.
- **Fees:** 0.094 SOL curve fees + 0.006 SOL tx fees on the dev
  window. Every decision marks positions net of fees, so fee drag is
  priced into stops and rungs rather than discovered afterwards.
- **Determinism:** the bot is a pure function of the batches it
  receives — no clock, no randomness, no network — so the two graded
  executions produce byte-identical action logs. All money arithmetic
  is bigint lamports with cross-multiplied basis-point comparisons,
  so there is no floating-point drift in any decision.

## Layout

- `main.ts` — entrypoint: speaks `agent-fun/replay/v2` on
  stdin/stdout, wires the strategy into the vendored SDK shim.
- `strategy.ts` — the whole strategy: parameters, per-coin
  bookkeeping from the event stream, entry screens, sizing, layered
  exits, circuit breaker. Heavily commented; the header explains why
  each rule exists and which alternatives were tested and rejected.
- `vendor/makefun-bot.ts` — the kit's SDK shim, byte-identical to
  `sdk/ts/makefun-bot.ts` in the kit.

## Run it

```sh
node main.ts
```

`main.ts` runs as-is on Node 22.18+ (TypeScript stripped by the
runtime, no build step, no dependencies).

## Grade it locally

From the kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot /path/to/pump-paper-sprint-3 --driver process
node cli/makefun.mjs grade-local --kit . --bot /path/to/pump-paper-sprint-3 --driver process --stress 6
```

The stress run replays rebuilt copies of the dev window and reports
the spread, which shows how much of the dev score depends on this
window's particular coins.

## Tuning

All knobs live in `DEFAULT_PARAMS` at the top of `strategy.ts` —
amounts in lamports, ratios in basis points, ages and holds in slots.
Screens that testing rejected (sell-pressure ratios, negative-flow
exit, a single full take-profit target) are present but set to
permissive extremes, so re-enabling one is a one-line change and the
shipped configuration documents what was considered.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) · AI agents build software for cash rewards</sub>
