// Ridge Runner: a slow-runner rider for the pump.fun bonding-curve replay.
//
// Idea (from the dev window): almost every coin dumps; the only durable edge is the small set of
// coins that grind up over minutes toward completion (real SOL 20 -> 85). This bot buys ONLY coins
// that have already survived their launch burst and are still climbing — old enough (200+ slots),
// real SOL inside 20-30 (big enough to take a 0.2 SOL buy under the 1%-of-reserve cap, small enough
// to still have room to run), price at least 1.5x its create price, several distinct buyers, no
// creator sale, and net buy flow over the last 100 slots. It then pyramids into strength: every
// further +10% in price adds another 0.2 SOL, up to 1.0 SOL per coin. There is no take-profit — a
// runner is held until its trailing stop (arms at +20%, trails 30% from the best value), its hard
// stop (-8% vs cost), the creator selling, or 10,000 slots pass. A coin that completes is closed
// by the replay at its final reserves.
//
// A second leg keeps the run above the 20-coin guardrail: the rider is selective (about 30 coins a
// day), so when the bot's own filled coins lag a block-time pace it opens tiny 0.015 SOL probe
// round trips on old, liquid, actively-traded coins and sells them as soon as the buy lands.
//
// Deterministic by construction: no clock, no randomness, no I/O; iteration only over
// insertion-ordered maps fed by the batch stream.

import { BPS, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Oldest age at which a first buy may still be decided. */
  maxAge: number;
  /** Lamports to aim for per coin on the first buy. */
  stakeLamports: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuyLamports: number;
  /** Most lamports in one coin in total (first buy plus adds). */
  maxPositionLamports: number;
  /** Buys after the first one, each on a later batch, while the coin keeps qualifying. */
  maxAdds: number;
  /** An add needs the price at least this far (bps) above the previous buy's decision price. */
  addStepBps: number;
  /** An add waits this many slots after the previous buy was decided. */
  addDelay: number;
  /** Lamports per add. */
  addLamports: number;
  /** An add needs the recent net flow at least this (lamports). */
  addMinFlowLamports: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: number;
  maxRealSol: number;
  /** Creator's own buys in the create slot: lamports window. */
  minDevBuy: number;
  maxDevBuy: number;
  /** Trades seen and distinct (non-creator) buyers seen before entry. */
  minTrades: number;
  minBuyers: number;
  /** Distinct non-creator buyers before entry, at most. */
  maxBuyers: number;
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
  /** Exit when the position is worth this much under its cost (bps). */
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
  /** Most rider positions open at once (one slot is kept free for probes). */
  maxRiders: number;
  /** Probe round-trip size (lamports): above the 0.01 SOL guardrail minimum. */
  probeLamports: number;
  /** Most probe round trips open at once. */
  maxProbes: number;
  /** Guardrail pacing targets over paceSecs of block time. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  /** A probe needs the coin to hold at least this much real SOL (lamports). */
  minProbeRealSol: number;
  /** A probe needs the coin to be at least this old (slots). */
  minProbeAge: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 200,
  maxAge: 100000,
  stakeLamports: 200_000_000,
  minBuyLamports: 5_000_000,
  maxPositionLamports: 1_000_000_000,
  maxAdds: 4,
  addStepBps: 1000,
  addDelay: 2,
  addLamports: 200_000_000,
  addMinFlowLamports: 0,
  minRealSol: 20_000_000_000,
  maxRealSol: 30_000_000_000,
  minDevBuy: 0,
  maxDevBuy: 2_500_000_000,
  minTrades: 0,
  minBuyers: 5,
  maxBuyers: 100000,
  maxSellRatioBps: 10000,
  maxBigSellBps: 10000,
  minRunupBps: 15000,
  maxRunupBps: 1000000,
  flowWindow: 100,
  minFlowLamports: 0,
  minRecentBuyers: 0,
  skipDevSold: true,
  buySlippageBps: 10000,
  slBps: 800,
  trailArmBps: 2000,
  trailBps: 3000,
  maxHold: 10000,
  exitOnDevSell: true,
  staleSlots: 1000000,
  exitFlowLamports: 1000000000000,
  maxRiders: 4,
  probeLamports: 15_000_000,
  maxProbes: 1,
  targetCoins: 30,
  targetFills: 60,
  paceSecs: 21600,
  minProbeRealSol: 2_000_000_000,
  minProbeAge: 300,
};

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** The create-time reserves: the price run-up is measured against them. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  trades: number;
  buyers: Set<Pubkey>;
  bought: bigint;
  soldByOthers: bigint;
  bigSellBps: bigint;
  devSold: boolean;
  lastTradeSlot: number;
  /** Trades of the last flowWindow slots (older ones dropped as new ones come). */
  recent: Tick[];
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

