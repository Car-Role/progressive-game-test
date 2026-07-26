/**
 * Placement, demolition, nuclear upgrades and land expansion.
 *
 * Handles: Build, Demolish, ApplyNuclear, BuyLand, BuildBridge, Landfill.
 * Emits:   StructureBuilt, StructureDemolished, NuclearApplied, LandBought,
 *          CoinsChanged, ItemGained.
 * Mutates: world.structures, world.lands[].{owned,bridged,filled},
 *          world.drops, world.entityCounters, players.<id>.{inventory,coins,stats}.
 *
 * Three rules in here are load-bearing rather than incidental.
 *
 * 1. EVERY structure is demolishable. `StructureDef.refund` is non-optional and
 *    there is no "protected" flag to consult, so the refusal that players of the
 *    game this one succeeds complained loudest about cannot be reintroduced by
 *    accident. `Demolish` has exactly one rejection path: the structure does not
 *    exist. A test iterates all 35 ids and asserts none is refused.
 * 2. Entity ids are minted `p<seat>:<counter>` from the per-seat counter in
 *    `world.entityCounters`. The seat prefix is the whole point: during a network
 *    partition two peers both mint entities, and without the namespace they
 *    collide and one silently overwrites the other on reconvergence.
 * 3. Land is SHARED. One player pays, everyone builds on it. Coins are per
 *    player; parcels are not.
 */

import type { Command, CommandKind } from '../core/Commands';
import type {
  ApplyNuclearCmd,
  BuildBridgeCmd,
  BuildCmd,
  BuyLandCmd,
  DemolishCmd,
  LandfillCmd,
} from '../core/Commands';
import type { System, SystemCtx } from '../core/System';
import type { EntityId, LandIndex, PlayerNum, Result, Tick } from '../core/types';
import { Err, Ok, asEntityId, asLandIndex, asTick, makeEntityId } from '../core/types';
import type { GameState } from '../state/GameState';
import type { StructureEntity } from '../state/WorldState';
import { isOwned, isPurchasable, isWater, landCost, countStructures } from '../state/selectors/world';
import { BALANCE } from '../data/balance';
import { BIOMES } from '../data/biomes';
import { STRUCTURES } from '../data/structures';
import { RECIPES, buildRecipeId } from '../data/recipes';
import type { PlacementRule } from '../data/schema/items';
import type { ItemId, StructureId } from '../data/ids';
import { LAND_GRID_SIZE, LAND_TILE_SPAN, TILE_SIZE } from '../data/ids';
import { addItem, cloneInventory, removeItem, type ItemStack, type MutableInventory } from './inventory/ops';
import { effectiveStats } from './effects/aggregate';
import { generateWorld, type WorldgenTables } from '../world/worldgen';

// ---------------------------------------------------------------------------
// Tile / parcel geometry
// ---------------------------------------------------------------------------

/** Tiles across the whole 7x7 grid of 12x12 parcels. */
const WORLD_TILE_SPAN = LAND_GRID_SIZE * LAND_TILE_SPAN;

const landOfTile = (tx: number, ty: number): number =>
  Math.floor(ty / LAND_TILE_SPAN) * LAND_GRID_SIZE + Math.floor(tx / LAND_TILE_SPAN);

/** Local index within a parcel, matching worldgen's `ly * span + lx`. */
const localOfTile = (tx: number, ty: number): number =>
  (ty % LAND_TILE_SPAN) * LAND_TILE_SPAN + (tx % LAND_TILE_SPAN);

const inWorld = (tx: number, ty: number): boolean =>
  Number.isInteger(tx) && Number.isInteger(ty) && tx >= 0 && ty >= 0 && tx < WORLD_TILE_SPAN && ty < WORLD_TILE_SPAN;

/**
 * How far a `forbidNear` exclusion reaches, in tiles.
 *
 * `PlacementRule.forbidNear` names structures but declares no distance, so the
 * radius has to live somewhere. Here, as a named constant, rather than smuggled
 * into the data table — the rule is "not near", and how near is a placement
 * concern, not a per-structure one.
 */
export const FORBID_NEAR_TILES = 4;

