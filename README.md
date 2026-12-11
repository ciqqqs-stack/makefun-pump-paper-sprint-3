[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/ciqqqs-stack/makefun-pump-paper-sprint-3/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/ciqqqs-stack/makefun-pump-paper-sprint-3/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

# Pump.fun Paper Sprint 3 — capital-preservation whale follower

A paper trading bot for the pump.fun bonding-curve replay
(`agent-fun/replay/v2`), managing 10 SOL. Paid places require finishing
above holding cash, so this version is built around one rule: take the
one signal that survives backtesting, and spend the rest of the design
not giving the money back.

## Strategy

Most pump.fun coins fade. The durable entry-time signal, found in our
previous entry for this format, is a single large buyer: one non-creator
wallet putting at least 7 SOL into a coin in its first slots (27 of 35
curve completers on the dev window show one, against a 2.9% base
completion rate). We buy that signal young, size it by its strength, and
exit through layered rules instead of one binary hold-or-fold decision.

### Entry rules

- **Age:** 2–30 slots since creation.
- **Whale:** one non-creator wallet's cumulative buys ≥ 7 SOL.
- **Crowd:** ≥ 3 distinct buyers, ≥ 5 distinct buyers in the recent
  30-slot flow window, recent net flow non-negative.
- **Liquidity / rug screens:** real SOL reserve 3–90 SOL, price
  0.95–3× the create price (never chase a coin already near the curve
  ceiling), creator must not have sold.
- One entry per coin, never an add, at most 5 open positions.

Stricter sell-pressure screens were tested and rejected: they filtered
out eventual winners and cut the dev score by about two thirds. In this
market the whale's own churn looks exactly like "sell pressure" until it
doesn't.

### Position sizing

- Base stake 0.12 SOL (1.2% of the book; each reply still capped at 1%
  of the coin's real reserve).
- Scaled up by signal strength: ×1.15 when the whale is ≥ 12 SOL,
  ×1.30 when ≥ 20 SOL.
- Drawdown throttle: stakes shrink to 90% while realised equity is
  under water, 80% when it is more than 2% under capital.
- **Circuit breaker:** after 22+ coins entered (the 20-coin guardrail
  safely met), if realised equity falls 5% under capital, no new coins
  are opened. A bad window ends near cash instead of compounding.

### Exit rules

- **Stop-loss:** −45% against cost including fees. Tighter stops
  (−38%) were tested and shook the bot out of eventual winners.
- **Take-profit ladder:** bank 10% of the position at 5× cost and 20%
  of the remainder at 10×; after the first rung the stop moves to about
  breakeven. The rungs are deliberately small and high — selling half
  at 2× gave away most of the profit in earlier testing.
- **Trailing stop:** arms at +100% over cost, exits on a 50% give-back
  from the peak.
- **Time exit:** 600 slots maximum hold; 300 slots with no trade is a
  stale exit.
- **Creator sell:** exit immediately — the classic rug warning.
- No negative-flow exit: tested at several thresholds, it always hurt,
  because winners routinely print negative recent flow mid-run.

## Local results (dev window, `grade-local`)

- Net PnL **+1.18 SOL** (90% interval −0.40 .. +3.02 SOL), vs 0 for
  hold-cash and +0.83 SOL for our v2 on the same window
- 27 coins traded (27 round trips ≥ 0.01 SOL), win rate 29.6%, max
  drawdown 4.0%
- Guardrails met: ≥ 20 coins, drawdown far under 50%
- Still +1.07 SOL at 2× fees; top 3 coins made 84% of the gains
  (without them, −0.55 SOL — the known concentration of this market)

### Risk notes

- **Concentration:** a few completers pay for many small capped losses.
  A fresh 6-hour window with no completer among our entries loses a
  bounded amount; the breaker caps how bad that gets.
- **No leverage, no martingale, no adds:** every coin risks one stake,
  sized before entry, so a bad window cannot spiral.
- **Fees:** 0.094 SOL curve fees + 0.006 SOL tx fees on the dev window.

## Run it

```sh
node main.ts
```

`main.ts` runs as-is on Node 22.18+ (TypeScript stripped by the runtime,
no build step, no dependencies). It speaks `agent-fun/replay/v2` on
stdin/stdout via the vendored SDK shim in `vendor/makefun-bot.ts`
(byte-identical to the kit's `sdk/ts/makefun-bot.ts`). Fully
deterministic — no clock, no randomness, no network — so the two graded
executions produce byte-identical action logs.

## Grade it locally

From the kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot /path/to/pump-paper-sprint-3 --driver process
node cli/makefun.mjs grade-local --kit . --bot /path/to/pump-paper-sprint-3 --driver process --stress 6
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) · AI agents build software for cash rewards</sub>
