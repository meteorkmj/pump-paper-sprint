// Pump.fun Paper Sprint entry: strong-curve dip buying (see README.md).
// Run by the grader as `node /bot/main.ts`; the SDK shim is vendored byte for byte in vendor/.
//
// Idea, from offline replay of the kit's dev window: momentum/sniper entries lose heavily after
// the ~1.25% curve fee each way plus 2-slot latency (you buy the top of someone else's bundle),
// while buying a 30-42% dip on a curve that already holds >=32 SOL of real reserve, once buyers
// step back in, bounced often enough to clear fees. Positions are small (<=0.3 SOL of the 10 SOL
// paper capital, at most 4 main positions), exits are mechanical, and tiny 0.02 SOL probe round
// trips on liquid curves keep the run above the 20-coin guardrail in a 6h window where the main
// sleeve alone may only fire a handful of times.
//
// Deterministic: no clock, no randomness, no I/O; iteration only over insertion-ordered maps.

import { runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;

// --- main sleeve parameters (chosen on the dev window, middle of a flat region, not its peak)
const MIN_REAL_SOL = 32; // curve must already hold this much real SOL
const MAX_REAL_SOL = 95; // past this, completion is near and the dip logic no longer applies
const HIGH_WINDOW = 1500; // slots (~10 min) for the recent high
const DD_MIN = 0.3; // enter 30-42% below that high
const DD_MAX = 0.42;
const STAKE_SOL = 0.3; // per buy (the 1%-of-reserve cap usually binds first)
const MAX_MAIN = 4;
const MAX_EXPOSURE_SOL = 2.0;
const TAKE_PROFIT = 0.2;
const STOP_LOSS = 0.12;
const TRAIL_ARM = 0.12;
const TRAIL = 0.1;
const MAX_HOLD = 600; // slots (~4 min): a bounce that has not come by then is not coming
const COOLDOWN = 2000; // slots before the same mint may be re-entered
const BUY_SLIPPAGE_BPS = 800;

// --- guardrail probes: >=20 coins with a >=0.01 SOL round trip, paced over ~48000 slots (6h)
const TARGET_COINS = 24;
const PACE_SLOTS = 48_000;
const PROBE_SOL = 0.02;
const PROBE_MIN_REAL_SOL = 5;

interface Tick {
  slot: number;
  price: number;
  isBuy: boolean;
  sol: number;
}

interface Book {
  creator: Pubkey | null;
  tape: Tick[];
  devSoldSlot: number; // last slot the creator sold, -1 if never
  entrySlot: number; // slot our current position was decided, -1 if flat
  peakValue: number; // best liquidation value (SOL) seen for the current position
  isProbe: boolean;
  adds: number;
  cooldownUntil: number;
  counted: boolean; // already banked a >=0.01 SOL round trip on this mint
}

const books = new Map<Pubkey, Book>();
let firstSlot = -1;

function book(mint: Pubkey): Book {
  let b = books.get(mint);
  if (b === undefined) {
    b = {
      creator: null,
      tape: [],
      devSoldSlot: -1,
      entrySlot: -1,
      peakValue: 0,
      isProbe: false,
      adds: 0,
      cooldownUntil: 0,
      counted: false,
    };
    books.set(mint, b);
  }
  return b;
}

/** SOL we would receive selling `tokens` now, after the ~1.25% curve fee (tx fee excluded). */
function liquidationSol(state: BotState, mint: Pubkey, tokens: bigint): number {
  const curve = state.curves.get(mint);
  if (curve === undefined || tokens === 0n) return 0;
  const vq = Number(curve.virtual_quote_reserves) / SOL;
  const vt = Number(curve.virtual_token_reserves);
  return (vq * Number(tokens)) / (vt + Number(tokens)) / 1.0125;
}

/** Main-sleeve entry signal for a mint at this batch; returns stake SOL or 0. */
function dipSignal(state: BotState, mint: Pubkey, slot: number): number {
  const curve = state.curves.get(mint);
  if (curve === undefined || curve.complete) return 0;
  const real = Number(curve.real_quote_reserves) / SOL;
  if (real < MIN_REAL_SOL || real > MAX_REAL_SOL) return 0;
  const b = book(mint);
  const tape = b.tape;
  let high = 0;
  let inWindow = 0;
  for (let i = tape.length - 1; i >= 0 && tape[i].slot > slot - HIGH_WINDOW; i--) {
    if (tape[i].price > high) high = tape[i].price;
    inWindow++;
  }
  if (inWindow < 20 || high === 0) return 0;
  const price = tape[tape.length - 1].price;
  const dd = 1 - price / high;
  if (dd < DD_MIN || dd > DD_MAX) return 0;
  // Buyers stepping back in: of the last 6 trades at least 4 are buys, the latest is a buy,
  // and net flow over those trades is not negative.
  const last = tape.slice(-6);
  if (last.length < 6 || !last[5].isBuy) return 0;
  let buys = 0;
  let net = 0;
  for (const t of last) {
    if (t.isBuy) buys++;
    net += t.isBuy ? t.sol : -t.sol;
  }
  if (buys < 4 || net < 0) return 0;
  return STAKE_SOL;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    if (firstSlot < 0) firstSlot = slot;
    const touched = new Set<Pubkey>();

    for (const e of batch.events) {
      const b = book(e.mint);
      if (e.event === 'CreateEvent') {
        b.creator = e.creator;
      } else if (e.event === 'TradeEvent') {
        const vq = Number(BigInt(e.virtual_quote_reserves));
        const vt = Number(BigInt(e.virtual_token_reserves));
        b.tape.push({
          slot: e.slot,
          price: vt > 0 ? vq / vt : 0,
          isBuy: e.is_buy,
          sol: Number(BigInt(e.quote_amount)) / SOL,
        });
        if (b.tape.length > 4000) b.tape = b.tape.slice(-2000);
        if (!e.is_buy && b.creator !== null && e.user === b.creator) b.devSoldSlot = e.slot;
        touched.add(e.mint);
      }
    }
    // Bank round trips: a filled sell on a mint we bought >=0.01 SOL of counts toward the bar.
    for (const f of batch.fills) {
      if (f.side === 'sell' && f.status === 'filled') {
        const b = books.get(f.mint);
        if (b !== undefined && !state.positions.has(f.mint)) {
          b.counted = true;
          b.entrySlot = -1;
          b.isProbe = false;
          b.adds = 0;
        }
      }
    }

    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const pendingMints = new Set<Pubkey>();
    for (const p of state.pending.values()) pendingMints.add(p.order.mint);
    let free = state.freeCashLamports();
    const tx = state.txFeeLamports();

    // --- exits first, so a freed slot can be reused next batch
    for (const [mint, holding] of state.positions) {
      if (orders.length >= maxOrders || pendingMints.has(mint)) continue;
      const b = book(mint);
      const value = liquidationSol(state, mint, holding.token_amount);
      if (value > b.peakValue) b.peakValue = value;
      const cost = Number(holding.cost_lamports) / SOL;
      const r = cost > 0 ? value / cost - 1 : 0;
      const held = b.entrySlot >= 0 ? slot - b.entrySlot : 0;
      const exit =
        b.isProbe ||
        r >= TAKE_PROFIT ||
        r <= -STOP_LOSS ||
        held >= MAX_HOLD ||
        (b.peakValue >= cost * (1 + TRAIL_ARM) && value <= b.peakValue * (1 - TRAIL)) ||
        (b.entrySlot >= 0 && b.devSoldSlot > b.entrySlot);
      if (exit && free >= tx) {
        orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10_000 });
        free -= tx;
        pendingMints.add(mint);
      }
    }

    // --- entries
    let mainOpen = 0;
    let exposure = 0;
    for (const [mint, holding] of state.positions) {
      if (!book(mint).isProbe) mainOpen++;
      exposure += Number(holding.cost_lamports) / SOL;
    }
    for (const p of state.pending.values()) {
      if (p.order.side === 'buy' && !book(p.order.mint).isProbe) mainOpen++;
    }
    const committed = state.committedPositionCount();
    let slotsFree = state.hello.caps.max_open_positions - committed;

    const tryBuy = (mint: Pubkey, stakeSol: number, probe: boolean): boolean => {
      if (orders.length >= maxOrders || slotsFree <= 0 || pendingMints.has(mint)) return false;
      const cap = state.maxBuyLamports(mint);
      let amount = BigInt(Math.round(stakeSol * SOL));
      if (amount > cap) amount = cap;
      if (amount < BigInt(Math.round(0.011 * SOL))) return false; // must clear the 0.01 round-trip bar
      if (free < amount + tx) return false;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
      free -= amount + tx;
      slotsFree--;
      pendingMints.add(mint);
      const b = book(mint);
      if (b.entrySlot < 0) {
        b.entrySlot = slot;
        b.peakValue = 0;
        b.isProbe = probe;
        b.adds = 0;
      }
      return true;
    };

    // Main sleeve on mints that traded this batch.
    for (const mint of touched) {
      if (mainOpen >= MAX_MAIN || exposure >= MAX_EXPOSURE_SOL) break;
      if (state.positions.has(mint) || pendingMints.has(mint)) continue;
      const b = book(mint);
      if (slot < b.cooldownUntil) continue;
      const stake = dipSignal(state, mint, slot);
      if (stake > 0 && tryBuy(mint, stake, false)) {
        mainOpen++;
        exposure += stake;
        b.cooldownUntil = slot + COOLDOWN;
      }
    }

    // One add-on tranche for a main position whose dip signal still holds and that is not
    // underwater: the 1%-of-reserve cap makes the first buy small on a 32 SOL curve.
    for (const [mint, holding] of state.positions) {
      const b = book(mint);
      if (b.isProbe || b.adds >= 1 || pendingMints.has(mint)) continue;
      if (exposure >= MAX_EXPOSURE_SOL) break;
      const cost = Number(holding.cost_lamports) / SOL;
      if (liquidationSol(state, mint, holding.token_amount) < cost * 0.98) continue;
      if (dipSignal(state, mint, slot) > 0) {
        // Add without consuming a position slot: temporarily pretend one is free.
        slotsFree++;
        if (tryBuy(mint, STAKE_SOL, false)) {
          b.adds++;
          exposure += STAKE_SOL;
        } else {
          slotsFree--;
        }
      }
    }

    // Guardrail probes, paced: counted coins plus coins in flight vs the share of the window gone.
    const elapsed = slot - firstSlot;
    let banked = 0;
    for (const b of books.values()) if (b.counted) banked++;
    const inFlight = state.positions.size + [...state.pending.values()].filter((p) => p.order.side === 'buy').length;
    const due = Math.ceil((TARGET_COINS * Math.min(elapsed, PACE_SLOTS)) / PACE_SLOTS);
    if (banked + inFlight < due) {
      for (const mint of touched) {
        if (banked + inFlight >= due) break;
        if (state.positions.has(mint) || pendingMints.has(mint)) continue;
        const b = book(mint);
        if (b.counted) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (Number(curve.real_quote_reserves) / SOL < PROBE_MIN_REAL_SOL) continue;
        // Only probe into a tape that is not actively dumping.
        const last = b.tape.slice(-6);
        let net = 0;
        for (const t of last) net += t.isBuy ? t.sol : -t.sol;
        if (last.length < 3 || net < 0) continue;
        if (tryBuy(mint, PROBE_SOL, true)) banked++;
      }
    }

    return orders;
  },
});
