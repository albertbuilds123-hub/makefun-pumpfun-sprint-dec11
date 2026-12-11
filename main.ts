// Fresh-curve momentum bot for the Pump.fun 6h paper sprint.
// Buys only curves with broad, accelerating buy pressure; exits on
// stop-loss, trailing stop, fade or time limit; probes keep the pace.
// Strict entry filters; one small buy per curve, at most one open.
import { LAMPORTS_PER_SOL, runBot, type Batch, type BotState, type BuyInput, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const SOL = LAMPORTS_PER_SOL;
const WINDOW_TRADES = 12; // entry-signal tape window, in trades
const TAPE_MAX = 40; // trades kept per curve
const MIN_AGE_SLOTS = 100; // slots since CreateEvent before an entry is allowed
const MIN_BUYS = 5; // buy trades in the window
const MIN_BUYERS = 5; // distinct buying wallets in the window
const MIN_NET_SOL = SOL * 2n; // 2.0 SOL net inflow over the window
const MIN_PRICE_UP_BPS = 800; // price up >= 8% across the window
const NEAR_HIGH_BPS = 9500; // price now >= 95% of the window high
const MIN_REAL_SOL = SOL * 20n; // 20 SOL real reserves at entry
const MAX_REAL_SOL = SOL * 80n; // 80 SOL real reserves at entry
const MIN_BUY_SOL = (SOL * 12n) / 1000n; // 0.012 SOL smallest buy worth sending
const FIRST_BUY_SOL = (SOL * 15n) / 1000n; // 0.015 SOL first buy
const ADD_BUY_SOL = (SOL * 3n) / 100n; // 0.03 SOL pyramid add (unused: stake == first buy)
const MAX_STAKE_SOL = (SOL * 15n) / 1000n; // 0.015 SOL most per curve (no pyramid)
const ADD_STEP_BPS = 500; // add only 5% above the last buy's price
const STOP_LOSS_BPS = 1000; // sell at 10% below cost
const TRAIL_ARM_BPS = 800; // trailing stop arms at 8% above cost
const TRAIL_DROP_BPS = 600; // ... then sell on a 6% fall from the peak
const FADE_NET_SOL = -(SOL / 2n); // exit when window net inflow < -0.5 SOL
const MAX_HOLD_SLOTS = 1800; // time exit, in slots (~12 min)
const COOLDOWN_SLOTS = 1200; // wait after an exit before re-entering a curve
const MAX_ENTRIES = 2; // most entries per curve over the run
const MAX_MAIN = 1; // most momentum positions open at once
const BUY_SLIP_BPS = 800;
const SELL_SLIP_BPS = 10_000;
const TARGET_COINS = 22; // guardrail pace target (need 20; aim a little higher)
const PACE_SLOTS = 54_000; // ~6h of slots
const PROBE_SOL = (SOL * 12n) / 1000n; // 0.012 SOL probe buy
const CASH_RESERVE = SOL / 5n; // keep 0.2 SOL back for fees

interface TapeTrade {
  sol: bigint; // signed SOL: +buy, -sell
  user: string;
  q: bigint; // virtual quote reserves after the trade
  t: bigint; // virtual token reserves after the trade
}

interface CurveNote {
  createdSlot: number | null;
  tape: TapeTrade[];
  entries: number;
  cooldownUntil: number;
  lastBuyPriceQ: bigint;
  lastBuyPriceT: bigint;
  buySlot: number;
  invested: bigint;
  peakValue: bigint;
  isProbe: boolean;
}

const notes = new Map<Pubkey, CurveNote>();
/** Mints whose probe buy has filled and is waiting to be sold whole. */
const probeWaiting = new Set<Pubkey>();
/** Distinct mints with a filled buy of >= 0.01 SOL (guardrail progress). */
const coinsTraded = new Set<Pubkey>();
let startSlot = -1;
let probesSent = 0;
const MAX_PROBES = 30; // cap probe round trips over the run

function noteFor(mint: Pubkey): CurveNote {
  let n = notes.get(mint);
  if (n === undefined) {
    n = {
      createdSlot: null, tape: [], entries: 0, cooldownUntil: 0,
      lastBuyPriceQ: 0n, lastBuyPriceT: 0n, buySlot: 0, invested: 0n,
      peakValue: 0n, isProbe: false,
    };
    notes.set(mint, n);
  }
  return n;
}

/** Price ratio q/t as a pair; compare a/b with c/d via cross-multiplication. */
function priceUp(qNow: bigint, tNow: bigint, qThen: bigint, tThen: bigint, bps: number): boolean {
  if (tNow === 0n || tThen === 0n || qThen === 0n) return false;
  // qNow/tNow >= qThen/tThen * (1 + bps/10000)
  return qNow * tThen * 10_000n >= qThen * tNow * BigInt(10_000 + bps);
}

/** Mark-to-market value (lamports) of `tokens` at reserves q/t. */
function valueAt(tokens: bigint, q: bigint, t: bigint): bigint {
  if (t === 0n) return 0n;
  return (tokens * q) / t;
}

/** Window stats for a curve's tape: net SOL, buys, distinct buyers, price move, near-high. */
function windowStats(n: CurveNote): {
  net: bigint; buys: number; buyers: number; up: boolean; nearHigh: boolean;
} | null {
  const w = n.tape.slice(-WINDOW_TRADES);
  if (w.length < WINDOW_TRADES) return null;
  let net = 0n;
  let buys = 0;
  const buyers = new Set<string>();
  let highQ = 0n;
  let highT = 1n;
  for (const tr of w) {
    net += tr.sol;
    if (tr.sol > 0n) {
      buys += 1;
      buyers.add(tr.user);
    }
    // Track the window high price (max q/t).
    if (tr.q * highT > highQ * tr.t) {
      highQ = tr.q;
      highT = tr.t;
    }
  }
  const first = w[0]!;
  const last = w[w.length - 1]!;
  const up = priceUp(last.q, last.t, first.q, first.t, MIN_PRICE_UP_BPS);
  // now >= 90% of the window high: last.q/last.t >= highQ/highT * 0.9
  const nearHigh = last.q * highT * 10_000n >= highQ * last.t * BigInt(NEAR_HIGH_BPS);
  return { net, buys, buyers: buyers.size, up, nearHigh };
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (startSlot < 0) startSlot = batch.slot;
    const orders: OrderInput[] = [];
    const tx = state.txFeeLamports();

    // Fold fills: count guardrail progress; clear probe flags on rejected probe buys.
    for (const f of batch.fills) {
      if (f.side === 'buy' && f.status === 'rejected') {
        const n = notes.get(f.mint);
        if (n !== undefined && n.isProbe) {
          n.isProbe = false;
          probeWaiting.delete(f.mint);
        }
        continue;
      }
      if (f.status !== 'filled') continue;
      if (f.side === 'buy' && BigInt(f.quote_lamports) >= (SOL / 100n)) coinsTraded.add(f.mint);
    }

    // Fold events into tapes.
    for (const e of batch.events) {
      const n = noteFor(e.mint);
      if (e.event === 'CreateEvent') {
        n.createdSlot = e.slot;
      } else if (e.event === 'TradeEvent') {
        n.tape.push({
          sol: e.is_buy ? BigInt(e.sol_amount) : -BigInt(e.sol_amount),
          user: e.user,
          q: BigInt(e.virtual_quote_reserves),
          t: BigInt(e.virtual_token_reserves),
        });
        if (n.tape.length > TAPE_MAX) n.tape.splice(0, n.tape.length - TAPE_MAX);
      }
    }

    // --- Exits: stops, trailing stops, fade, time limit, and probe sell-offs. ---
    const sells: OrderInput[] = [];
    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      const n = notes.get(mint);
      if (curve === undefined || n === undefined || curve.complete) continue;
      const value = valueAt(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (value > n.peakValue) n.peakValue = value;
      const cost = pos.cost_lamports;
      let exit = false;
      if (n.isProbe) {
        exit = true; // probes sell whole as soon as the buy lands
      } else if (value * 10_000n < cost * BigInt(10_000 - STOP_LOSS_BPS)) {
        exit = true;
      } else if (
        n.peakValue * 10_000n > cost * BigInt(10_000 + TRAIL_ARM_BPS) &&
        value * 10_000n < n.peakValue * BigInt(10_000 - TRAIL_DROP_BPS)
      ) {
        exit = true;
      } else if (batch.slot - n.buySlot > MAX_HOLD_SLOTS) {
        exit = true;
      } else {
        const st = windowStats(n);
        if (st !== null && st.net < FADE_NET_SOL) exit = true;
      }
      if (exit) {
        sells.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIP_BPS });
        n.cooldownUntil = batch.slot + COOLDOWN_SLOTS;
        n.isProbe = false;
        probeWaiting.delete(mint);
      }
    }
    if (sells.length > 0) return sells; // sells first; buys wait for the next batch

    // --- Entries: momentum buys and pyramid adds. ---
    const caps = state.hello.caps;
    let free = state.freeCashLamports() - CASH_RESERVE;
    let mainOpen = 0;
    for (const [mint] of state.positions) if (!notes.get(mint)?.isProbe) mainOpen += 1;
    for (const [mint, curve] of state.curves) {
      if (orders.length >= caps.max_orders_per_batch) break;
      if (curve.complete || curve.trades < WINDOW_TRADES) continue;
      const n = notes.get(mint)!;
      const st = windowStats(n);
      if (st === null) continue;
      const held = state.positions.get(mint);
      const cap = state.maxBuyLamports(mint);

      if (held !== undefined && !n.isProbe) {
        // Pyramid into strength: price 5% above the last buy, inflow still positive.
        if (
          n.invested < MAX_STAKE_SOL &&
          priceUp(curve.virtual_quote_reserves, curve.virtual_token_reserves, n.lastBuyPriceQ, n.lastBuyPriceT, ADD_STEP_BPS) &&
          st.net > 0n
        ) {
          const amount = cap < ADD_BUY_SOL ? cap : ADD_BUY_SOL;
          if (amount >= MIN_BUY_SOL && free >= amount + tx) {
            orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIP_BPS });
            free -= amount + tx;
            n.invested += amount;
            n.lastBuyPriceQ = curve.virtual_quote_reserves;
            n.lastBuyPriceT = curve.virtual_token_reserves;
          }
        }
        continue;
      }
      if (held !== undefined || state.committedPositionCount() >= caps.max_open_positions) continue;
      if (mainOpen >= MAX_MAIN) continue;
      if (n.entries >= MAX_ENTRIES || batch.slot < n.cooldownUntil) continue;
      if (n.createdSlot === null || batch.slot - n.createdSlot < MIN_AGE_SLOTS) continue;
      if (curve.real_quote_reserves < MIN_REAL_SOL || curve.real_quote_reserves > MAX_REAL_SOL) continue;
      if (cap < MIN_BUY_SOL) continue;
      if (st.buys < MIN_BUYS || st.buyers < MIN_BUYERS || st.net < MIN_NET_SOL || !st.up || !st.nearHigh) continue;
      const amount = cap < FIRST_BUY_SOL ? cap : FIRST_BUY_SOL;
      if (amount < MIN_BUY_SOL || free < amount + tx) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIP_BPS });
      free -= amount + tx;
      mainOpen += 1;
      n.entries += 1;
      n.invested = amount;
      n.buySlot = batch.slot;
      n.peakValue = 0n;
      n.lastBuyPriceQ = curve.virtual_quote_reserves;
      n.lastBuyPriceT = curve.virtual_token_reserves;
    }
    if (orders.length > 0) return orders;

    // --- Guardrail probes: keep distinct-coin pace when momentum entries lag. ---
    const elapsed = Math.max(1, batch.slot - startSlot);
    const paceTarget = (TARGET_COINS * elapsed) / PACE_SLOTS;
    if (probesSent < MAX_PROBES && coinsTraded.size < paceTarget && state.committedPositionCount() < caps.max_open_positions) {
      let best: Pubkey | null = null;
      let bestRq = 0n;
      for (const [mint, curve] of state.curves) {
        if (curve.complete || state.positions.has(mint)) continue;
        if (curve.real_quote_reserves < MIN_REAL_SOL) continue;
        if (state.maxBuyLamports(mint) < PROBE_SOL) continue;
        // Recently traded: its latest tape trade within the last 50 slots.
        const n = notes.get(mint);
        const lastTradeSlot = curve.reserves_slot;
        if (batch.slot - lastTradeSlot > 50) continue;
        if (n !== undefined && n.tape.length < 3) continue;
        if (curve.real_quote_reserves > bestRq) {
          bestRq = curve.real_quote_reserves;
          best = mint;
        }
      }
      if (best !== null && free >= PROBE_SOL + tx) {
        const n = noteFor(best);
        n.isProbe = true;
        n.buySlot = batch.slot;
        probeWaiting.add(best);
        probesSent += 1;
        return [{ side: 'buy', mint: best, quote_lamports: PROBE_SOL, max_slippage_bps: BUY_SLIP_BPS }];
      }
    }
    return orders;
  },
});
