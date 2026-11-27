// Small-stake runner bot for the pump.fun Sharpe sprint.
//
// The score is the hourly Sharpe ratio on a fresh 6h window, so the bot
// optimises steadiness, not headline PnL. Offline work on the dev window
// showed the only rule with a positive expectancy: buy a coin once its
// curve has actually accumulated real SOL, then ride it with a trailing
// stop. Fixed take-profits and dip-buying both lose after the ~4%
// round-trip cost; a trailing exit lets the few coins that run pay for
// the many that fade, and banking half at a large gain steadies the
// hourly returns.
//
// Entry waits until a curve holds at least 2 SOL of real reserve, which
// also makes the 1% size cap admit a 0.02 SOL stake, then buys once.
// Exits bank half at +30%, stop out at -10%, trail 15% below the peak
// return, and free the slot after 2 hours. Everything is derived from
// the batch and the slot, so two runs on the same data produce
// byte-identical orders.

import { LAMPORTS_PER_SOL, runBot, type BuyInput, type SellInput } from './vendor/makefun-bot.ts';

const STAKE_LAMPORTS = 20_000_000n;
const MIN_RESERVE_LAMPORTS = 2_000_000_000n;
const SLIPPAGE_BPS = 1000;
const LADDER_BPS = 3000;
const STOP_BPS = 1000;
const TRAIL_BPS = 1500;
const HOLD_MAX_SLOTS = 7200;
const PRUNE_SLOTS = 20000;

interface Coin {
  entered: boolean;
  banked: boolean;
  entrySlot: number;
  peakReturnBps: number;
  lastSlot: number;
}

const coins = new Map<string, Coin>();

await runBot({
  onBatch(state, batch) {
    const { caps } = state.hello;
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    let slots = caps.max_open_positions - state.committedPositionCount();
    const orders: Array<BuyInput | SellInput> = [];

    for (const e of batch.events) {
      if (e.event === 'CompleteEvent') continue;
      const c = coins.get(e.mint);
      if (c) c.lastSlot = batch.slot;
      else coins.set(e.mint, { entered: false, banked: false, entrySlot: 0, peakReturnBps: 0, lastSlot: batch.slot });
    }

    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      const c = coins.get(mint);
      if (!curve || curve.complete || !c) continue;
      if (curve.virtual_token_reserves <= 0n) continue;
      // Token value in lamports, from the curve reserves directly.
      const value = (pos.token_amount * curve.virtual_quote_reserves) / curve.virtual_token_reserves;
      const retBps = pos.cost_lamports > 0n
        ? Number(((value - pos.cost_lamports) * 10000n) / pos.cost_lamports)
        : 0;
      if (retBps > c.peakReturnBps) c.peakReturnBps = retBps;
      const held = batch.slot - c.entrySlot;
      let sellTokens = 0n;
      if (retBps >= LADDER_BPS && !c.banked) {
        sellTokens = pos.token_amount / 2n;
        c.banked = true;
      } else if (retBps <= -STOP_BPS) {
        sellTokens = pos.token_amount;
      } else if (retBps <= c.peakReturnBps - TRAIL_BPS) {
        sellTokens = pos.token_amount;
      } else if (held >= HOLD_MAX_SLOTS) {
        sellTokens = pos.token_amount;
      }
      if (sellTokens > 0n && orders.length < caps.max_orders_per_batch) {
        orders.push({ side: 'sell', mint, token_amount: sellTokens, max_slippage_bps: SLIPPAGE_BPS });
      }
    }

    if (slots > 0) {
      for (const e of batch.events) {
        if (orders.length >= caps.max_orders_per_batch || slots <= 0) break;
        const curve = state.curves.get(e.mint);
        const c = coins.get(e.mint);
        if (!curve || curve.complete || !c) continue;
        if (c.entered || state.positions.has(e.mint)) continue;
        if (curve.real_quote_reserves < MIN_RESERVE_LAMPORTS) continue;
        const cap = state.maxBuyLamports(e.mint);
        if (cap < STAKE_LAMPORTS) continue;
        if (free < STAKE_LAMPORTS + tx) continue;
        orders.push({ side: 'buy', mint: e.mint, quote_lamports: STAKE_LAMPORTS, max_slippage_bps: SLIPPAGE_BPS });
        c.entered = true;
        c.banked = false;
        c.peakReturnBps = 0;
        c.entrySlot = batch.slot;
        free -= STAKE_LAMPORTS + tx;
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