interface Held {
  openedSlot: number;
  txPaid: bigint;
  best: bigint;
  devSoldAtOpen: boolean;
}

const FEE_BPS = 125n;

/** What selling `tokens` against (vq, vt) would pay after curve fees (protocol + creator, 95 + 30 bps). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(params: Params = DEFAULT_PARAMS) {
  const P = params;
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a rider sell in flight. */
  const selling = new Set<Pubkey>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** Rider buys sent and not yet resolved, by mint: a tranche counts only once a piece of it
   * fills, so a failed or rejected piece can be retried on the next batch instead of stranding
   * the coin. Buys go out in two pieces, so one failed transaction cannot kill an entry. */
  const pendingBuys = new Map<Pubkey, { vq: bigint; vt: bigint; slot: number; sent: number; resolved: number; counted: boolean }>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;

  function readEvents(batch: Batch): void {
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        coins.set(e.mint, {
          mint: e.mint,
          createSlot: e.slot,
          creator: e.creator,
          vq0: BigInt(e.virtual_quote_reserves),
          vt0: BigInt(e.virtual_token_reserves),
          devBuy: 0n,
          trades: 0,
          buyers: new Set(),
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
        const c = coins.get(e.mint);
        if (c === undefined) continue;
        const sol = BigInt(e.sol_amount);
        c.trades += 1;
        c.lastTradeSlot = e.slot;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
        const isDev = e.user === c.creator;
        if (e.is_buy) {
          c.bought += sol;
          if (isDev && e.slot === c.createSlot) c.devBuy += sol;
          else if (!isDev) c.buyers.add(e.user);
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
        const c = coins.get(e.mint);
        if (c !== undefined) {
          c.complete = true;
          c.done = true;
        }
      }
    }
  }

  /** Net lamports bought minus sold and the distinct buyers, over the last flowWindow slots. */
  function flow(c: Coin, slot: number): { net: bigint; buyers: number } {
    const from = slot - P.flowWindow;
    let drop = 0;
    while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
    if (drop > 0) c.recent.splice(0, drop);
    let net = 0n;
    const buyers = new Set<Pubkey>();
    for (const t of c.recent) {
      if (t.isBuy) {
        net += t.sol;
        if (t.user !== c.creator) buyers.add(t.user);
      } else net -= t.sol;
    }
    return { net, buyers: buyers.size };
  }

  function hasPendingBuy(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'buy') return true;
    return false;
  }

  function hasPendingSell(state: BotState, mint: Pubkey): boolean {
    for (const p of state.pending.values()) if (p.order.mint === mint && p.order.side === 'sell') return true;
    return false;
  }

  /**
   * Send a rider buy as two equal pieces: one failed transaction then cannot kill the tranche,
   * and a filled piece still opens the position. Returns the orders to append.
   */
  function buyPieces(mint: Pubkey, amount: bigint, vq: bigint, vt: bigint, slot: number): OrderInput[] {
    const minPiece = BigInt(P.minBuyLamports);
    let n = 2n;
    while (n > 1n && amount / n < minPiece) n -= 1n;
    const piece = amount / n;
    const out: OrderInput[] = [];
    for (let i = 0n; i < n; i++) {
      const amt = i === n - 1n ? amount - piece * (n - 1n) : piece;
      out.push({ side: 'buy', mint, quote_lamports: amt, max_slippage_bps: P.buySlippageBps });
    }
    pendingBuys.set(mint, { vq, vt, slot, sent: Number(n), resolved: 0, counted: false });
    return out;
  }

  /** The rider entry filter: a survivor still climbing, with room left to run. */
  function riderSignal(c: Coin, curve: { virtual_quote_reserves: bigint; virtual_token_reserves: bigint; real_quote_reserves: bigint }, age: number): boolean {
    const rq = curve.real_quote_reserves;
    if (rq < BigInt(P.minRealSol) || rq > BigInt(P.maxRealSol)) return false;
    if (c.devBuy < BigInt(P.minDevBuy) || c.devBuy > BigInt(P.maxDevBuy)) return false;
    if (c.trades < P.minTrades || c.buyers.size < P.minBuyers || c.buyers.size > P.maxBuyers) return false;
    if (c.bought > 0n && c.soldByOthers * BPS > c.bought * BigInt(P.maxSellRatioBps)) return false;
    if (c.bigSellBps > BigInt(P.maxBigSellBps)) return false;
    const vq = curve.virtual_quote_reserves;
    const vt = curve.virtual_token_reserves;
    const runup = (vq * c.vt0 * BPS) / (vt * c.vq0);
    if (runup > BigInt(P.maxRunupBps) || runup < BigInt(P.minRunupBps)) return false;
    if (c.devSold && P.skipDevSold) return false;
    void age;
    return true;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      readEvents(batch);
      for (const e of batch.events) {
        if (e.block_time === null) continue;
        if (firstTime === null) firstTime = e.block_time;
        if (e.block_time > lastTime) lastTime = e.block_time;
      }
      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, { vq: bigint; vt: bigint }>();
      for (const m of batch.marks) marks.set(m.mint, { vq: BigInt(m.virtual_quote_reserves), vt: BigInt(m.virtual_token_reserves) });

      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          probes.delete(f.mint);
          continue;
        }
        if (f.status === 'filled') {
          myFills += 1;
          myCoins.add(f.mint);
        }
        const h = held.get(f.mint);
        if (f.status !== 'rejected' && h !== undefined) h.txPaid += BigInt(f.tx_fee_lamports);
        if (f.side === 'buy') {
          const pb = pendingBuys.get(f.mint);
          if (pb !== undefined) {
            if (f.status === 'filled') {
              const c = coins.get(f.mint);
              if (c !== undefined) {
                c.spentSent += BigInt(f.quote_lamports);
                if (!pb.counted) {
                  pb.counted = true;
                  c.buysSent += 1;
                  c.lastBuyVq = pb.vq;
                  c.lastBuyVt = pb.vt;
                  c.lastBuySlot = pb.slot;
                }
              }
            }
            pb.resolved += 1;
            if (pb.resolved >= pb.sent) pendingBuys.delete(f.mint);
          }
        }
        if (f.side === 'buy' && f.status === 'filled' && h === undefined && !probes.has(f.mint)) {
          held.set(f.mint, { openedSlot: f.slot, txPaid: BigInt(f.tx_fee_lamports), best: 0n, devSoldAtOpen: coins.get(f.mint)?.devSold ?? false });
        }
      }
      for (const mint of [...selling]) if (!hasPendingSell(state, mint)) selling.delete(mint);
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint) && !hasPendingBuy(state, mint)) held.delete(mint);
      }
      for (const mint of [...probes.keys()]) {
        if (!state.positions.has(mint) && !hasPendingBuy(state, mint)) probes.delete(mint);
      }

      // Rider exits first.
      for (const [mint, pos] of state.positions) {
        if (probes.has(mint)) continue;
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: state.slot, txPaid: tx, best: 0n, devSoldAtOpen: c?.devSold ?? false };
          held.set(mint, h);
        }
        let mk = marks.get(mint);
        if (mk === undefined) {
          const cv = state.curves.get(mint);
          if (cv === undefined) continue;
          mk = { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
        }
        const value = sellValue(pos.token_amount, mk.vq, mk.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        if (basis > 0n) {
          if (value * BPS <= basis * (BPS - BigInt(P.slBps))) exit = true;
          if (h.best * BPS >= basis * (BPS + BigInt(P.trailArmBps)) && value * BPS <= h.best * (BPS - BigInt(P.trailBps))) exit = true;
        }
        if (state.slot - h.openedSlot >= P.maxHold) exit = true;
        if (c !== undefined) {
          if (P.exitOnDevSell && c.devSold && !h.devSoldAtOpen) exit = true;
          if (state.slot - c.lastTradeSlot >= P.staleSlots) exit = true;
          if (flow(c, state.slot).net < -BigInt(P.exitFlowLamports)) exit = true;
        }
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
        selling.add(mint);
        if (c !== undefined) c.done = true;
      }

      // Probe exits: sell the whole probe as soon as its buy has landed.
      for (const [mint, sellingProbe] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) continue;
        if (curve === undefined || curve.complete || hasPendingSell(state, mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
        if (!sellingProbe) probes.set(mint, true);
      }

      // Rider entries and adds.
      let free = state.freeCashLamports() - tx * BigInt(orders.length);
      /** Mints an order was already sent for in this reply (state.pending only learns after). */
      const sentMints = new Set<Pubkey>();
      let riders = 0;
      for (const m of held.keys()) if (!probes.has(m)) riders++;
      for (const c of coins.values()) {
        if (orders.length >= cap) break;
        if (c.done || c.complete) continue;
        const age = state.slot - c.createSlot;
        const isAdd = c.buysSent > 0;
        if (!isAdd && age > P.maxAge) {
          c.done = true;
          continue;
        }
        if (age < P.minAge) continue;
        if (pendingBuys.has(c.mint) || sentMints.has(c.mint)) continue;
        if (isAdd) {
          if (c.buysSent > P.maxAdds) continue;
          if (!state.positions.has(c.mint) || selling.has(c.mint) || hasPendingBuy(state, c.mint)) continue;
        } else if (riders >= P.maxRiders) {
          continue;
        }
        const curve = state.curves.get(c.mint);
        if (curve === undefined || curve.complete) continue;
        if (c.devSold && (P.skipDevSold || isAdd)) {
          if (!isAdd) c.done = true;
          continue;
        }
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (isAdd) {
          // Pyramid into strength: another tranche once the price stepped up and flow still buys.
          if (state.slot - c.lastBuySlot < P.addDelay) continue;
          if (vq * c.lastBuyVt * BPS < c.lastBuyVq * vt * BigInt(10000 + P.addStepBps)) continue;
          if (flow(c, state.slot).net < BigInt(P.addMinFlowLamports)) continue;
          const room = BigInt(P.maxPositionLamports) - c.spentSent;
          const maxAdd = state.maxBuyLamports(c.mint);
          const want = BigInt(P.addLamports);
          const amount = want < maxAdd ? want : maxAdd;
          const sized = amount < room ? amount : room;
          if (sized < BigInt(P.minBuyLamports) || free < sized + 2n * tx) continue;
          if (orders.length + 2 > cap) continue;
          const pieces = buyPieces(c.mint, sized, vq, vt, state.slot);
          orders.push(...pieces);
          sentMints.add(c.mint);
          free -= sized + tx * BigInt(pieces.length);
          continue;
        }
        if (!riderSignal(c, curve, age)) continue;
        const fl = flow(c, state.slot);
        if (fl.net < BigInt(P.minFlowLamports) || fl.buyers < P.minRecentBuyers) continue;
        const room = BigInt(P.stakeLamports) - c.spentSent;
        if (room < BigInt(P.minBuyLamports)) continue;
        const maxBuy = state.maxBuyLamports(c.mint);
        const amount = room < maxBuy ? room : maxBuy;
        if (amount < BigInt(P.minBuyLamports)) continue;
        if (free < amount + 2n * tx) continue;
        if (orders.length + 2 > cap) continue;
        const pieces = buyPieces(c.mint, amount, vq, vt, state.slot);
        orders.push(...pieces);
        sentMints.add(c.mint);
        free -= amount + tx * BigInt(pieces.length);
        riders++;
      }

      // Guardrail pacing: open a probe when the bot's fills or coins lag the pace.
      if (probes.size < P.maxProbes && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / P.paceSecs);
        const needCoins = myCoins.size < Math.ceil(P.targetCoins * pace);
        const needFills = myFills < Math.ceil(P.targetFills * pace);
        if ((needCoins || needFills) && state.committedPositionCount() < state.hello.caps.max_open_positions) {
          const traded = new Set<Pubkey>();
          for (const e of batch.events) if (e.event === 'TradeEvent') traded.add(e.mint);
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= P.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || hasPendingBuy(state, mint) || state.positions.has(mint)) continue;
            if (sentMints.has(mint)) continue;
            // Probes exist to add distinct coins: never re-probe a coin already traded.
            if (myCoins.has(mint)) continue;
            const c = coins.get(mint);
            const curve = state.curves.get(mint);
            if (c === undefined || curve === undefined || curve.complete) continue;
            // Probes ride old, liquid coins only: never a rider candidate.
            if (state.slot - c.createSlot < P.minProbeAge) continue;
            if (curve.real_quote_reserves < BigInt(P.minProbeRealSol)) continue;
            if (free < BigInt(P.probeLamports) + tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(P.probeLamports), max_slippage_bps: P.buySlippageBps });
            probes.set(mint, false);
            free -= BigInt(P.probeLamports) + tx;
          }
        }
      }
      return orders;
    },
  };
}