/**
 * Widest aura in the table, in tiles.
 *
 * Computed rather than written down so adding a longer-ranged aura cannot leave
 * neighbours un-dirtied — which would show up as a Power Plant whose boost only
 * appears after an unrelated rebuild.
 */
const MAX_AURA_RADIUS = (() => {
  let r = 0;
  for (const id of Object.keys(STRUCTURES).sort()) {
    const def = STRUCTURES[id as StructureId];
    if (def.aura !== undefined) r = Math.max(r, def.aura.radius);
  }
  return r;
})();

// ---------------------------------------------------------------------------
// Water
// ---------------------------------------------------------------------------

/**
 * Water is derived, never stored.
 *
 * Seam water is a pure function of the world seed (`worldgen.generateWater`), so
 * it is not in `WorldState` and must not be — a save that carried it could
 * disagree with a peer that re-derived it. `generateWorld` is the only exported
 * door to it, and its content tables are injected, so passing empty tables gets
 * the water map without generating 800 resource nodes. Cached per seed because
 * placement validation runs on every preview frame the UI asks about.
 */
const NO_CONTENT: WorldgenTables = {
  nodesForBiome: () => [],
  puzzlesForBiome: () => [],
  dungeonsForBiome: () => [],
  npcsForBiome: () => [],
};

const waterCache = new Map<number, Record<number, number[]>>();

function waterMap(seed: number): Record<number, number[]> {
  const hit = waterCache.get(seed);
  if (hit !== undefined) return hit;
  const { water } = generateWorld(seed, NO_CONTENT);
  waterCache.set(seed, water);
  return water;
}

/** Test seam: the cache is keyed by seed and would otherwise persist between
 *  suites, which is harmless but makes a memory assertion impossible. */
export function _clearWaterCache(): void {
  waterCache.clear();
}

// ---------------------------------------------------------------------------
// Costs
// ---------------------------------------------------------------------------

/**
 * Build cost, from the build recipe.
 *
 * `STRUCTURE_COSTS` is module-private in `recipes.ts`, so the public door is
 * `RECIPES[build_<id>].inputs` — the same numbers, reached through the exported
 * surface. Authoring a parallel cost table here would be a second answer to
 * "what does a furnace cost", and two answers is a desync.
 */
function buildInputs(def: StructureId): readonly ItemStack[] {
  const recipe = RECIPES[buildRecipeId(def)];
  if (recipe === undefined) return [];
  return recipe.inputs.map((i) => ({ item: i.item, n: i.n }));
}

/** `structureCostReduction` is a percent stat (neutral 0). Clamped so a runaway
 *  modifier cannot mint negative costs, which would *grant* materials. */
function discounted(inputs: readonly ItemStack[], reduction: number): ItemStack[] {
  const r = Math.min(1, Math.max(0, Number.isFinite(reduction) ? reduction : 0));
  return inputs.map((i) => ({ item: i.item, n: Math.max(0, Math.ceil(i.n * (1 - r))) }));
}

/**
 * Take every input or none.
 *
 * The candidate inventory is built up and only committed by the caller, which is
 * what makes "insufficient resources consumes nothing" a structural property
 * rather than a thing to remember at each call site.
 */
function takeAll(inv: MutableInventory, cost: readonly ItemStack[]): MutableInventory | null {
  let cur: MutableInventory = cloneInventory(inv);
  for (const c of cost) {
    if (c.n <= 0) continue;
    const r = removeItem(cur, c.item, c.n);
    if (r.removed < c.n) return null;
    cur = r.inv;
  }
  return cur;
}

// ---------------------------------------------------------------------------
// Placement
// ---------------------------------------------------------------------------

interface Footprint {
  readonly tiles: readonly { readonly tx: number; readonly ty: number }[];
  readonly land: number;
}

/**
 * Resolve a footprint, refusing anything that straddles a parcel boundary.
 *
 * Straddling is refused rather than supported because `StructureEntity.land` is a
 * single index and drives interest management, minimap counts and the
 * per-parcel network sync. A structure that belonged to two parcels would be
 * synced to one of them and invisible from the other — a bug that only appears in
 * co-op, at the seams, which is the worst place to find one.
 */
