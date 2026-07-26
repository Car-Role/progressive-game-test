/**
 * The genre core: structures that work while nobody is watching.
 *
 * Handles: no commands at all. Automation is not something a player asks for, it
 *          is something the world does, so this system is a pure `update()`.
 * Emits:   StructureProduced, EnemyDamaged, EnemyKilled, CoinsChanged.
 * Mutates: world.structures.{progress,buffer,auraDirty}, world.resources,
 *          world.enemies, world.drops, world.crops, players.<id>.{coins,stats}.
 *
 * Two design decisions dominate this file.
 *
 * STAGGERED TICKING. 35 structure types across 49 parcels is a genuine
 * performance cliff — a late-game world holds hundreds of automated structures,
 * and asking every one of them "are you done yet?" twenty times a second is the
 * documented way this genre's simulations fall over. Instead each structure hashes
 * into one of `BALANCE.production.staggerBuckets` buckets and exactly one bucket
 * is consulted per second. The hash is over the structure's *id*, never over its
 * position in an iteration: an index-based stagger would silently reassign every
 * structure's bucket the moment an earlier structure was demolished, so two peers
 * with different insertion orders would schedule differently and diverge. Because
 * a structure is therefore consulted every `buckets` seconds rather than every
 * tick, `stepAutomation` is handed the elapsed ticks and returns how many
 * completions are owed — throughput is a function of elapsed time alone, so
 * staggering changes the granularity of production and never its rate.
 *
 * AURA CACHING. Power Plant speed and Lighthouse yield are `Modifier[]`, and they
 * are resolved by `aggregate()` — the same function that resolves skills, gear and
 * potions. There is deliberately no second bonus mechanism: a parallel one would
 * be a second answer to "how fast is this furnace", and two answers is a desync.
 * `aggregate()` is too expensive to call per structure per visit, so the resolved
 * numbers are cached per structure and recomputed only when
 * `StructureEntity.auraDirty` is set (BuildSystem sets it on every neighbour of a
 * build or demolish) or when the owner's skill/buff set changes underneath it.
 */

import type { CommandKind } from '../core/Commands';
import type { System, SystemCtx } from '../core/System';
import { TICKS_PER_SECOND } from '../core/System';
import type { EntityId, Json, PlayerId, Tick } from '../core/types';
import { asPlayerId, asTick, makeEntityId } from '../core/types';
import { hashString } from '../core/Rng';
import { SpatialHash } from '../core/SpatialHash';
import type { GameState } from '../state/GameState';
import { playerByNum } from '../state/GameState';
import type { CropEntity, DropEntity, EnemyEntity, ResourceNodeEntity, StructureEntity } from '../state/WorldState';
import { BALANCE } from '../data/balance';
import { STRUCTURES } from '../data/structures';
import { NODES } from '../data/nodes';
import { ENEMIES } from '../data/enemies';
import type { NodeId } from '../data/ids';
import { LAND_GRID_SIZE, LAND_TILE_SPAN, TILE_SIZE } from '../data/ids';
import type { Element } from '../data/schema/effects';
import { aggregate, collectSources, type ModifierSource } from './effects/aggregate';
import { evalAll, evalCondition } from './effects/conditions';
import { elementMultiplier } from './combat/damage';
import { fillBuffer, lootTable, rollLoot, stepAutomation, type RolledStack } from './automation/behaviors';

// ---------------------------------------------------------------------------
// Scheduling
// ---------------------------------------------------------------------------

const BUCKETS = BALANCE.production.staggerBuckets;
/** One bucket per second, so a structure is revisited once per full wheel. */
export const WHEEL_TICKS = BUCKETS * TICKS_PER_SECOND;

/**
 * Which bucket a structure belongs to.
 *
 * FNV-1a over the entity id — the same hash worldgen uses to fork RNG streams, so
 * the project has one string hash rather than two that could disagree. Ids are
 * `p<seat>:<counter>`, whose low bits are the counter, and FNV-1a avalanches them
 * well enough that consecutive builds land in unrelated buckets instead of
 * clumping onto one tick.
 */
