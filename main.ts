// Small-stake, many-coin paper bot for the pump.fun Sharpe sprint.
//
// The score is the hourly Sharpe ratio on a fresh 6h window, so the bot
// optimises steadiness, not headline PnL: many tiny round trips across
// many coins, each sized to the coin's own activity, profits banked in
// small steps, losses cut early, and no position left to drift.
//
// Entry waits for a coin to show real buying (several distinct buyers,
// buy volume ahead of sell volume), rise steadily on broad flow, and
// still sit near its high: the buy rides a confirmed climb, not a spike
// or a dip.

import { LAMPORTS_PER_SOL, runBot, type BuyInput, type SellInput } from './vendor/makefun-bot.ts';

const STAKE_LAMPORTS = 20_000_000n;
const MIN_STAKE_LAMPORTS = 10_000_000n;
const SLIPPAGE_BPS = 1000;
const MIN_TRADES = 15;
const MIN_BUYERS = 8;
const MIN_BUY_SHARE_NUM = 60;
const BANK_BPS = 600;
const TAKE_BPS = 1200;
const STOP_BPS = 600;
const TRAIL_DROP_BPS = 400;
const STALE_SLOTS = 9000;
const STALE_EXIT_BPS = -200;
const PRUNE_SLOTS = 20000;
const MIN_RISE_BPS = 800;
const MAX_RISE_BPS = 4000;
const MAX_OFF_PEAK_BPS = 500;

interface Coin {
  firstPrice: number;
  lastPrice: number;
  peakPrice: number;
  peakReturnBps: number;
  trades: number;
  buyVol: bigint;
  sellVol: bigint;
  buyers: Set<string>;
  firstSlot: number;
  lastSlot: number;
  entered: boolean;
  banked: boolean;
  entrySlot: number;
}

const coins = new Map<string, Coin>();

function priceOf(vt: bigint, vq: bigint): number {
  if (vt <= 0n || vq <= 0n) return 0;
  return Number(vq) / Number(vt);
}

function bpsChange(from: number, to: number): number {
  if (from <= 0) return 0;
  return Math.round(((to - from) / from) * 10000);
}

await runBot({
  onBatch(state, batch) {
    const { caps } = state.hello;
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    let slots = caps.max_open_positions - state.committedPositionCount();
    const orders: Array<BuyInput | SellInput> = [];

    for (const e of batch.events) {
      if (e.event === 'CompleteEvent') {
        const c = coins.get(e.mint);
        if (c) {
          c.entered = false;
        }
        continue;
      }
      const curve = state.curves.get(e.mint);
      if (!curve || curve.complete) continue;
      const p = priceOf(curve.virtual_token_reserves, curve.virtual_quote_reserves);
      if (p <= 0) continue;
      let c = coins.get(e.mint);
      if (!c) {
        c = {
          firstPrice: p,
          lastPrice: p,
          peakPrice: p,
          peakReturnBps: 0,
          trades: 0,
          buyVol: 0n,
          sellVol: 0n,
          buyers: new Set(),
          firstSlot: batch.slot,
          lastSlot: batch.slot,
          entered: false,
          banked: false,
          entrySlot: 0,
        };
        coins.set(e.mint, c);
      }
      c.lastPrice = p;
      if (p > c.peakPrice) c.peakPrice = p;
      c.lastSlot = batch.slot;
      if (e.event === 'TradeEvent') {
        c.trades += 1;
        const vol = BigInt(e.sol_amount);
        if (e.is_buy) {
          c.buyVol += vol;
          c.buyers.add(e.user);
        } else {
          c.sellVol += vol;
        }
      }
    }

    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      const c = coins.get(mint);
      if (!curve || curve.complete || !c) continue;
      const p = priceOf(curve.virtual_token_reserves, curve.virtual_quote_reserves);
      if (p <= 0) continue;
      // Token value in lamports, from the curve reserves directly.
      const value = (pos.token_amount * curve.virtual_quote_reserves) / curve.virtual_token_reserves;
      const retBps = pos.cost_lamports > 0n
        ? Number(((value - pos.cost_lamports) * 10000n) / pos.cost_lamports)
        : 0;
      if (retBps > c.peakReturnBps) c.peakReturnBps = retBps;
      const held = batch.slot - c.entrySlot;
      let sellTokens = 0n;
      if (retBps >= TAKE_BPS) {
        sellTokens = pos.token_amount;
      } else if (retBps >= BANK_BPS && !c.banked) {
        sellTokens = pos.token_amount / 2n;
        c.banked = true;
      } else if (retBps <= -STOP_BPS) {
        sellTokens = pos.token_amount;
      } else if (c.peakReturnBps >= BANK_BPS && retBps <= c.peakReturnBps - TRAIL_DROP_BPS) {
        sellTokens = pos.token_amount;
      } else if (held >= STALE_SLOTS && retBps < STALE_EXIT_BPS) {
        sellTokens = pos.token_amount;
      }
      if (sellTokens > 0n && orders.length < caps.max_orders_per_batch) {
        orders.push({ side: 'sell', mint, token_amount: sellTokens, max_slippage_bps: SLIPPAGE_BPS });
      }
    }

    if (slots > 0) {
      for (const [mint, c] of coins) {
        if (orders.length >= caps.max_orders_per_batch || slots <= 0) break;
        if (c.entered || state.positions.has(mint)) continue;
        if (c.trades < MIN_TRADES || c.buyers.size < MIN_BUYERS) continue;
        const totalVol = c.buyVol + c.sellVol;
        if (totalVol <= 0n) continue;
        if ((c.buyVol * 100n) / totalVol < BigInt(MIN_BUY_SHARE_NUM)) continue;
        // Buy a confirmed climb, not a spike and not a dip: the coin rose
        // steadily on broad buying and is still near its high.
        const rise = bpsChange(c.firstPrice, c.lastPrice);
        if (rise < MIN_RISE_BPS || rise > MAX_RISE_BPS) continue;
        const offPeak = bpsChange(c.lastPrice, c.peakPrice);
        if (offPeak > MAX_OFF_PEAK_BPS) continue;
        const cap = state.maxBuyLamports(mint);
        if (cap < MIN_STAKE_LAMPORTS) continue;
        const amount = cap < STAKE_LAMPORTS ? cap : STAKE_LAMPORTS;
        if (free < amount + tx) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: SLIPPAGE_BPS });
        c.entered = true;
        c.banked = false;
        c.peakReturnBps = 0;
        c.entrySlot = batch.slot;
        free -= amount + tx;
        slots -= 1;
      }
    }

    if (coins.size > 4000) {
      for (const [mint, c] of coins) {
        if (batch.slot - c.lastSlot > PRUNE_SLOTS && !state.positions.has(mint)) coins.delete(mint);
      }
    }
    return orders;
  },
});