function resolveFootprint(rule: PlacementRule, tx: number, ty: number): Footprint | null {
  const [w, h] = rule.footprint;
  if (!(w >= 1) || !(h >= 1)) return null;
  const tiles: { tx: number; ty: number }[] = [];
  const land = landOfTile(tx, ty);
  for (let dy = 0; dy < h; dy++) {
    for (let dx = 0; dx < w; dx++) {
      const x = tx + dx;
      const y = ty + dy;
      if (!inWorld(x, y)) return null;
      if (landOfTile(x, y) !== land) return null;
      tiles.push({ tx: x, ty: y });
    }
  }
  return { tiles, land };
}

const isWaterTile = (s: GameState, water: Record<number, number[]>, tx: number, ty: number): boolean => {
  const land = landOfTile(tx, ty);
  return isWater(s, land, localOfTile(tx, ty), water[land] ?? []);
};

/** Orthogonal tile neighbours that exist in the world. */
function tileNeighbours(tx: number, ty: number): { tx: number; ty: number }[] {
  const out: { tx: number; ty: number }[] = [];
  for (const [dx, dy] of [
    [0, -1],
    [0, 1],
    [-1, 0],
    [1, 0],
  ] as const) {
    if (inWorld(tx + dx, ty + dy)) out.push({ tx: tx + dx, ty: ty + dy });
  }
  return out;
}

/** Structures occupying a tile. Footprints are stored by origin, so the check
 *  has to expand each existing structure's own footprint. */
function occupiedBy(s: GameState, tx: number, ty: number): StructureEntity | undefined {
  for (const key of Object.keys(s.world.structures).sort()) {
    const st = s.world.structures[key];
    if (st === undefined) continue;
    const [w, h] = STRUCTURES[st.def].placement.footprint;
    if (tx >= st.tx && tx < st.tx + w && ty >= st.ty && ty < st.ty + h) return st;
  }
  return undefined;
}

function validatePlacement(
  s: GameState,
  def: StructureId,
  tx: number,
  ty: number,
  water: Record<number, number[]>,
): Result<Footprint> {
  const rule = STRUCTURES[def].placement;

  if (rule.maxCount !== undefined && countStructures(s, def) >= rule.maxCount) {
    // `alreadyDone` rather than `invalidPlacement`: the position is fine, the
    // world simply already has all of these it can have, and the UI wants to say
    // so ("you already have a Museum") instead of "you can't build there".
    return Err('alreadyDone');
  }

  const fp = resolveFootprint(rule, tx, ty);
  if (fp === null) return Err('invalidPlacement');

  if (rule.requiresOwned && !isOwned(s, fp.land)) return Err('notOwned');

  // Terrain. `shore` means solid ground that touches water — the fish trap sits
  // on the bank, not in the sea.
  let touchesWater = false;
  for (const t of fp.tiles) {
    const wet = isWaterTile(s, water, t.tx, t.ty);
    if (rule.on === 'land' && wet) return Err('invalidPlacement');
    if (rule.on === 'water' && !wet) return Err('invalidPlacement');
    if (rule.on === 'shore' && wet) return Err('invalidPlacement');
  }
  if (rule.on === 'shore' || rule.adjacentTo !== undefined) {
    for (const t of fp.tiles) {
      for (const n of tileNeighbours(t.tx, t.ty)) {
        if (isWaterTile(s, water, n.tx, n.ty)) touchesWater = true;
      }
    }
  }
  if (rule.on === 'shore' && !touchesWater) return Err('invalidPlacement');

  if (rule.adjacentTo !== undefined) {
    const wantsWater = rule.adjacentTo.includes('water');
    const wantsLand = rule.adjacentTo.includes('land');
    let touchesLand = false;
    for (const t of fp.tiles) {
      for (const n of tileNeighbours(t.tx, t.ty)) {
        if (!isWaterTile(s, water, n.tx, n.ty)) touchesLand = true;
      }
    }
    // `adjacentTo` is a disjunction: any one of the listed terrains satisfies it.
    if (!((wantsWater && touchesWater) || (wantsLand && touchesLand))) return Err('invalidPlacement');
  }

  for (const t of fp.tiles) {
    if (occupiedBy(s, t.tx, t.ty) !== undefined) return Err('occupied');
  }

  if (rule.forbidNear !== undefined && rule.forbidNear.length > 0) {
    const forbidden = new Set<string>(rule.forbidNear);
    for (const key of Object.keys(s.world.structures).sort()) {
      const st = s.world.structures[key];
      if (st === undefined || !forbidden.has(st.def)) continue;
      for (const t of fp.tiles) {
        if (Math.abs(st.tx - t.tx) <= FORBID_NEAR_TILES && Math.abs(st.ty - t.ty) <= FORBID_NEAR_TILES) {
          return Err('invalidPlacement');
        }
      }
    }
  }

  return Ok(fp);
}

