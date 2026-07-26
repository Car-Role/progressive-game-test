/**
 * Selling, buying, banking and gambling.
 *
 * Handles: Sell, Buy, Bank, Gamble.
 * Emits:   Sold, Bought, CoinsChanged, InterestPaid, GambleResolved,
 *          MarketRestocked, ItemGained.
 * Mutates: world.market, players.<id>.{coins,banked,inventory,stats}.
 *
 * The authority split is the thing to keep straight in here. Land, structures and
 * the market's stock are SHARED — one player's sale genuinely stocks the shop their
 * co-op partner buys from. Coins are PER PLAYER. So every path in this file reads a
 * shared structure and writes a private wallet, and a test asserts that player 1
 * selling their entire inventory leaves player 2 exactly as poor as before.
 *
 * All the arithmetic lives in `economy/pricing.ts`, pure and separately tested,
 * because the market is the one place where a rounding error compounds into an
 * infinite coin printer.
 */

import type { BankCmd, BuyCmd, Command, CommandKind, GambleCmd, SellCmd } from '../core/Commands';
import type { System, SystemCtx } from '../core/System';
import type { PlayerId, Result, Tick } from '../core/types';
import { Err, Ok, asTick } from '../core/types';
import type { GameState } from '../state/GameState';
import type { StructureEntity } from '../state/WorldState';
import { BALANCE } from '../data/balance';
import type { ItemId, StructureId } from '../data/ids';
import { addItem, removeItem } from './inventory/ops';
import { effectiveStats } from './effects/aggregate';
import {
  MARKET_CATALOGUE,
  MARKET_STOCK_CAP,
  buyPrice,
  interestOn,
  interestRate,
  restockDelay,
  sellPrice,
  spin,
} from './economy/pricing';

