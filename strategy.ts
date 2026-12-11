// Capital-preservation whale follower for the pump.fun 6-hour paper replay
// (agent-fun/replay/v2), v3 — revised build.
//
// Why this shape?
// ----------------
// Paid places in this sprint require finishing above simply holding cash,
// so the design goal is not "find every moonshot"; it is "take the one
// entry signal that survived honest backtesting, size it modestly, and
// then refuse to give the money back". Everything below serves that.
//
// The entry signal
// ----------------
// In our earlier entry for this format, one pattern separated eventual
// curve completers from the mass of coins that fade: a single
// non-creator wallet putting at least 7 SOL into a young coin. On the
// dev window, 27 of the 35 curve completers show such a whale, against
// a base completion rate of about 2.9%. No other cheap screen we tried
// (sell-pressure ratios, flow thresholds, buyer-count ceilings) added
// edge on top of it; several actively removed eventual winners. So v3
// keeps the whale as the gate and rebuilds sizing and exits around
// capital preservation instead of adding more entry filters.
//
// Position sizing
// ---------------
// - Base stake 0.12 SOL, i.e. 1.2% of the 10 SOL book. The harness also
//   caps every reply at 1% of a coin's real reserve, so thin coins get
//   a smaller stake automatically.
// - Signal-strength scaling: +15% when the whale is at least 12 SOL,
//   +30% when it is at least 20 SOL. Bigger conviction, slightly bigger
//   bet — but never a multiple, because whale size is a weak predictor
//   of how far a coin runs.
// - Drawdown throttle: stakes shrink to 90% while realised equity is
//   under water and to 80% once it is more than 2% under capital. A
//   losing window therefore risks progressively less per coin.
// - One entry per coin, never an add. Averaging into a fading launch
//   is how paper bots turn a capped loss into an uncapped one.
//
// Rug / liquidity screens (entry)
// -------------------------------
// - The creator must not have sold before we enter.
// - Real SOL reserve between 3 and 90 SOL: below 3 the curve is too
//   thin to exit; above 90 the easy part of the move is gone.
// - Price between 0.95x and 3x the create price: never chase a coin
//   that is already near the curve ceiling, and do not buy a coin that
//   has already collapsed below its launch price.
// - At least 3 distinct buyers overall and 5 distinct buyers in the
//   recent 30-slot window, with recent net flow non-negative, so the
//   whale is not the only wallet alive in the coin.
// Stricter sell-pressure screens were tested and rejected: they
// filtered out eventual winners and cut the dev score by two thirds.
// In this market the whale's own churn looks exactly like sell
// pressure until it doesn't.
//
// Exits (layered, checked every batch, before entries)
// -----------------------------------------------------
// - Stop-loss at -45% against cost including fees. Tighter (-38%) was
//   tested and shook us out of eventual winners; looser lets a dead
//   coin bleed.
// - Take-profit ladder: bank 10% of the position at 5x cost and 20% of
//   the remainder at 10x. The rungs are deliberately small and high —
//   selling half at 2x gave away most of the profit in testing. After
//   the first rung the stop moves to about breakeven, so a coin that
//   already paid us cannot turn into a loss.
// - Trailing stop: arms at +100% over cost, exits on a 50% give-back
//   from the best value seen.
// - Time exits: 600 slots maximum hold, and 300 slots with no trade at
//   all counts as stale.
// - Creator sells while we hold: exit immediately, the classic rug
//   warning.
// - Deliberately NO negative-flow exit: tested at several thresholds
//   it always hurt, because winners routinely print negative recent
//   flow mid-run. The parameter stays in the config, set so high it
//   can never fire, to make that choice explicit.
//
// Portfolio circuit breaker
// -------------------------
// Once 22+ coins have been entered (the 20-coin guardrail safely met)
// and realised equity is 5% under capital, no new coins are opened.
// Equity here is cash plus open cost basis, so it moves only on
// realised losses and fees; market noise on open positions cannot trip
// it. A bad window then ends near cash instead of compounding.
//
// Dev window (grade-local): +1.18 SOL, 27 coins, 29.6% win rate, 4.0%
// max drawdown, vs +0.83 SOL for v2 and 0 for hold-cash. The score is
// still concentrated — the top 3 coins make 84% of gains — which is
// the shape of this market, not a bug; the breaker and throttle bound
// the other tail.
//
// Determinism
// -----------
// Everything here is a pure function of the batches the harness sends:
// no clock, no randomness, no I/O, no network. The two graded runs
// therefore produce byte-identical action logs. All money arithmetic
// is bigint lamports; basis-point comparisons cross-multiply instead
// of dividing, so there is no floating-point drift in any decision.