export function staggerBucket(id: string): number {
  return hashString(id) % BUCKETS;
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

const WORLD_TILE_SPAN = LAND_GRID_SIZE * LAND_TILE_SPAN;

const landOfTile = (tx: number, ty: number): number =>
  Math.floor(ty / LAND_TILE_SPAN) * LAND_GRID_SIZE + Math.floor(tx / LAND_TILE_SPAN);

/** Structure centre in world pixels; enemies and drops live in pixel space. */
const pxOf = (t: number): number => t * TILE_SIZE + TILE_SIZE / 2;

const withinTiles = (ax: number, ay: number, bx: number, by: number, r: number): boolean => {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy <= r * r;
};

const byId = (a: { id: string }, b: { id: string }): number => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

// ---------------------------------------------------------------------------
// Cached per-structure multipliers
// ---------------------------------------------------------------------------

interface AuraCacheEntry {
  readonly speed: number;
  readonly yieldMul: number;
  /** Signature of the owner's mutable modifier sources; a change invalidates. */
  readonly ownerSig: number;
}

export function createAutomationSystem(ctx: SystemCtx): System {
  /** This system owns no commands: there is no "please automate" intent. */
  const handles: readonly CommandKind[] = [];

  /**
   * Tick each structure was last consulted.
   *
   * Private rather than in `GameState` because it is a scheduling detail, not a
   * save format — but it IS carried by this system's own `serialize`, so a host
   * migration does not hand every structure a free wheel of catch-up, which would
   * look like a burst of free production the moment the host changed.
   */
  const lastSeen = new Map<string, number>();
  const auraCache = new Map<string, AuraCacheEntry>();

  /** Rebuilt per invocation. Aura sources are few (one Power Plant, a handful of
   *  Lighthouses), so rebuilding is far cheaper than a second invalidation
   *  channel to get wrong — the expensive part, `aggregate()`, is what is cached. */
  const auraIndex = new SpatialHash<StructureEntity>(8);
  let maxAuraRadius = 0;

  // Query indices, rebuilt per invocation and only for the kinds actually due.
  const nodeIndex = new SpatialHash<ResourceNodeEntity>(4);
  const enemyIndex = new SpatialHash<EnemyEntity>(64);
  const dropIndex = new SpatialHash<DropEntity>(64);
  const cropIndex = new SpatialHash<CropEntity>(4);

  const rand = (): number => ctx.rng().float();

  /** Sorted keys, always. `Object.values` is insertion order, and two peers can
   *  insert differently after a partition — a silent desync. */
  const sortedKeys = (rec: Record<string, unknown>): string[] => Object.keys(rec).sort();

  // -------------------------------------------------------------------------
  // Auras
  // -------------------------------------------------------------------------

  function rebuildAuraIndex(s: GameState): void {
    auraIndex.clear();
    maxAuraRadius = 0;
    for (const key of sortedKeys(s.world.structures)) {
      const st = s.world.structures[key];
      if (st === undefined) continue;
      const aura = STRUCTURES[st.def].aura;
      if (aura === undefined) continue;
      auraIndex.insert(st.id, st.tx, st.ty, st);
      if (aura.radius > maxAuraRadius) maxAuraRadius = aura.radius;
    }
  }

  /** Cheap fingerprint of everything about the owner that can change without a
   *  build: unlocked skills, active buffs, prestige. */
  function ownerSignature(s: GameState, owner: PlayerId | null): number {
    if (owner === null) return 0;
    const p = s.players[owner];
    if (p === undefined) return 0;
    return p.skills.length * 1_000_003 + p.buffs.length * 1009 + p.prestige;
  }

  function ownerOf(s: GameState, st: StructureEntity): PlayerId | null {
    return playerByNum(s, st.builtBy)?.id ?? null;
  }

  /**
   * Resolve `structureSpeed` and `automationYield` for one structure.
   *
   * Aura sources and the owner's own skill sources are concatenated and handed to
   * the single `aggregate()`. That identity is the point: a Power Plant boost and
   * an Industry skill boost compose through one documented phase order instead of
   * one overwriting the other.
   */
  function computeAura(s: GameState, st: StructureEntity, owner: PlayerId | null): AuraCacheEntry {
    const sources: ModifierSource[] = [];
    const inRange: StructureEntity[] = [];
    auraIndex.forEachInCircle(st.tx, st.ty, maxAuraRadius, (src) => {
      inRange.push(src);
    });
    // Sorted so the `set`-wins-last tiebreak inside `aggregate` is stable across
    // peers even though `add` and `mul` commute.
    for (const src of inRange.sort(byId)) {
      if (src.id === st.id) continue;
      const aura = STRUCTURES[src.def].aura;
      if (aura === undefined) continue;
      // `affects` scopes the aura: the Power Plant boosts production and
      // automation, not lighthouses and torches.
      if (aura.affects !== undefined && !aura.affects.includes(st.def)) continue;
      if (!withinTiles(st.tx, st.ty, src.tx, src.ty, aura.radius)) continue;
      sources.push({ label: src.def, mods: aura.mods });
    }
    if (owner !== null) sources.push(...collectSources(s, owner));

    const stats = aggregate(sources, {}, { structure: st.def }, (c) =>
      owner === null ? false : evalCondition(s, owner, c),
    );
    return { speed: stats.structureSpeed, yieldMul: stats.automationYield, ownerSig: ownerSignature(s, owner) };
  }

  function auraFor(s: GameState, st: StructureEntity, owner: PlayerId | null): AuraCacheEntry {
    const cached = auraCache.get(st.id);
    if (cached !== undefined && !st.auraDirty && cached.ownerSig === ownerSignature(s, owner)) return cached;
    const fresh = computeAura(s, st, owner);
    auraCache.set(st.id, fresh);
    st.auraDirty = false;
    return fresh;
  }

  /** Test seam: proves the cache is consulted rather than recomputed. */
  const cacheSize = (): number => auraCache.size;

  // -------------------------------------------------------------------------
  // Output
  // -------------------------------------------------------------------------

  /**
   * Push rolled output into a structure's buffer.
   *
   * A full buffer stalls: the surplus stays un-produced rather than being deleted.
   * Deleting it would make a long absence *lose* resources, which is the opposite
   * of what an automation structure is for.
   */
  function deposit(st: StructureEntity, stacks: readonly RolledStack[]): void {
    const { accepted } = fillBuffer(st.buffer, stacks, STRUCTURES[st.def].bufferCap);
    for (const a of accepted) {
      st.buffer[a.item] = (st.buffer[a.item] ?? 0) + a.n;
      ctx.bus.emit({ e: 'StructureProduced', structure: st.id, item: a.item, n: a.n });
    }
  }

  // -------------------------------------------------------------------------
  // Effect application, one function per effect kind
  // -------------------------------------------------------------------------

  function applyHarvest(
    s: GameState,
    st: StructureEntity,
    nodes: readonly NodeId[],
    radius: number,
    yieldMul: number,
    owner: PlayerId | null,
  ): void {
    const wanted = new Set<string>(nodes);
    const candidates: ResourceNodeEntity[] = [];
    nodeIndex.forEachInCircle(st.tx, st.ty, radius, (n) => {
      // The rod only takes the node types its behaviour declares — that list is
      // the tier gate, and it is why a mining rod never eats a tree.
      if (!wanted.has(n.node)) return;
      if (!withinTiles(st.tx, st.ty, n.tx, n.ty, radius)) return;
      candidates.push(n);
    });

    // Revive anything whose respawn is due, so an unattended rod does not stall
    // permanently on dead stumps.
    for (const n of candidates) {
      if (n.hp <= 0 && s.world.tick >= n.respawnAt) n.hp = NODES[n.node].hp;
    }
    // Lowest id wins, so which node a rod eats is a function of the world rather
    // than of hash-bucket iteration order.
    const live = candidates.filter((n) => n.hp > 0).sort(byId);
    const node = live[0];
    if (node === undefined) return;

    const def = NODES[node.node];
    node.hp -= 1;
    if (node.hp > 0) return;

    node.respawnAt = asTick(s.world.tick + def.respawnTicks);
    deposit(
      st,
      rollLoot(
        { id: `node_${node.node}`, rolls: 1, entries: def.drops },
        rand,
        yieldMul,
        // Conditional drops (coal needs Geology) are gated against the OWNER, so a
        // rod cannot out-earn the player who built it.
        (e) => (owner === null ? e.when === undefined : evalAll(s, owner, e.when)),
      ),
    );
  }

  function applyProduce(st: StructureEntity, table: string, yieldMul: number): void {
    const def = lootTable(table);
    // An unknown table is a data error, not a runtime one: the structure simply
    // produces nothing, and a test asserts every referenced table resolves.
    if (def === undefined) return;
    deposit(st, rollLoot(def, rand, yieldMul));
  }

  function applySpawnNodes(
    s: GameState,
    st: StructureEntity,
    nodes: readonly NodeId[],
    radius: number,
    maxNodes: number,
  ): void {
    if (nodes.length === 0) return;

    const nearby: ResourceNodeEntity[] = [];
    nodeIndex.forEachInCircle(st.tx, st.ty, radius, (n) => {
      if (withinTiles(st.tx, st.ty, n.tx, n.ty, radius)) nearby.push(n);
    });
    // The local cap is what stops a quarry from carpeting its parcel; hitting it
    // stalls the quarry rather than erroring.
    if (nearby.length >= maxNodes) return;

    const pick = nodes[Math.floor(rand() * nodes.length)];
    if (pick === undefined) return;
    const taken = new Set<number>(nearby.map((n) => n.ty * WORLD_TILE_SPAN + n.tx));

    // Bounded rejection sampling. The search area is at most a 9x9 tile disc, so a
    // handful of attempts either finds a slot or the area is genuinely full —
    // exactly the reasoning worldgen uses for the same problem.
    for (let attempt = 0; attempt < 12; attempt++) {
      const tx = st.tx + Math.floor(rand() * (radius * 2 + 1)) - radius;
      const ty = st.ty + Math.floor(rand() * (radius * 2 + 1)) - radius;
      if (tx < 0 || ty < 0 || tx >= WORLD_TILE_SPAN || ty >= WORLD_TILE_SPAN) continue;
      // Placement must use the SAME circular test as the cap count above.
      // Sampling a square while counting a circle let the corner tiles fall
      // outside the census, so every spawn there was invisible to the cap and the
      // quarry carpeted its parcel without ever appearing to exceed `maxNodes`.
      if (!withinTiles(st.tx, st.ty, tx, ty, radius)) continue;
      if (landOfTile(tx, ty) !== st.land) continue;
      // Seam water occupies only a parcel's border row/column (see
      // `worldgen.generateWater`), so confining spawns to the interior guarantees
      // dry land without this system having to re-derive the water map.
      const lx = tx % LAND_TILE_SPAN;
      const ly = ty % LAND_TILE_SPAN;
      if (lx === 0 || ly === 0 || lx === LAND_TILE_SPAN - 1 || ly === LAND_TILE_SPAN - 1) continue;
      if (taken.has(ty * WORLD_TILE_SPAN + tx)) continue;

      const id = mintId(s, st);
      const spawned: ResourceNodeEntity = {
        id,
        node: pick,
        tx,
        ty,
        land: st.land,
        hp: NODES[pick].hp,
        respawnAt: asTick(0),
      };
      s.world.resources[id] = spawned;
      nodeIndex.insert(id, tx, ty, spawned);
      return;
    }
  }

  function applyAttack(
    s: GameState,
    st: StructureEntity,
    damage: number,
    radius: number,
    element: Element,
    owner: PlayerId | null,
  ): void {
    // SpatialHash rather than a scan of `world.enemies`: a ballista firing every
    // two seconds against a few hundred enemies is precisely the O(n^2) case this
    // index exists to remove. Only `world.enemies` is indexed, so players and
    // structures are not merely skipped — they are unreachable from here.
    const target = enemyIndex.queryNearest(pxOf(st.tx), pxOf(st.ty), radius * TILE_SIZE);
    if (target === null) return;
    const live = s.world.enemies[target.id];
    if (live === undefined || live.hp <= 0) return;

    const amount = Math.max(1, Math.round(damage * elementMultiplier(element, ENEMIES[live.def].element)));
    live.hp -= amount;
    const at = { x: live.x, y: live.y };
    // Attribution goes to whoever built the turret. An ownerless turret still
    // fires — refusing to shoot because a seat left the room would be worse.
    const by: PlayerId = owner ?? asPlayerId('');
    ctx.bus.emit({ e: 'EnemyDamaged', enemy: live.id, amount, by, crit: false, at });
    if (live.hp <= 0) {
      delete s.world.enemies[live.id];
      enemyIndex.remove(live.id);
      ctx.bus.emit({ e: 'EnemyKilled', enemy: live.id, def: live.def, by, at });
    }
  }

  /**
   * The droid: a stationary radius-vacuum, not a roamer.
   *
   * The original's droid walks around picking things up. Reimplementing that would
   * mean pathfinding, per-tick position sync for what is effectively scenery, and
   * a collision story for something that stands on walkable tiles — all
   * disproportionate to the mechanic, which is "loose drops near here get
   * collected". So the droid sweeps a radius from where it stands, and the view
   * layer is free to animate a hop without the simulation ever moving it.
   */
  function applyCollect(s: GameState, st: StructureEntity, radius: number): void {
    const found = dropIndex.queryCircle(pxOf(st.tx), pxOf(st.ty), radius * TILE_SIZE).sort(byId);
    if (found.length === 0) return;

    const cap = STRUCTURES[st.def].bufferCap;
    for (const drop of found) {
      const { accepted } = fillBuffer(st.buffer, [{ item: drop.item, n: drop.n }], cap);
      const took = accepted.reduce((sum, a) => sum + a.n, 0);
      // A full droid leaves what it cannot hold on the ground rather than eating
      // it. Partial pickups shrink the drop instead of consuming it.
      if (took <= 0) break;
      st.buffer[drop.item] = (st.buffer[drop.item] ?? 0) + took;
      ctx.bus.emit({ e: 'StructureProduced', structure: st.id, item: drop.item, n: took });
      if (took >= drop.n) {
        delete s.world.drops[drop.id];
        dropIndex.remove(drop.id);
      } else {
        drop.n -= took;
        break;
      }
    }
  }

  /**
   * The bank's own trickle.
   *
   * Distinct from `EconomySystem`'s interest, and deliberately so: interest is a
   * return on what a player chose to deposit, while this is the structure earning
   * its keep on the same declarative path as ore and fish. Credited to the seat
   * that built it, because the structure is shared but coins are not.
   */
  function applyCoins(s: GameState, owner: PlayerId | null, amount: number): void {
    if (owner === null) return;
    const p = s.players[owner];
    if (p === undefined) return;
    const n = Math.floor(amount);
    if (n <= 0) return;
    p.coins += n;
    p.stats.coinsEarned += n;
    ctx.bus.emit({ e: 'CoinsChanged', player: owner, delta: n });
  }

  function applyWater(st: StructureEntity, radius: number): void {
    const found: CropEntity[] = [];
    cropIndex.forEachInCircle(st.tx, st.ty, radius, (c) => {
      if (withinTiles(st.tx, st.ty, c.tx, c.ty, radius)) found.push(c);
    });
    // `watered` is the contract with TimeSystem, which owns growth. A sprinkler
    // that advanced growth itself would be a second growth rate.
    for (const c of found) c.watered = true;
  }

  /** Ids minted for quarry-spawned nodes reuse the builder's seat namespace, so
   *  the `p<seat>:` collision guarantee holds for them too. */
  function mintId(s: GameState, st: StructureEntity): EntityId {
    const key = String(st.builtBy);
    const next = (s.world.entityCounters[key] ?? 0) + 1;
    s.world.entityCounters[key] = next;
    return makeEntityId(st.builtBy, next);
  }

  // -------------------------------------------------------------------------
  // The pass
  // -------------------------------------------------------------------------

  function buildIndices(s: GameState, kinds: ReadonlySet<string>): void {
    if (kinds.has('harvestNodes') || kinds.has('spawnNodes')) {
      nodeIndex.clear();
      for (const key of sortedKeys(s.world.resources)) {
        const n = s.world.resources[key];
        if (n !== undefined) nodeIndex.insert(n.id, n.tx, n.ty, n);
      }
    }
    if (kinds.has('attack')) {
      enemyIndex.clear();
      for (const key of sortedKeys(s.world.enemies)) {
        const e = s.world.enemies[key];
        if (e !== undefined && e.hp > 0) enemyIndex.insert(e.id, e.x, e.y, e);
      }
    }
    if (kinds.has('collect')) {
      dropIndex.clear();
      for (const key of sortedKeys(s.world.drops)) {
        const d = s.world.drops[key];
        if (d !== undefined) dropIndex.insert(d.id, d.x, d.y, d);
      }
    }
    if (kinds.has('water')) {
      cropIndex.clear();
      for (const key of sortedKeys(s.world.crops)) {
        const c = s.world.crops[key];
        if (c !== undefined) cropIndex.insert(c.id, c.tx, c.ty, c);
      }
    }
  }

  function forget(s: GameState): void {
    for (const id of [...lastSeen.keys()]) {
      if (s.world.structures[id] === undefined) lastSeen.delete(id);
    }
    for (const id of [...auraCache.keys()]) {
      if (s.world.structures[id] === undefined) auraCache.delete(id);
    }
  }

  function runBucket(tick: Tick, bucket: number): void {
    const s = ctx.store.state;

    const dueIds: string[] = [];
    const kinds = new Set<string>();
    for (const key of sortedKeys(s.world.structures)) {
      const st = s.world.structures[key];
      if (st === undefined) continue;
      const behavior = STRUCTURES[st.def].automation;
      if (behavior === undefined) continue;
      if (staggerBucket(st.id) !== bucket) continue;
      dueIds.push(st.id);
      kinds.add(behavior.kind);
    }

    // Bookkeeping for vanished structures, once per wheel, so the private maps
    // cannot outgrow the world.
    if (tick % WHEEL_TICKS === 0) forget(s);
    if (dueIds.length === 0) return;

    ctx.store.txn('automation', (state) => {
      rebuildAuraIndex(state);
      buildIndices(state, kinds);

      for (const id of dueIds) {
        const st = state.world.structures[id];
        if (st === undefined) continue;
        const behavior = STRUCTURES[st.def].automation;
        if (behavior === undefined) continue;

        const seen = lastSeen.get(st.id);
        lastSeen.set(st.id, tick);
        // A structure met for the first time is credited nothing. Without this a
        // freshly built structure would bank a full wheel of production the
        // instant its bucket came round, which reads as a duplication exploit.
        if (seen === undefined) continue;
        const dTicks = tick - seen;
        if (dTicks <= 0) continue;

        const owner = ownerOf(state, st);
        const aura = auraFor(state, st, owner);
        const step = stepAutomation(behavior, {
          progress: st.progress,
          dTicks,
          // Nuclear machinery is a rate multiplier, so a nuclear structure runs
          // twice as many cycles rather than one cycle yielding twice as much —
          // which is what makes "doubles production" true of coins, damage and
          // items alike without three separate multipliers.
          rate: aura.speed * (st.nuclear ? BALANCE.production.nuclearMultiplier : 1),
          yieldMul: aura.yieldMul,
        });
        st.progress = step.progress;
        if (step.times <= 0) continue;

        const eff = step.effect;
        switch (eff.kind) {
          case 'idle':
            break;
          case 'harvestNodes':
            for (let i = 0; i < step.times; i++) applyHarvest(state, st, eff.nodes, eff.radius, eff.yieldMul, owner);
            break;
          case 'produce':
            for (let i = 0; i < step.times; i++) applyProduce(st, eff.table, eff.yieldMul);
            break;
          case 'spawnNodes':
            for (let i = 0; i < step.times; i++) applySpawnNodes(state, st, eff.nodes, eff.radius, eff.maxNodes);
            break;
          case 'attack':
            // A turret consulted once per wheel fires the volley it owes. Bursty
            // rather than evenly spaced, but the damage over a wheel is identical
            // and pacing against automated defences is not tick-sensitive.
            for (let i = 0; i < step.times; i++) applyAttack(state, st, eff.damage, eff.radius, eff.element, owner);
            break;
          case 'collect':
            for (let i = 0; i < step.times; i++) applyCollect(state, st, eff.radius);
            break;
          case 'coins':
            applyCoins(state, owner, eff.amount * step.times);
            break;
          case 'water':
            applyWater(st, eff.radius);
            break;
          default:
            break;
        }
      }
    });
  }

  return {
    name: 'AutomationSystem',
    handles,

    update(tick: Tick): void {
      // Shared-world mutation, so host only. A client running automation locally
      // would produce output the host never granted and diverge within seconds.
      if (!ctx.isHost()) return;
      if (tick % TICKS_PER_SECOND !== 0) return;
      runBucket(tick, Math.floor(tick / TICKS_PER_SECOND) % BUCKETS);
    },

    serialize(): Json {
      const seen: Record<string, number> = {};
      for (const id of [...lastSeen.keys()].sort()) seen[id] = lastSeen.get(id) ?? 0;
      return { lastSeen: seen, auraCached: cacheSize() };
    },

    deserialize(data: Json): void {
      lastSeen.clear();
      auraCache.clear();
      if (data === null || typeof data !== 'object' || Array.isArray(data)) return;
      const seen = data['lastSeen'];
      if (seen === null || seen === undefined || typeof seen !== 'object' || Array.isArray(seen)) return;
      for (const [id, at] of Object.entries(seen)) {
        if (typeof at === 'number') lastSeen.set(id, at);
      }
    },

    destroy(): void {
      lastSeen.clear();
      auraCache.clear();
      auraIndex.clear();
      nodeIndex.clear();
      enemyIndex.clear();
      dropIndex.clear();
      cropIndex.clear();
    },
  };
}