export function createEconomySystem(ctx: SystemCtx): System {
  const handles: readonly CommandKind[] = ['Sell', 'Buy', 'Bank', 'Gamble'];

  /**
   * Confirm a structure exists and is the kind the command claims.
   *
   * Validated on the host from the entity id rather than trusted from the command,
   * because "sell at a market" with no market is the cheapest possible cheat and a
   * client is free to send it.
   */
  function structureOfKind(s: GameState, id: string, def: StructureId): StructureEntity | null {
    const st = s.world.structures[id];
    if (st === undefined || st.def !== def) return null;
    return st;
  }

  const sortedKeys = (rec: Record<string, unknown>): string[] => Object.keys(rec).sort();

  function marketsIn(s: GameState): StructureEntity[] {
    const out: StructureEntity[] = [];
    for (const key of sortedKeys(s.world.structures)) {
      const st = s.world.structures[key];
      if (st !== undefined && st.def === 'market') out.push(st);
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // Sell
  // -------------------------------------------------------------------------

  function handleSell(cmd: SellCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    if (structureOfKind(s, cmd.market, 'market') === null) return Err('notFound');

    const slot = p.inventory[cmd.slot];
    if (slot === null || slot === undefined) return Err('notFound');
    const n = Math.floor(cmd.n);
    if (!(n > 0)) return Err('malformed');
    if (slot.n < n) return Err('insufficientItems');

    const item: ItemId = slot.item;
    const unit = sellPrice(item, effectiveStats(s, p.id, { item }));
    // A value-0 item is untradeable by construction — key items, seals, relics.
    // Refusing here rather than paying 0 keeps the UI able to explain itself.
    if (unit <= 0) return Err('notPermitted');

    const taken = removeItem(p.inventory, item, n);
    if (taken.removed < n) return Err('insufficientItems');
    const total = unit * n;

    ctx.store.txn('sell', (state) => {
      const player = state.players[by];
      if (player === undefined) return;
      player.inventory = taken.inv;
      player.coins += total;
      player.stats.coinsEarned += total;
      player.stats.itemsSold += n;
      // Stock is shared: what one player sells, everybody can buy back.
      state.world.market.stock[item] = (state.world.market.stock[item] ?? 0) + n;
    });

    ctx.bus.emit({ e: 'Sold', by: p.id, item, n, coins: total });
    ctx.bus.emit({ e: 'CoinsChanged', player: p.id, delta: total });
    return Ok(undefined);
  }

  // -------------------------------------------------------------------------
  // Buy
  // -------------------------------------------------------------------------

  function handleBuy(cmd: BuyCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    if (structureOfKind(s, cmd.market, 'market') === null) return Err('notFound');

    const n = Math.floor(cmd.n);
    if (!(n > 0)) return Err('malformed');

    const stock = s.world.market.stock[cmd.item] ?? 0;
    if (stock < n) return Err('alreadyDepleted');

    const unit = buyPrice(cmd.item, effectiveStats(s, p.id, { item: cmd.item }));
    if (unit <= 0) return Err('notPermitted');
    const total = unit * n;
    if (p.coins < total) return Err('insufficientCoins');

    // Space is checked before coins are taken, so a full bag costs nothing. The
    // alternative — charge, then discover there is no room — is the classic way an
    // item purchase silently deletes what it bought.
    const placed = addItem(p.inventory, cmd.item, n);
    if (placed.overflow > 0) return Err('inventoryFull');

    ctx.store.txn('buy', (state) => {
      const player = state.players[by];
      if (player === undefined) return;
      player.inventory = placed.inv;
      player.coins -= total;
      player.stats.coinsSpent += total;
      state.world.market.stock[cmd.item] = stock - n;
    });

    ctx.bus.emit({ e: 'Bought', by: p.id, item: cmd.item, n, coins: total });
    ctx.bus.emit({ e: 'ItemGained', by: p.id, item: cmd.item, n });
    ctx.bus.emit({ e: 'CoinsChanged', player: p.id, delta: -total });
    return Ok(undefined);
  }

  // -------------------------------------------------------------------------
  // Bank
  // -------------------------------------------------------------------------

  function handleBank(cmd: BankCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    if (structureOfKind(s, cmd.bank, 'bank') === null) return Err('notFound');

    const amount = Math.floor(cmd.amount);
    if (!(amount > 0)) return Err('malformed');
    if (cmd.direction === 'in' && p.coins < amount) return Err('insufficientCoins');
    if (cmd.direction === 'out' && p.banked < amount) return Err('insufficientCoins');

    const delta = cmd.direction === 'in' ? -amount : amount;
    ctx.store.txn('bank', (state) => {
      const player = state.players[by];
      if (player === undefined) return;
      player.coins += delta;
      player.banked -= delta;
    });

    // Banking is a transfer, not income, so no coinsEarned/coinsSpent — those
    // counters back feats about trading, and a deposit is not a trade.
    ctx.bus.emit({ e: 'CoinsChanged', player: p.id, delta });
    return Ok(undefined);
  }

  /**
   * Best adjacency any bank in the world offers.
   *
   * Banks are shared, coins are not, so every player earns against the world's best
   * cluster. Taking the maximum rather than summing keeps a hundred banks from
   * paying a hundredfold — the bonus rewards *arranging* banks well, which is the
   * decision it exists to create.
   */
  function bestBankAdjacency(s: GameState): number {
    const banks: StructureEntity[] = [];
    for (const key of sortedKeys(s.world.structures)) {
      const st = s.world.structures[key];
      if (st !== undefined && st.def === 'bank') banks.push(st);
    }
    if (banks.length === 0) return -1;

    let best = 0;
    for (const a of banks) {
      let adjacent = 0;
      for (const b of banks) {
        if (a.id === b.id) continue;
        if (Math.abs(a.tx - b.tx) + Math.abs(a.ty - b.ty) === 1) adjacent++;
      }
      if (adjacent > best) best = adjacent;
    }
    return best;
  }

  function payInterest(s: GameState): void {
    const adjacency = bestBankAdjacency(s);
    // No bank, no interest. Deposits are still safe from the death penalty, which
    // is reason enough to use one.
    if (adjacency < 0) return;

    const paid: { player: PlayerId; amount: number }[] = [];
    ctx.store.txn('interest', (state) => {
      for (const id of Object.keys(state.players).sort()) {
        const p = state.players[id];
        if (p === undefined || p.banked <= 0) continue;
        const rate = interestRate(adjacency, effectiveStats(state, p.id).bankInterest);
        const amount = interestOn(p.banked, rate);
        if (amount <= 0) continue;
        p.banked += amount;
        p.stats.coinsEarned += amount;
        paid.push({ player: p.id, amount });
      }
    });
    for (const { player, amount } of paid) ctx.bus.emit({ e: 'InterestPaid', player, amount });
  }

  // -------------------------------------------------------------------------
  // Gamble
  // -------------------------------------------------------------------------

  function handleGamble(cmd: GambleCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    if (structureOfKind(s, cmd.machine, 'slot_machine') === null) return Err('notFound');

    const bet = Math.floor(cmd.bet);
    if (!(bet > 0)) return Err('malformed');
    if (p.coins < bet) return Err('insufficientCoins');

    const luck = effectiveStats(s, p.id).gamblingLuck;
    // The shared-world stream, so a replay of the same commands produces the same
    // spins. A locally-rolled spin would be the single easiest desync to cause.
    const won = spin(bet, luck, () => ctx.rng().float());

    ctx.store.txn('gamble', (state) => {
      const player = state.players[by];
      if (player === undefined) return;
      player.coins += won - bet;
      player.stats.coinsSpent += bet;
      if (won > 0) player.stats.coinsEarned += won;
    });

    ctx.bus.emit({ e: 'GambleResolved', player: p.id, bet, won });
    ctx.bus.emit({ e: 'CoinsChanged', player: p.id, delta: won - bet });
    return Ok(undefined);
  }

  // -------------------------------------------------------------------------
  // Restock
  // -------------------------------------------------------------------------

  /**
   * Top the catalogue back up.
   *
   * The market is a single shared `MarketState` rather than per-structure stock:
   * two markets on opposite parcels are two counters over the same shop, which is
   * what a co-op player expects when their partner says "I stocked the market".
   * `marketRestockSpeed` is taken as the best across connected players, since a
   * shared shop cannot restock at four different rates at once.
   */
  function restock(s: GameState, tick: Tick): void {
    const markets = marketsIn(s);
    if (markets.length === 0) return;

    let speed = 1;
    for (const id of Object.keys(s.players).sort()) {
      const p = s.players[id];
      if (p === undefined || !p.connected) continue;
      speed = Math.max(speed, effectiveStats(s, p.id).marketRestockSpeed);
    }

    ctx.store.txn('restock', (state) => {
      const market = state.world.market;
      for (const item of MARKET_CATALOGUE) {
        const have = market.stock[item] ?? 0;
        if (have >= MARKET_STOCK_CAP) continue;
        market.stock[item] = Math.min(MARKET_STOCK_CAP, have + BALANCE.economy.marketStockPerRestock);
      }
      market.restockAt = asTick(tick + restockDelay(speed));
    });

    for (const m of markets) ctx.bus.emit({ e: 'MarketRestocked', market: m.id });
  }

  return {
    name: 'EconomySystem',
    handles,

    handle(cmd: Command, by: string): Result {
      // Coins and market stock are authoritative state. A client resolving its own
      // spin or its own sale would disagree with the host on the very next sync.
      if (!ctx.isHost()) return Err('notHost');
      switch (cmd.t) {
        case 'Sell':
          return handleSell(cmd, by);
        case 'Buy':
          return handleBuy(cmd, by);
        case 'Bank':
          return handleBank(cmd, by);
        case 'Gamble':
          return handleGamble(cmd, by);
        default:
          return Err('malformed');
      }
    },

    update(tick: Tick): void {
      if (!ctx.isHost()) return;
      const s = ctx.store.state;
      if (tick >= s.world.market.restockAt) restock(s, tick);
      // Interest is paid on a fixed cadence read off the world clock rather than a
      // private countdown, so it survives a save, a reload and a host migration
      // without a "when was I last paid" field to migrate.
      if (tick > 0 && tick % BALANCE.economy.bankPeriodTicks === 0) payInterest(s);
    },
  };
}