import { BPS, type BotState, type Batch, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

/**
 * Every tunable knob of the strategy, in one place. Amounts are
 * lamports, ratios are basis points (10_000 bps = 100%), ages and
 * holds are slots. DEFAULT_PARAMS below is the shipped configuration;
 * the interface exists so the same engine can be re-tuned without
 * touching the decision code.
 */
export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports to aim for per coin in total (each reply is still capped at 1% of real SOL). */
  stakeLamports: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: number;
  /** Buys after the first one, each on a later batch, while the coin keeps qualifying. */
  maxAdds: number;
  /** An add needs the price at least this far (bps) above the previous buy's decision price. */
  addStepBps: number;
  /** An add waits this many slots after the previous buy was decided. */
  addDelay: number;
  /** Lamports per add (each still capped at 1% of real SOL). */
  addLamports: number;
  /** An add needs the recent net flow at least this. */
  addMinFlowLamports: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: number;
  maxRealSol: number;
  /** Distinct (non-creator) buyers seen before entry, at least this many... */
  minBuyers: number;
  /** ...and at most this many (a launch bundled by a huge cluster is a dump in waiting). */
  maxBuyers: number;
  /** Largest cumulative buy (lamports) by a single non-creator wallet before entry. */
  minBiggestBuyLamports: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Largest single non-creator sell seen, as bps of the real SOL reserve before it, at most. */
  maxBigSellBps: number;
  /** Price now over the create price, as bps: window. */
  minRunupBps: number;
  maxRunupBps: number;
  /** The recent-flow window (slots) and what it must show. */
  flowWindow: number;
  minFlowLamports: number;
  minRecentBuyers: number;
  /** Creator sold before entry: skip the coin. */
  skipDevSold: boolean;
  /** Slippage allowed on buys (bps). */
  buySlippageBps: number;
  /** First take-profit: sell tp1PartBps of the position once it is worth tp1Bps over its cost. */
  tp1Bps: number;
  tp1PartBps: number;
  /** Second ladder rung: sell tp2PartBps of what remains once worth tp2Bps over cost. */
  tp2Bps: number;
  tp2PartBps: number;
  /** Portfolio circuit breaker: no new entries once equity (cash + cost basis) is this far under capital (bps), after minEntriesForBreaker entries. */
  breakerBps: number;
  minEntriesForBreaker: number;
  /** Stake multiplier (bps) when the whale is huge / large / merely qualifying. */
  stakeHugeWhaleBps: number;
  stakeLargeWhaleBps: number;
  stakeBaseBps: number;
  /** After the first take-profit, the rest stops out at this much under its cost (bps; negative = above). */
  slAfterTp1Bps: number;
  /** Exit when the position is worth this much over its cost (bps). */
  tpBps: number;
  /** Exit when it is worth this much under its cost (bps). */
  slBps: number;
  /** Trailing stop: once up at least trailArmBps, exit on a fall of trailBps from the best value. */
  trailArmBps: number;
  trailBps: number;
  /** Exit after holding this many slots. */
  maxHold: number;
  /** Exit when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Exit when the recent net flow falls below minus this many lamports. */
  exitFlowLamports: number;
  /**
   * Guardrail pacing: the run must make at least 200 fills. When the bot's filled-order count runs
   * behind fillTarget prorated over the window (windowSeconds of block time from the first event),
   * each order is split into pieces sent in the same reply (baseSplit normally, up to maxSplit).
   */
  fillTarget: number;
  windowSeconds: number;
  baseSplit: number;
  maxSplit: number;
  /** Smallest buy piece worth sending (lamports). */
  minPieceLamports: number;
}