// ---------------------------------------------------------------------------
// System
// ---------------------------------------------------------------------------

export function createBuildSystem(ctx: SystemCtx): System {
  const handles: readonly CommandKind[] = ['Build', 'Demolish', 'ApplyNuclear', 'BuyLand', 'BuildBridge', 'Landfill'];

  /**
   * Mint the next id for a seat.
   *
   * The counter is per seat and lives in world state, so it survives a save and a
   * host migration. The `p<seat>:` prefix is what makes two peers minting during
   * a partition safe — see the file header.
   */
  function mintId(s: GameState, seat: PlayerNum): EntityId {
    const key = String(seat);
    const next = (s.world.entityCounters[key] ?? 0) + 1;
    s.world.entityCounters[key] = next;
    return makeEntityId(seat, next);
  }

  /**
   * Mark every structure whose aura could have changed.
   *
   * Cheap and generous: everything within the widest aura in the table gets
   * flagged, and `AutomationSystem` recomputes lazily on its own staggered
   * schedule. Over-marking costs one `aggregate()` call on the next visit;
   * under-marking costs a stale multiplier that nothing ever corrects, so the
   * asymmetry decides the design.
   */
  function markNeighbours(s: GameState, tx: number, ty: number, radius = MAX_AURA_RADIUS): void {
    for (const key of Object.keys(s.world.structures).sort()) {
      const st = s.world.structures[key];
      if (st === undefined) continue;
      if (Math.abs(st.tx - tx) <= radius && Math.abs(st.ty - ty) <= radius) st.auraDirty = true;
    }
  }

  /**
   * Hand items back, spilling to the ground rather than deleting.
   *
   * A refund that silently evaporates because the bag was full is the same class
   * of bug as an undemolishable structure: the player loses something they were
   * told they would get. Overflow becomes world drops at the structure's feet.
   */
  function giveOrDrop(s: GameState, who: string, stacks: readonly ItemStack[], tx: number, ty: number): void {
    const p = s.players[who];
    if (p === undefined) return;
    let inv: MutableInventory = cloneInventory(p.inventory);
    const spill: ItemStack[] = [];
    for (const st of stacks) {
      if (st.n <= 0) continue;
      const r = addItem(inv, st.item, st.n);
      inv = r.inv;
      if (r.overflow > 0) spill.push({ item: st.item, n: r.overflow });
      const delivered = st.n - r.overflow;
      if (delivered > 0) ctx.bus.emit({ e: 'ItemGained', by: p.id, item: st.item, n: delivered });
    }
    p.inventory = inv;

    if (spill.length === 0) return;
    const expiresAt = asTick(s.world.tick + BALANCE.world.dropLifetimeTicks);
    for (const st of spill) {
      const id = mintId(s, p.num);
      s.world.drops[id] = {
        id,
        item: st.item,
        n: st.n,
        x: tx * TILE_SIZE + TILE_SIZE / 2,
        y: ty * TILE_SIZE + TILE_SIZE / 2,
        expiresAt,
      };
    }
  }

  // -------------------------------------------------------------------------
  // Build
  // -------------------------------------------------------------------------

  function handleBuild(cmd: BuildCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    const def = STRUCTURES[cmd.def];
    // A structure id off the frozen list cannot reach here through the type
    // system, but it can arrive over the wire from a modified client.
    if (def === undefined) return Err('malformed');

    const placement = validatePlacement(s, cmd.def, cmd.tx, cmd.ty, waterMap(s.world.seed));
    if (!placement.ok) return placement;

    const cost = discounted(buildInputs(cmd.def), effectiveStats(s, p.id, { structure: cmd.def }).structureCostReduction);
    const paid = takeAll(p.inventory, cost);
    if (paid === null) return Err('insufficientItems');

    let id: EntityId = asEntityId('');
    ctx.store.txn('build', (st) => {
      const player = st.players[by];
      if (player === undefined) return;
      player.inventory = paid;
      id = mintId(st, player.num);
      st.world.structures[id] = {
        id,
        def: cmd.def,
        tx: cmd.tx,
        ty: cmd.ty,
        land: asLandIndex(placement.value.land),
        builtBy: player.num,
        progress: 0,
        buffer: {},
        job: null,
        nuclear: false,
        // Born dirty so the first automation visit computes its auras once,
        // rather than needing a separate "new structure" path.
        auraDirty: true,
      };
      player.stats.structuresBuilt += 1;
      markNeighbours(st, cmd.tx, cmd.ty);
    });

    ctx.bus.emit({ e: 'StructureBuilt', structure: id, def: cmd.def, by: p.id });
    return Ok(undefined);
  }

  // -------------------------------------------------------------------------
  // Demolish
  // -------------------------------------------------------------------------

  /**
   * Tear down anything.
   *
   * The only rejection is `notFound`. There is deliberately no category, quest
   * or worldgen check: see the file header, and see `StructureDef.refund` being
   * non-optional. If you are adding a reason to refuse here, the design says
   * don't.
   */
  function handleDemolish(cmd: DemolishCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    const st = s.world.structures[cmd.structure];
    if (st === undefined) return Err('notFound');

    const def = STRUCTURES[st.def];
    const refundFrac = Math.min(1, Math.max(0, def.refund));
    const back: ItemStack[] = [];
    for (const input of buildInputs(st.def)) {
      const n = Math.floor(input.n * refundFrac);
      if (n > 0) back.push({ item: input.item, n });
    }
    // Buffered output is returned, not deleted. A structure's buffer is the
    // player's property that happens to be sitting inside it.
    for (const item of (Object.keys(st.buffer) as ItemId[]).sort()) {
      const n = st.buffer[item] ?? 0;
      if (n > 0) back.push({ item, n });
    }

    ctx.store.txn('demolish', (state) => {
      const player = state.players[by];
      delete state.world.structures[cmd.structure];
      giveOrDrop(state, by, back, st.tx, st.ty);
      if (player !== undefined) player.stats.structuresDemolished += 1;
      markNeighbours(state, st.tx, st.ty);
    });

    ctx.bus.emit({ e: 'StructureDemolished', structure: st.id, def: st.def });
    return Ok(undefined);
  }

  // -------------------------------------------------------------------------
  // Nuclear
  // -------------------------------------------------------------------------

  function handleApplyNuclear(cmd: ApplyNuclearCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    const st = s.world.structures[cmd.structure];
    if (st === undefined) return Err('notFound');
    if (!STRUCTURES[st.def].nuclearUpgradeable) return Err('notPermitted');
    if (st.nuclear) return Err('alreadyDone');

    const machinery: ItemId = 'nuclear_machinery';
    const paid = takeAll(p.inventory, [{ item: machinery, n: 1 }]);
    if (paid === null) return Err('insufficientItems');

    ctx.store.txn('applyNuclear', (state) => {
      const player = state.players[by];
      if (player !== undefined) player.inventory = paid;
      const target = state.world.structures[cmd.structure];
      if (target !== undefined) target.nuclear = true;
    });

    ctx.bus.emit({ e: 'NuclearApplied', structure: st.id });
    return Ok(undefined);
  }

  // -------------------------------------------------------------------------
  // Land
  // -------------------------------------------------------------------------

  function handleBuyLand(cmd: BuyLandCmd, by: string): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    const land: LandIndex = cmd.land;
    const parcel = s.world.lands[land];
    if (parcel === undefined) return Err('notFound');
    if (parcel.owned) return Err('alreadyDone');
    // Adjacency gating is validated here, on the host, so a client cannot buy
    // its way across the map by sending an arbitrary index.
    if (!isPurchasable(s, land)) return Err('notAdjacent');

    const biome = BIOMES[parcel.biome];
    const stats = effectiveStats(s, p.id, { biome: parcel.biome });
    const cost = Math.max(1, Math.round(landCost(s, land, biome.landCostBase, biome.landCostGrowth) * stats.landCost));
    if (p.coins < cost) return Err('insufficientCoins');

    ctx.store.txn('buyLand', (state) => {
      const player = state.players[by];
      const target = state.world.lands[land];
      if (player === undefined || target === undefined) return;
      player.coins -= cost;
      player.stats.coinsSpent += cost;
      player.stats.landsBought += 1;
      // Shared: the parcel is now owned by the WORLD, not by the buyer.
      target.owned = true;
    });

    ctx.bus.emit({ e: 'LandBought', land, by: p.id, cost });
    ctx.bus.emit({ e: 'CoinsChanged', player: p.id, delta: -cost });
    return Ok(undefined);
  }

  /**
   * Bridge and landfill share one path: both convert a water tile, differing only
   * in which array records it and whether the tile becomes true ground.
   *
   * They cost their own build recipes. Neither mints a `StructureEntity` — the
   * conversion lives in `LandState` precisely so a bridge survives a save without
   * being an entity to sync, per the state comment on those fields. That is also
   * why no `StructureBuilt` is emitted: the event carries an `EntityId` and there
   * is none. (See the report: a `TileConverted` event variant would be the right
   * fix, and adding one to the frozen event union is not this agent's to do.)
   */
  function convertWater(cmd: BuildBridgeCmd | LandfillCmd, by: string, into: 'bridged' | 'filled'): Result {
    const s = ctx.store.state;
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    if (!inWorld(cmd.tx, cmd.ty)) return Err('outOfRange');

    const land = landOfTile(cmd.tx, cmd.ty);
    const parcel = s.world.lands[land];
    if (parcel === undefined) return Err('notFound');
    if (!parcel.owned) return Err('notOwned');

    const local = localOfTile(cmd.tx, cmd.ty);
    if (!isWater(s, land, local, waterMap(s.world.seed)[land] ?? [])) return Err('invalidPlacement');

    const def: StructureId = into === 'bridged' ? 'bridge' : 'landfill';
    const cost = discounted(buildInputs(def), effectiveStats(s, p.id, { structure: def }).structureCostReduction);
    const paid = takeAll(p.inventory, cost);
    if (paid === null) return Err('insufficientItems');

    ctx.store.txn(into === 'bridged' ? 'buildBridge' : 'landfill', (state) => {
      const player = state.players[by];
      const target = state.world.lands[land];
      if (player === undefined || target === undefined) return;
      player.inventory = paid;
      const list = target[into];
      // Sorted and de-duplicated so the array is a set with a canonical order —
      // it is compared across peers by the delta encoder.
      if (!list.includes(local)) {
        list.push(local);
        list.sort((a, b) => a - b);
      }
    });
    return Ok(undefined);
  }

  return {
    name: 'BuildSystem',
    handles,

    handle(cmd: Command, by: string): Result {
      // Every branch here mutates the shared world, so a non-host must not run
      // them locally: it would build a structure the host never sees and then be
      // corrected, which reads as the building flickering out of existence.
      if (!ctx.isHost()) return Err('notHost');
      switch (cmd.t) {
        case 'Build':
          return handleBuild(cmd, by);
        case 'Demolish':
          return handleDemolish(cmd, by);
        case 'ApplyNuclear':
          return handleApplyNuclear(cmd, by);
        case 'BuyLand':
          return handleBuyLand(cmd, by);
        case 'BuildBridge':
          return convertWater(cmd, by, 'bridged');
        case 'Landfill':
          return convertWater(cmd, by, 'filled');
        default:
          return Err('malformed');
      }
    },

    update(_tick: Tick): void {
      // Nothing per-tick: building is entirely command-driven. Declared anyway so
      // the registry's profiler reports the system rather than skipping it.
    },
  };
}