/**
 * The shipped configuration. Each value is the survivor of a small
 * sweep on the dev window; the header comment explains the reasoning
 * behind the load-bearing ones (whale threshold, stake, stop, ladder,
 * breaker). Knobs set to permissive extremes (maxSellRatioBps,
 * maxBigSellBps, tpBps, exitFlowLamports) are screens that testing
 * rejected — they stay visible here rather than being deleted, so a
 * reader can see they were considered and deliberately disabled.
 */
export const DEFAULT_PARAMS: Params = {
  // Entry window: old enough to have a crowd, young enough to matter.
  minAge: 2,
  maxAge: 30,
  // 0.12 SOL base stake; adds disabled entirely (one shot per coin).
  stakeLamports: 120_000_000,
  minBuyLamports: 5_000_000,
  maxAdds: 0,
  addStepBps: 1000,
  addDelay: 2,
  addLamports: 30_000_000,
  addMinFlowLamports: 0,
  // Liquidity window: 3..90 SOL of real reserve.
  minRealSol: 3_000_000_000,
  maxRealSol: 90_000_000_000,
  minBuyers: 3,
  maxBuyers: 10_000,
  // The whale: one non-creator wallet in for at least 7 SOL.
  minBiggestBuyLamports: 7_000_000_000,
  // Sell-pressure screens: tested, rejected, disabled.
  maxSellRatioBps: 10_000,
  maxBigSellBps: 10_000,
  // Price window vs create: 0.95x .. 3x.
  minRunupBps: 9500,
  maxRunupBps: 30_000,
  // Recent flow: last 30 slots, net non-negative, 5+ distinct buyers.
  flowWindow: 30,
  minFlowLamports: 0,
  minRecentBuyers: 5,
  skipDevSold: true,
  buySlippageBps: 10_000,
  // Ladder: 10% at 5x cost, then 20% of the rest at 10x cost.
  tp1Bps: 40_000,
  tp1PartBps: 1000,
  tp2Bps: 90_000,
  tp2PartBps: 2000,
  // Breaker: -5% realised equity after 22 entries stops new coins.
  breakerBps: 500,
  minEntriesForBreaker: 22,
  // Stake scaling by whale size: x1.30 / x1.15 / x1.00.
  stakeHugeWhaleBps: 13_000,
  stakeLargeWhaleBps: 11_500,
  stakeBaseBps: 10_000,
  // After rung one, stop sits 5% above cost (roughly breakeven net).
  slAfterTp1Bps: -500,
  // No single full take-profit target; the ladder + trail do that job.
  tpBps: 1_000_000,
  // Stop-loss -45%; trailing stop arms at +100%, fires on -50% give-back.
  slBps: 4500,
  trailArmBps: 10_000,
  trailBps: 5000,
  // Time discipline: 600 slots max hold, 300 quiet slots = stale.
  maxHold: 600,
  exitOnDevSell: true,
  staleSlots: 300,
  // Negative-flow exit: tested, always hurt, disabled.
  exitFlowLamports: 1_000_000_000_000,
  // Fill pacing for the guardrail (splitting currently off: 1 piece).
  fillTarget: 300,
  windowSeconds: 21_600,
  baseSplit: 1,
  maxSplit: 1,
  minPieceLamports: 2_000_000,
};

/** One observed trade, kept only while it is inside the flow window. */
interface TradeTick {
  slot: number;
  wasBuy: boolean;
  amountLamports: bigint;
  user: Pubkey;
}

/**
 * Everything the strategy remembers about one launched coin. Built
 * purely from the event stream: create event first, then every trade
 * folded in as batches arrive.
 */
interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** The create-time reserves: the price run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  /** Cumulative lamports bought per non-creator wallet (the whale signal lives here). */
  boughtPerWallet: Map<Pubkey, bigint>;
  /** Largest cumulative buy by one non-creator wallet. */
  largestWalletBuy: bigint;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  /** Trades of the last flowWindow slots (older ones dropped as new ones come). */
  recent: TradeTick[];
  buysSent: number;
  spentSent: bigint;
  /** Decision price (vq/vt as a pair) of the last buy sent. */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  lastBuySlot: number;
  /** Never buy it again (exited, filtered out for good, or completed). */
  done: boolean;
  complete: boolean;
}

/** Bookkeeping for one open position, beyond what the harness reports. */
interface Held {
  entrySlot: number;
  feesPaid: bigint;
  peakValue: bigint;
  creatorSoldBeforeEntry: boolean;
  tookFirstProfit: boolean;
  /** Ladder rungs already banked (0, 1 or 2). */
  profitStage: number;
}

export interface Strategy {
  onBatch(state: BotState, batch: Batch): OrderInput[];
}

/** Curve fees on a sale: 95 bps protocol + 30 bps creator, in bps. */
const FEE_BPS = 125n;

/**
 * Lamports a sale of `tokens` against reserves (vq, vt) would actually
 * pay, after the curve's fees. This is the constant-product payout
 * (tokens * vq / (vt + tokens)) minus fees, rounded against us — the
 * conservative mark every exit decision uses, so we never stop out (or
 * take profit) on a value we could not actually realise.
 */
function netSellProceeds(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n || vq <= 0n) return 0n;
  const gross = (tokens * vq) / (vt + tokens);
  return gross - (gross * FEE_BPS + BPS - 1n) / BPS;
}

/**
 * Build the strategy. All state lives in this closure: the coin book,
 * the open-trade book, the set of mints with a sell already in flight,
 * and the fill-pacing clock. Nothing is shared between instances and
 * nothing persists outside the run.
 */
export function createStrategy(params: Params = DEFAULT_PARAMS): Strategy {
  const P = params;
  const trackedCoins = new Map<Pubkey, Coin>();
  const openTrades = new Map<Pubkey, Held>();
  /** Mints with a sell in flight, so we never double-sell a position. */
  const selling = new Set<Pubkey>();
  const stake = BigInt(P.stakeLamports);
  const minBuy = BigInt(P.minBuyLamports);
  let firstTime: number | null = null;
  let nowTime = 0;
  let filled = 0;

  /**
   * How many pieces to split an order into right now: baseSplit
   * normally, more when the filled-order count lags the pace needed
   * to clear the fill guardrail by the end of the window.
   */
  function splitCount(): number {
    if (firstTime === null) return P.baseSplit;
    const elapsed = Math.max(0, Math.min(P.windowSeconds, nowTime - firstTime));
    const due = (P.fillTarget * elapsed) / P.windowSeconds;
    if (filled >= due) return P.baseSplit;
    const behind = due - filled;
    return Math.min(P.maxSplit, P.baseSplit + (behind > P.fillTarget * 0.15 ? 2 : 1));
  }

  /** Sell all of `tokens` as k orders in one reply (last piece takes the remainder). */
  function splitSellOrders(mint: Pubkey, tokens: bigint, k: number, room: number): OrderInput[] {
    const n = BigInt(Math.max(1, Math.min(k, room)));
    const out: OrderInput[] = [];
    const piece = tokens / n;
    if (piece === 0n) return [{ side: 'sell', mint, token_amount: tokens, max_slippage_bps: 10_000 }];
    for (let i = 0n; i < n; i++) {
      const amt = i === n - 1n ? tokens - piece * (n - 1n) : piece;
      out.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: 10_000 });
    }
    return out;
  }

  /** Buy `amount` lamports as up to k orders in one reply (pieces of at least minPieceLamports). */
  function splitBuyOrders(mint: Pubkey, amount: bigint, k: number, room: number): OrderInput[] {
    let n = BigInt(Math.max(1, Math.min(k, room)));
    const minPiece = BigInt(P.minPieceLamports);
    while (n > 1n && amount / n < minPiece) n -= 1n;
    const piece = amount / n;
    const out: OrderInput[] = [];
    for (let i = 0n; i < n; i++) {
      const amt = i === n - 1n ? amount - piece * (n - 1n) : piece;
      out.push({ side: 'buy', mint, quote_lamports: amt, max_slippage_bps: P.buySlippageBps });
    }
    return out;
  }

  /**
   * Fold one batch's events into the per-coin bookkeeping: new
   * launches start a Coin record, trades update the whale/crowd/flow
   * aggregates, and a completion event retires the coin for good.
   * Trades for mints we never saw created are ignored — without the
   * create reserves we cannot measure run-up, so we cannot trade them.
   */
  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        trackedCoins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          trades: 0,
          buyers: new Set(),
          boughtPerWallet: new Map(),
          largestWalletBuy: 0n,
          bought: 0n,
          soldByOthers: 0n,
          bigSellBps: 0n,
          devSold: false,
          lastTradeSlot: e.slot,
          recent: [],
          buysSent: 0,
          spentSent: 0n,
          lastBuyVq: 0n,
          lastBuyVt: 1n,
          lastBuySlot: 0,
          done: false,
          complete: false,
        });
      } else if (e.event === 'TradeEvent') {
        const c = trackedCoins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, wasBuy: e.is_buy, amountLamports: sol, user: e.user });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (!isDev) {
            // The whale signal: cumulative buys per non-creator wallet.
            // Creator buys never count — a dev pumping their own coin is
            // not outside conviction.
            c.buyers.add(e.user);
            const tot = (c.boughtPerWallet.get(e.user) ?? 0n) + sol;
            c.boughtPerWallet.set(e.user, tot);
            if (tot > c.largestWalletBuy) c.largestWalletBuy = tot;
          }
        } else if (isDev) {
          c.devSold = true;
        } else {
          c.soldByOthers += sol;
          const rqBefore = BigInt(e.real_quote_reserves) + sol;
          if (rqBefore > 0n) {
            const bps = (sol * BPS) / rqBefore;
            if (bps > c.bigSellBps) c.bigSellBps = bps;
          }
        }
      } else {
        // A completion event: the curve is finished, so the coin is done for good.
        const c = trackedCoins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  /**
   * Net lamports bought minus sold, plus the distinct non-creator
   * buyers, over the last flowWindow slots. Expired ticks are dropped
   * from the front of the list as a side effect, keeping memory
   * bounded by the window rather than by the whole run.
   */
  function recentFlow(c: Coin, slot: number): { net: bigint; buyers: number } {
    const from = slot - P.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.wasBuy) {
        net += t.amountLamports;
        if (t.user !== c.creator) buyers.add(t.user);
      } else net -= t.amountLamports;
    }
    return { net, buyers: buyers.size };
  }

  /** Is a buy for this mint already in flight (sent, not yet filled)? */
  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  /** Is a sell for this mint already in flight? */
  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  /**
   * Trailing stop: armed once the best value seen is at least
   * trailArmBps over cost, fired when the current value has given
   * back trailBps of that peak. Cross-multiplied bigint comparisons,
   * no division, no floats.
   */
  function checkTrailingStop(h: Held, value: bigint, basis: bigint): boolean {
    if (basis <= 0n || h.peakValue <= 0n) return false;
    const armed = h.peakValue * BPS >= basis * (BPS + BigInt(P.trailArmBps));
    const fallen = value * BPS <= h.peakValue * (BPS - BigInt(P.trailBps));
    return armed && fallen;
  }

  /** True when the creator sold after we entered — a rug warning, exit at once. */
  function shouldExitOnCreatorSell(c: Coin | undefined, h: Held): boolean {
    return P.exitOnDevSell && c !== undefined && c.devSold && !h.creatorSoldBeforeEntry;
  }

  /** True when the coin has gone quiet for staleSlots or the recent flow has turned deeply negative. */
  function shouldExitOnStaleOrFlow(c: Coin | undefined, slot: number): boolean {
    if (c === undefined) return false;
    if (slot - c.lastTradeSlot >= P.staleSlots) return true;
    return recentFlow(c, slot).net < -BigInt(P.exitFlowLamports);
  }

  /** True once the position has been held for maxHold slots. */
  function shouldExitOnHoldTime(h: Held, slot: number): boolean {
    return slot - h.entrySlot >= P.maxHold;
  }

  /**
   * Price-based exits: the (disabled) full take-profit target, or the
   * stop — which tightens to about breakeven once the first ladder
   * rung has banked, so a paid position cannot round-trip into a loss.
   */
  function checkPriceExits(h: Held, value: bigint, basis: bigint): boolean {
    if (basis <= 0n) return false;
    if (value * BPS >= basis * (BPS + BigInt(P.tpBps))) return true;
    const stop = h.tookFirstProfit ? BigInt(P.slAfterTp1Bps) : BigInt(P.slBps);
    return value * BPS <= basis * (BPS - stop);
  }

  /** Advance the fill-pacing clock from the batch's block times. */
  function refreshClock(batch: Batch): void {
    for (const e of batch.events) {
      if (e.block_time === null) continue;
      if (firstTime === null) firstTime = e.block_time;
      if (e.block_time > nowTime) nowTime = e.block_time;
    }
  }

  /**
   * Reconcile fills with the open-trade bookkeeping: count fills for
   * pacing, tally fees into each position's cost basis, open a Held
   * record when a buy fills, and forget positions the harness no
   * longer reports (fully sold or settled by the replay itself).
   * Fills whose client_id starts with '_' are the harness's own
   * settlement, not our orders.
   */
  function syncFills(state: BotState, batch: Batch, tx: bigint): void {
    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) {
        openTrades.delete(f.mint);
        selling.delete(f.mint);
        continue;
      }
      if (f.status === 'filled') filled += 1;
      const h = openTrades.get(f.mint);
      if (f.status !== 'rejected' && h !== undefined) h.feesPaid += BigInt(f.tx_fee_lamports);
      if (f.side === 'buy' && f.status === 'filled' && h === undefined) {
        openTrades.set(f.mint, {
          entrySlot: f.slot,
          feesPaid: BigInt(f.tx_fee_lamports),
          peakValue: 0n,
          creatorSoldBeforeEntry: trackedCoins.get(f.mint)?.devSold ?? false,
          tookFirstProfit: false,
          profitStage: 0,
        });
      }
    }
    for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
    for (const mint of [...openTrades.keys()]) {
      if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) openTrades.delete(mint);
    }
  }

  /**
   * The whale screen: real reserves inside the liquidity window, a
   * healthy buyer crowd, one non-creator wallet in deep, and no heavy
   * selling by others. This is the gate that decides whether a coin
   * is even a candidate.
   */
  function meetsWhaleFilter(c: Coin, rq: bigint): boolean {
    if (rq < BigInt(P.minRealSol) || rq > BigInt(P.maxRealSol)) return false;
    if (c.buyers.size < P.minBuyers || c.buyers.size > P.maxBuyers) return false;
    if (c.largestWalletBuy < BigInt(P.minBiggestBuyLamports)) return false;
    if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(P.maxSellRatioBps)) return false;
    return c.bigSellBps <= BigInt(P.maxBigSellBps);
  }

  /**
   * The price-and-flow screen: the coin has run up from its create
   * price but not to the ceiling, recent net flow is non-negative,
   * and enough distinct buyers were active in the flow window.
   * Run-up is (vq/vt) / (vq0/vt0) expressed in bps via
   * cross-multiplication; degenerate reserves fail closed.
   */
  function meetsRunupAndFlow(c: Coin, vq: bigint, vt: bigint, slot: number): boolean {
    if (vq <= 0n || vt <= 0n || c.vq0 <= 0n || c.vt0 <= 0n) return false;
    const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
    if (runup > BigInt(P.maxRunupBps) || runup < BigInt(P.minRunupBps)) return false;
    const fl = recentFlow(c, slot);
    return fl.net >= BigInt(P.minFlowLamports) && fl.buyers >= P.minRecentBuyers;
  }

  /**
   * Stake multiplier for signal strength: a whale of 20+ SOL earns
   * stakeHugeWhaleBps, 12+ SOL earns stakeLargeWhaleBps, a merely
   * qualifying whale gets the base stake.
   */
  function whaleStakeBps(c: Coin): bigint {
    if (c.largestWalletBuy >= 20_000_000_000n) return BigInt(P.stakeHugeWhaleBps);
    if (c.largestWalletBuy >= 12_000_000_000n) return BigInt(P.stakeLargeWhaleBps);
    return BigInt(P.stakeBaseBps);
  }

  return {
    onBatch(state, batch) {
      // 1. Learn from this batch before deciding anything.
      readEvents(batch);
      refreshClock(batch);
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      syncFills(state, batch, tx);
      const k = splitCount();

      // 2. Exits first: protecting open positions always outranks
      //    opening new ones, and the per-batch order cap is spent here
      //    before any entry sees it.
      for (const [mint, pos] of state.positions) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = trackedCoins.get(mint);
        let h = openTrades.get(mint);
        if (h === undefined) {
          // Position we have no record of (e.g. fill raced the batch):
          // adopt it with conservative defaults rather than ignoring it.
          h = { entrySlot: state.slot, feesPaid: tx, peakValue: 0n, creatorSoldBeforeEntry: c?.devSold ?? false, tookFirstProfit: false, profitStage: 0 };
          openTrades.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        // Mark at what a sale would actually net, minus the tx fee,
        // against cost including fees already paid.
        const value = netSellProceeds(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.feesPaid;
        if (value > h.peakValue) h.peakValue = value;
        // Take-profit ladder: bank a slice at each rung, ride the rest
        // with a stop that moves to roughly breakeven after rung one.
        // Peak resets after a rung so the trailing stop re-arms from
        // the post-bank value instead of the pre-bank spike.
        const rungBps = h.profitStage === 0 ? P.tp1Bps : h.profitStage === 1 ? P.tp2Bps : -1;
        const rungPartBps = h.profitStage === 0 ? P.tp1PartBps : P.tp2PartBps;
        if (basis > 0n && rungBps >= 0 && value * BPS >= basis * (BPS + BigInt(rungBps))) {
          const part = (pos.token_amount * BigInt(rungPartBps)) / BPS;
          if (part > 0n && part < pos.token_amount) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
            selling.add(mint);
            h.tookFirstProfit = true;
            h.profitStage += 1;
            h.peakValue = 0n;
            continue;
          }
        }
        const exit =
          checkPriceExits(h, value, basis) ||
          checkTrailingStop(h, value, basis) ||
          shouldExitOnHoldTime(h, state.slot) ||
          shouldExitOnCreatorSell(c, h) ||
          shouldExitOnStaleOrFlow(c, state.slot);
        if (!exit) continue;
        orders.push(...splitSellOrders(mint, pos.token_amount, k, cap - orders.length));
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // 3. Entries (and adds, disabled in the shipped config): scan
      //    every tracked coin for a fresh whale entry.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      let open = state.committedPositionCount();
      // Portfolio circuit breaker + drawdown throttle. Equity here is
      // cash plus open cost basis: it falls only by realised losses
      // and fees, so it is a clean "are we beating cash?" gauge that
      // noise cannot trip.
      const capital = BigInt(state.hello.capital.lamports);
      let equity = state.cash;
      for (const pos of state.positions.values()) equity += pos.cost_lamports;
      const entriesSent = [...trackedCoins.values()].filter((c) => c.buysSent > 0).length;
      // The breaker needs both conditions: enough entries that the
      // coin-count guardrail is already satisfied, and realised equity
      // far enough under capital that continuing is likelier to deepen
      // the hole than to climb out of it. The throttle is the softer
      // version of the same idea and applies from the first loss:
      // full size at/above capital, 90% while slightly under water,
      // 80% once more than 2% under.
      const breakerTripped =
        entriesSent >= P.minEntriesForBreaker &&
        equity * BPS < capital * (BPS - BigInt(P.breakerBps));
      const throttleBps = equity >= capital ? 10_000n : equity * BPS >= capital * 9_800n ? 9_000n : 8_000n;
      for (const c of trackedCoins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        const isAdd = c.buysSent > 0;
        if (!isAdd && age > P.maxAge) {
          // Too old for a first entry; retire it so the scan stays cheap.
          c.done = true;
          continue;
        }
        if (age < P.minAge) continue;
        if (isAdd) {
          if (c.buysSent > P.maxAdds) continue;
          if (!state.positions.has(c.mint) || selling.has(c.mint) || hasPendingBuy(state, c.mint)) continue;
        } else if (open >= state.hello.caps.max_open_positions) continue;
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (c.devSold && (P.skipDevSold || isAdd)) {
          if (!isAdd) c.done = true;
          continue;
        }
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (isAdd) {
          // A second tranche once the run confirms: price stepped up
          // from the last buy, enough slots passed, flow still fine.
          // (Unreachable with maxAdds = 0; kept for re-tuning.)
          if (state.slot - c.lastBuySlot < P.addDelay) continue;
          if (vq * c.lastBuyVt * BPS < c.lastBuyVq * vt * BigInt(10_000 + P.addStepBps)) continue;
          if (recentFlow(c, state.slot).net < BigInt(P.addMinFlowLamports)) continue;
          const maxAdd = state.maxBuyLamports(c.mint);
          const want = BigInt(P.addLamports);
          const amount = want < maxAdd ? want : maxAdd;
          if (amount < minBuy || free < amount + tx * 6n) continue;
          const add = splitBuyOrders(c.mint, amount, k, cap - orders.length);
          orders.push(...add);
          free -= amount + tx * BigInt(add.length);
          c.buysSent += 1;
          c.spentSent += amount;
          c.lastBuyVq = vq;
          c.lastBuyVt = vt;
          c.lastBuySlot = state.slot;
          continue;
        }
        // Fresh entry: breaker first, then the whale gate, then the
        // price/flow screen. Order matters only for speed — all must pass.
        if (breakerTripped) continue;
        if (!meetsWhaleFilter(c, curve.real_quote_reserves)) continue;
        if (!meetsRunupAndFlow(c, vq, vt, state.slot)) continue;
        // Stake scales with signal strength, then with the drawdown
        // throttle, then clamps to the harness per-reply cap.
        const sizedStake = (stake * whaleStakeBps(c) * throttleBps) / (BPS * BPS);
        const room = sizedStake - c.spentSent;
        if (room < minBuy) continue;
        const maxBuy = state.maxBuyLamports(c.mint);
        const amount = room < maxBuy ? room : maxBuy;
        if (amount < minBuy) continue;
        // Keep a fee buffer: never spend the last lamports on a buy
        // and then be unable to pay to exit.
        if (free < amount + tx * 6n) continue;
        const buys = splitBuyOrders(c.mint, amount, k, cap - orders.length);
        orders.push(...buys);
        free -= amount + tx * BigInt(buys.length);
        c.buysSent += 1;
        c.spentSent += amount;
        c.lastBuyVq = vq;
        c.lastBuyVt = vt;
        c.lastBuySlot = state.slot;
        open += 1;
      }
      return orders;
    },
  };
}
