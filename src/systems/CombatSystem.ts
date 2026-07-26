/**
 * Player-initiated combat, and the single authority on combat damage.
 *
 * Handles: Attack, UseRod, Respawn.
 * Emits:   Attacked, EnemyDamaged, EnemyKilled, BossPhaseChanged, PlayerDamaged,
 *          PlayerDied, PlayerRespawned, XpGained.
 * Mutates: world.enemies, world.drops, world.entityCounters,
 *          players.<id>.{health,energy,coins,xp,inventory,cooldowns,stats}
 *
 * ---------------------------------------------------------------------------
 * LAG COMPENSATION — the interesting part
 * ---------------------------------------------------------------------------
 * Without rewind the host has a permanent, unearned advantage: it resolves its
 * own swings against the positions it can see right now, while a client's swing
 * arrives 60-120ms late and is tested against enemies that have since walked
 * away. The player experience of that is "my sword goes through it and nothing
 * happens", and no amount of client-side animation hides it.
 *
 * So `AttackCmd` carries `atTick`, and the host keeps a short ring buffer of
 * every enemy's recent positions. A swing is resolved against the world as it
 * was at `atTick`, clamped into `[now - lagCompensationTicks, now]`.
 *
 * The command also carries `hits`, the client's own hit candidates. Those are
 * ADVISORY ONLY. Every entry is re-tested against the rewound geometry and
 * silently dropped if it fails, so a forged `hits` naming a boss across the map
 * buys nothing. The client list exists only to catch the case where the client's
 * geometry and the host's disagree at the margin — it can never add a hit the
 * host cannot independently justify.
 *
 * A swing whose `atTick` predates the window is clamped to the oldest snapshot
 * rather than rejected. Rejecting costs the player an input they have already
 * seen animated; clamping lets the swing happen and simply miss, which is both
 * honest and self-explanatory.
 *
 * ---------------------------------------------------------------------------
 * Why the resolver is exported
 * ---------------------------------------------------------------------------
 * `ProjectileSystem` and `EnemyAiSystem` also have to deal damage, and every
 * one of those paths must produce the same numbers, the same boss-phase
 * escalation, the same loot roll and the same events. Duplicating ~80 lines of
 * that in three systems is how a build ends up with an arrow that cannot trigger
 * a boss phase. `createCombatResolver` is the one implementation; the three
 * systems still never call each other's `update`, which is the rule that
 * matters for tick ordering.
 */

import type { AttackCmd, Command, CommandKind, RespawnCmd, UseRodCmd } from '../core/Commands';
import type { System, SystemCtx } from '../core/System';
import { TICK_MS } from '../core/System';
import type { Dir, EntityId, PlayerId, Result, Tick, Vec2 } from '../core/types';
import { Err, Ok, asPlayerId, asTick, makeEntityId } from '../core/types';
import type { GameState } from '../state/GameState';
import type { EnemyEntity } from '../state/WorldState';
import type { PlayerState } from '../state/PlayerState';
import { SpatialHash } from '../core/SpatialHash';
import { BALANCE } from '../data/balance';
import { ENEMIES } from '../data/enemies';
import { TOOLS, isWeaponDef } from '../data/tools';
import type { WeaponDef } from '../data/schema/progression';
import type { BossDef, EnemyDef } from '../data/schema/world';
import type { DropEntry } from '../data/schema/items';
import type { Element, StatBlock } from '../data/schema/effects';
import { ELEMENTAL_ROD_IDS, RESOURCE_IDS, STARTING_LAND, TILE_SIZE, type ItemId } from '../data/ids';
import { effectiveStats } from './effects/aggregate';
import { evalCondition } from './effects/conditions';
import { bossPhaseFor, computeDamage, enemyStats, playerDamageTaken } from './combat/damage';
import { landCenter } from '../state/createState';
import type { SolidAt } from './movement/step';

// ---------------------------------------------------------------------------
// Shared plumbing the three combat systems need identically
// ---------------------------------------------------------------------------

/**
 * Mint a namespaced entity id. Must be called inside a `txn`.
 *
 * The seat prefix is what stops two peers minting the same id during a
 * partition, so the counter is per seat and lives in world state rather than in
 * a module variable that a host migration would reset to zero.
 */
export function mintEntityId(s: GameState): EntityId {
  const seat = s.runtime.localNum;
  const key = String(seat);
  const next = (s.world.entityCounters[key] ?? 0) + 1;
  s.world.entityCounters[key] = next;
  return makeEntityId(seat, next);
}

/** Blocking geometry, injected so combat needs no world to be tested. */
export interface Collision {
  solidAt: SolidAt;
}

export const OPEN_WORLD: Collision = { solidAt: () => false };

const ELEMENTS: readonly string[] = ['physical', 'fire', 'ice', 'thunder', 'necro', 'void'];

/**
 * `ProjectileEntity.element` is typed `string` in the frozen state shape, and an
 * unrecognised value would index the element table with `undefined` and throw
 * mid-tick. Coerce instead: a mislabelled projectile deals neutral damage.
 */
export function toElement(s: string): Element {
  return ELEMENTS.includes(s) ? (s as Element) : 'physical';
}

/** Items the death penalty may take. Tools, weapons, gear and key items are
 *  exempt: losing half a dungeon reward to a slime is not a stake, it is a
 *  reason to stop playing. */
const LOSABLE: ReadonlySet<string> = new Set<string>(RESOURCE_IDS);

const DIR_VEC: Readonly<Record<Dir, Vec2>> = {
  down: { x: 0, y: 1 },
  up: { x: 0, y: -1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

/** Half-extent of an enemy's hitbox, from its declared tile footprint. */
function enemyRadius(def: EnemyDef): number {
  const w = def.size[0] ?? 1;
  const h = def.size[1] ?? 1;
  return (Math.max(w, h) * TILE_SIZE) / 2;
}

// ---------------------------------------------------------------------------
// Damage resolution — shared by melee, rods, projectiles and enemy attacks
// ---------------------------------------------------------------------------

export interface EnemyHit {
  enemy: EnemyEntity;
  amount: number;
  crit: boolean;
  by: PlayerId;
  /**
   * Non-null gates the hit on per-attacker invulnerability frames. Melee and rod
   * blasts pass a key so one sweep cannot tick twice; projectiles pass null,
   * because a multishot volley and a piercing arrow are SUPPOSED to stack.
   */
  invulnKey: string | null;
  /** Knockback direction; need not be normalised. */
  kx: number;
  ky: number;
  /** Knockback scale from the attacker's `knockback` stat. */
  knockback: number;
  lifesteal: number;
}

export type HitOutcome = 'blocked' | 'hit' | 'killed';

export interface CombatResolver {
  /** Apply one resolved hit to an enemy: mitigation, knockback, boss phases,
   *  death, loot, XP. Opens its own transaction, so it may be called directly. */
  hitEnemy(hit: EnemyHit): HitOutcome;
  /** Apply raw damage to a player, honouring evasion, reduction and i-frames.
   *  Returns the amount actually taken (0 = evaded or invulnerable). */
  hurtPlayer(p: PlayerState, raw: number): number;
  /** Fire `PlayerDied` for anyone whose health reached 0 by another route. */
  sweepPlayerDeaths(): void;
}

export function createCombatResolver(ctx: SystemCtx): CombatResolver {
  /**
   * `enemyId|attackerKey` -> tick the enemy may next be hit by that source.
   *
   * Keyed per attacker so two co-op players are never each other's problem, and
   * held outside GameState because it is pure transient timing that a save
   * neither needs nor should carry.
   */
  const invulnUntil = new Map<string, number>();

  function spawnDrop(s: GameState, item: ItemId, n: number, x: number, y: number): void {
    const rng = ctx.rng();
    const id = mintEntityId(s);
    s.world.drops[id] = {
      id,
      item,
      n,
      // Scatter so a ten-item boss drop is a pile rather than one sprite.
      x: x + rng.range(-8, 8),
      y: y + rng.range(-8, 8),
      expiresAt: asTick(s.world.tick + BALANCE.world.dropLifetimeTicks),
    };
  }

  /**
   * Roll a drop table.
   *
   * One float per entry for the chance and one for the count, drawn in
   * declaration order. `oneOf` groups resolve to at most one entry, weighted by
   * the members' chances, which is how a rock yields a single gem rather than
   * four independent ones.
   */
  function rollDrops(
    s: GameState,
    def: EnemyDef,
    by: PlayerId,
    dropRate: number,
    x: number,
    y: number,
  ): void {
    const rng = ctx.rng();
    const groups = new Map<string, DropEntry[]>();

    for (const entry of def.drops) {
      if (entry.when !== undefined && !entry.when.every((c) => evalCondition(s, by, c))) continue;
      if (entry.oneOf !== undefined) {
        const list = groups.get(entry.oneOf);
        if (list === undefined) groups.set(entry.oneOf, [entry]);
        else list.push(entry);
        continue;
      }
      if (!rng.bool(Math.min(1, entry.chance * dropRate))) continue;
      const n = entry.max > entry.min ? rng.int(entry.min, entry.max + 1) : entry.min;
      if (n > 0) spawnDrop(s, entry.item, n, x, y);
    }

    // Map iteration is insertion order, which is declaration order, which is
    // identical on every peer.
    for (const list of groups.values()) {
      const total = list.reduce((acc, e) => acc + e.chance, 0);
      if (!(total > 0)) continue;
      if (!rng.bool(Math.min(1, total * dropRate))) continue;
      const pick = rng.weighted(list.map((e) => ({ value: e, weight: e.chance })));
      const n = pick.max > pick.min ? rng.int(pick.min, pick.max + 1) : pick.min;
      if (n > 0) spawnDrop(s, pick.item, n, x, y);
    }

    const boss = def as BossDef;
    if (Array.isArray(boss.guaranteed)) {
      for (const g of boss.guaranteed) spawnDrop(s, g.item, g.n, x, y);
    }
  }

  /**
   * Advance a boss ONE phase at a time toward the phase its health implies.
   *
   * Stepping rather than jumping is the whole point: a single big hit that
   * crosses two thresholds must fire both phase changes, in order, and summon
   * both waves. Jumping straight to the final phase silently swallows a summon
   * wave and reads as a boss that forgot to escalate.
   *
   * Skipped entirely on a lethal hit — a dead boss does not escalate, and
   * summoning a wave on the killing blow leaves a fight the player already won
   * still full of enemies.
   */
  function advancePhases(s: GameState, enemy: EnemyEntity, def: EnemyDef): void {
    if (def.isBoss !== true) return;
    const hpFrac = enemy.hp / def.hp;
    const want = bossPhaseFor(def, hpFrac, enemy.phase);
    while (enemy.phase < want) {
      enemy.phase++;
      const phase = (def as BossDef).phases[enemy.phase];
      // `mods` need no application step: `enemyStats(def, phase)` derives every
      // number from the phase index, so bumping the index IS applying them.
      if (phase?.summons !== undefined) {
        for (const summon of phase.summons) {
          const sdef = ENEMIES[summon.enemy];
          for (let k = 0; k < summon.n; k++) {
            const rng = ctx.rng();
            const id = mintEntityId(s);
            s.world.enemies[id] = {
              id,
              def: summon.enemy,
              x: enemy.x + rng.range(-TILE_SIZE * 2, TILE_SIZE * 2),
              y: enemy.y + rng.range(-TILE_SIZE * 2, TILE_SIZE * 2),
              vx: 0,
              vy: 0,
              hp: sdef.hp,
              land: enemy.land,
              ai: 'chase',
              target: null,
              nextAttackAt: asTick(s.world.tick),
              phase: 0,
              fromWave: 0,
            };
          }
        }
      }
      ctx.bus.emit({ e: 'BossPhaseChanged', enemy: enemy.id, phase: enemy.phase });
    }
  }

  function killEnemy(s: GameState, enemy: EnemyEntity, def: EnemyDef, by: PlayerId): void {
    const killer = s.players[by];
    const at: Vec2 = { x: enemy.x, y: enemy.y };

    // Removed before loot is rolled, so nothing can damage a corpse and roll a
    // second drop table for it.
    delete s.world.enemies[enemy.id];

    if (killer !== undefined) {
      const stats = effectiveStats(s, by, { enemy: def.id });
      rollDrops(s, def, by, Math.max(0, stats.enemyDropRate), enemy.x, enemy.y);

      const [lo, hi] = def.coinDrop;
      const rawCoins = hi > lo ? ctx.rng().int(lo, hi + 1) : lo;
      const coins = Math.max(0, Math.round(rawCoins * Math.max(0, stats.enemyCoinDrop)));
      if (coins > 0) {
        killer.coins += coins;
        killer.stats.coinsEarned += coins;
      }

      // XP goes to the killer, never to the local player: `by` is the seat the
      // host resolved the hit for, so a proxy cannot farm somebody else's levels.
      const xp = Math.max(0, Math.round(def.xp * Math.max(0, stats.xpGain)));
      if (xp > 0) {
        killer.xp += xp;
        ctx.bus.emit({ e: 'XpGained', player: by, amount: xp });
      }

      killer.stats.enemiesKilled++;
      if (def.isBoss === true) killer.stats.bossesKilled++;
    }

    ctx.bus.emit({ e: 'EnemyKilled', enemy: enemy.id, def: def.id, by, at });
  }

  function killPlayer(s: GameState, p: PlayerState): void {
    const fraction = BALANCE.player.deathLossFraction;
    let itemsLost = 0;

    // Slots are walked in index order — the order the network protocol and the
    // UI both use — so two peers replaying the same death lose the same items.
    for (let i = 0; i < p.inventory.length; i++) {
      const slot = p.inventory[i];
      if (slot === null || slot === undefined) continue;
      if (!LOSABLE.has(slot.item)) continue;
      const lose = Math.floor(slot.n * fraction);
      if (lose <= 0) continue;
      itemsLost += lose;
      slot.n -= lose;
      if (slot.n <= 0) p.inventory[i] = null;
    }

    if (BALANCE.player.deathLosesCoins) {
      // Carried coins only. `banked` is untouched, which is the entire reason
      // walking to a bank is a decision rather than a chore.
      const lost = Math.floor(p.coins * fraction);
      p.coins -= lost;
    }

    p.health = 0;
    p.stats.deaths++;
    p.cooldowns['respawn'] = asTick(s.world.tick + BALANCE.player.respawnTicks);
    ctx.bus.emit({ e: 'PlayerDied', player: p.id, at: { x: p.x, y: p.y }, itemsLost });
  }

  return {
    hitEnemy(hit: EnemyHit): HitOutcome {
      const s = ctx.store.state;
      const enemy = hit.enemy;
      const def = ENEMIES[enemy.def];
      const tick = s.world.tick;

      let key = '';
      if (hit.invulnKey !== null) {
        key = `${enemy.id}|${hit.invulnKey}`;
        if (tick < (invulnUntil.get(key) ?? 0)) return 'blocked';
      }

      const stats = enemyStats(def, enemy.phase);
      const amount = Math.max(1, Math.round(hit.amount * (1 - Math.min(0.9, stats.damageReduction))));

      let outcome: HitOutcome = 'hit';
      ctx.store.txn('combat:hitEnemy', () => {
        if (key !== '') invulnUntil.set(key, tick + BALANCE.combat.invulnerableTicks);

        enemy.hp -= amount;

        const kl = Math.hypot(hit.kx, hit.ky);
        if (kl > 1e-6 && hit.knockback > 0) {
          const force = BALANCE.combat.knockbackForce * hit.knockback;
          enemy.vx = (hit.kx / kl) * force;
          enemy.vy = (hit.ky / kl) * force;
          enemy.ai = 'stunned';
        }

        // Crit is carried on the event so the view can render a distinct number.
        // Without it a crit is indistinguishable from an unlucky roll, and the
        // whole stat reads as if it does nothing.
        ctx.bus.emit({
          e: 'EnemyDamaged',
          enemy: enemy.id,
          amount,
          by: hit.by,
          crit: hit.crit,
          at: { x: enemy.x, y: enemy.y },
        });

        if (hit.lifesteal > 0) {
          const healer = s.players[hit.by];
          if (healer !== undefined && healer.health > 0) {
            const heal = Math.max(1, Math.round(amount * hit.lifesteal));
            healer.health = Math.min(healer.maxHealthBase, healer.health + heal);
          }
        }

        if (enemy.hp <= 0) {
          killEnemy(s, enemy, def, hit.by);
          if (key !== '') invulnUntil.delete(key);
          outcome = 'killed';
          return;
        }
        advancePhases(s, enemy, def);
      });
      return outcome;
    },

    hurtPlayer(p: PlayerState, raw: number): number {
      const s = ctx.store.state;
      const tick = s.world.tick;
      if (p.health <= 0) return 0;
      // The i-frame gate is checked BEFORE any RNG draw, so an invulnerable
      // player does not consume the shared stream. Only the host resolves damage,
      // so there is no peer that could disagree about whether the draw happened.
      if (tick < (p.cooldowns['iframe'] ?? 0)) return 0;

      const stats = effectiveStats(s, p.id);
      const amount = playerDamageTaken(raw, stats, ctx.rng());
      if (amount <= 0) return 0;

      ctx.store.txn('combat:hurtPlayer', () => {
        p.health = Math.max(0, p.health - amount);
        p.cooldowns['iframe'] = asTick(tick + BALANCE.combat.invulnerableTicks);
        ctx.bus.emit({ e: 'PlayerDamaged', player: p.id, amount, at: { x: p.x, y: p.y } });
        if (p.health <= 0) killPlayer(s, p);
      });
      return amount;
    },

    sweepPlayerDeaths(): void {
      const s = ctx.store.state;
      let any = false;
      for (const id of Object.keys(s.players).sort()) {
        const p = s.players[id];
        if (p === undefined || p.health > 0) continue;
        if (p.cooldowns['respawn'] !== undefined) continue;
        any = true;
        break;
      }
      if (!any) return;
      ctx.store.txn('combat:sweepDeaths', () => {
        for (const id of Object.keys(s.players).sort()) {
          const p = s.players[id];
          if (p === undefined || p.health > 0) continue;
          if (p.cooldowns['respawn'] !== undefined) continue;
          killPlayer(s, p);
        }
      });
    },
  };
}

// ---------------------------------------------------------------------------
// The rewind buffer
// ---------------------------------------------------------------------------

/** `lagCompensationTicks` of history plus the current tick. 5 + 1 = 6 slots. */
const REWIND_SLOTS = BALANCE.combat.lagCompensationTicks + 1;

interface Track {
  readonly x: number[];
  readonly y: number[];
  /** Tick the enemy first appeared; earlier slots hold another entity's data. */
  born: number;
  /** Most recent tick recorded. */
  last: number;
}

/**
 * Recent positions of every live enemy.
 *
 * A fixed ring per enemy rather than a snapshot per tick. A per-tick snapshot
 * would allocate a Map of every enemy 20 times a second; a ring writes two
 * numbers into pre-sized arrays and allocates only when an enemy spawns.
 *
 * Memory: 2 arrays x 6 doubles = 96 bytes of payload per enemy, plus array and
 * map overhead, so roughly 250 bytes each — about 100 KB at a pathological 400
 * live enemies, and a few KB in normal play. Bounded by enemy count, never by
 * time.
 */
class PositionHistory {
  private readonly tracks = new Map<string, Track>();
  /** Result of the last `seek`. Instance fields so lookups allocate nothing. */
  rx = 0;
  ry = 0;

  record(tick: number, enemies: Record<string, EnemyEntity>): void {
    const slot = tick % REWIND_SLOTS;
    for (const id of Object.keys(enemies)) {
      const e = enemies[id];
      if (e === undefined) continue;
      let track = this.tracks.get(id);
      if (track === undefined) {
        track = { x: new Array<number>(REWIND_SLOTS).fill(e.x), y: new Array<number>(REWIND_SLOTS).fill(e.y), born: tick, last: tick };
        this.tracks.set(id, track);
      }
      track.x[slot] = e.x;
      track.y[slot] = e.y;
      track.last = tick;
    }
    // Drop tracks for enemies that died, or the map would be a slow leak keyed
    // by every enemy the world has ever contained.
    for (const id of this.tracks.keys()) {
      if (enemies[id] === undefined) this.tracks.delete(id);
    }
  }

  /**
   * Position of `id` at `tick`, clamped into the recorded window. Returns false
   * when the enemy has no history at all, in which case the caller uses the live
   * position — correct, because an enemy with no history has not moved yet.
   */
  seek(id: string, tick: number): boolean {
    const track = this.tracks.get(id);
    if (track === undefined) return false;
    const oldest = Math.max(track.born, track.last - (REWIND_SLOTS - 1));
    const t = Math.min(Math.max(tick, oldest), track.last);
    const slot = ((t % REWIND_SLOTS) + REWIND_SLOTS) % REWIND_SLOTS;
    this.rx = track.x[slot] ?? 0;
    this.ry = track.y[slot] ?? 0;
    return true;
  }

  clear(): void {
    this.tracks.clear();
  }
}

/**
 * Slack added to the candidate query radius.
 *
 * The spatial index holds LIVE positions, but hits are tested at REWOUND ones,
 * so an enemy that has walked out of the swing since `atTick` must still be
 * offered as a candidate. The bound is the furthest anything can travel inside
 * the rewind window: the fastest declared enemy speed, with headroom for the
 * largest boss-phase `moveSpeed` multiplier.
 */
const REWIND_SLACK_PX = (() => {
  let fastest = 0;
  for (const def of Object.values(ENEMIES)) fastest = Math.max(fastest, def.ai.speed);
  const seconds = ((REWIND_SLOTS + 1) * TICK_MS) / 1000;
  return fastest * 1.5 * seconds;
})();

// ---------------------------------------------------------------------------
// CombatSystem
// ---------------------------------------------------------------------------

/** Blast radius of an area rod, as a fraction of its cast reach. Derived rather
 *  than a fresh constant so retuning a rod's reach retunes its blast with it. */
const ROD_BLAST_FRACTION = 0.25;
/** Half-width of a beam rod's damage corridor. One tile reads as a beam; wider
 *  reads as a wall and makes aiming pointless. */
const BEAM_HALF_WIDTH = TILE_SIZE * 0.5;

export function createCombatSystem(ctx: SystemCtx): System {
  const handles: readonly CommandKind[] = ['Attack', 'UseRod', 'Respawn'];

  const resolver = createCombatResolver(ctx);
  const history = new PositionHistory();
  /** Live enemy positions, for candidate lookup. Never scanned linearly. */
  const enemyHash = new SpatialHash<EnemyEntity>();
  /** Tick `enemyHash` was last brought into agreement with state. */
  let syncedAt = -1;
  /** Enemies already damaged by the swing in flight, so the host's own arc query
   *  and the client's `hits` list cannot both land the same blow. */
  const swingHits = new Set<string>();
  /** Reused so a swing allocates nothing per candidate. */
  const scratchWeapon = { damage: 0, behavior: { element: 'physical' as Element } };

  /** Ids currently in the index. `SpatialHash` exposes a size but not its keys,
   *  and pruning needs the keys. */
  const indexed = new Set<string>();
  /** Reused; the common case is empty and costs one length reset. */
  const staleBuf: string[] = [];

  /**
   * Bring the index into agreement with state.
   *
   * Called from `handle` as well as `update`, because commands are routed before
   * any system's `update` runs and the very first swing of a session would
   * otherwise query an empty index. Guarded by tick, so it costs nothing twice.
   */
  function syncHash(): void {
    const s = ctx.store.state;
    if (syncedAt === s.world.tick) return;
    syncedAt = s.world.tick;
    const enemies = s.world.enemies;
    let live = 0;
    for (const id of Object.keys(enemies)) {
      const e = enemies[id];
      if (e === undefined) continue;
      live++;
      if (indexed.has(id)) {
        enemyHash.move(id, e.x, e.y);
      } else {
        enemyHash.insert(id, e.x, e.y, e);
        indexed.add(id);
      }
    }
    // Departed entities are only hunted for when the counts disagree, which is
    // the tick something died rather than every tick.
    if (indexed.size === live) return;
    staleBuf.length = 0;
    for (const id of indexed) {
      if (enemies[id] === undefined) staleBuf.push(id);
    }
    for (const id of staleBuf) {
      enemyHash.remove(id);
      indexed.delete(id);
    }
  }

  function weaponFor(p: PlayerState): WeaponDef | null {
    const id = p.gear.weapon;
    if (id === undefined) return null;
    const def = TOOLS[id as keyof typeof TOOLS];
    if (def === undefined || !isWeaponDef(def)) return null;
    return def;
  }

  /** Cooldown gate, energy gate and the alive gate every attack shares. */
  function readyToSwing(p: PlayerState, tick: Tick, cost: number): Result {
    if (p.health <= 0) return Err('wrongState');
    if (tick < (p.cooldowns['attack'] ?? 0)) return Err('onCooldown');
    if (p.energy < cost) return Err('insufficientEnergy');
    return Ok(undefined);
  }

  function beginSwing(p: PlayerState, tick: Tick, stats: StatBlock, cost: number): void {
    ctx.store.txn('combat:swing', () => {
      p.energy = Math.max(0, p.energy - cost);
      const speed = Math.max(0.1, stats.attackSpeed);
      p.cooldowns['attack'] = asTick(tick + Math.max(1, Math.round(BALANCE.combat.attackCooldownTicks / speed)));
    });
  }

  /** Resolve one melee candidate at its rewound position. */
  function tryMelee(
    enemy: EnemyEntity,
    by: PlayerId,
    p: PlayerState,
    stats: StatBlock,
    weapon: WeaponDef,
    atTick: number,
    reach: number,
    halfCos: number,
    fx: number,
    fy: number,
  ): void {
    if (swingHits.has(enemy.id)) return;
    // Rewound geometry, or the live position when the enemy has no history yet —
    // which is correct, because an enemy with no history has not moved.
    const found = history.seek(enemy.id, atTick);
    const ex = found ? history.rx : enemy.x;
    const ey = found ? history.ry : enemy.y;

    const dx = ex - p.x;
    const dy = ey - p.y;
    const dist = Math.hypot(dx, dy);
    if (dist > reach + enemyRadius(ENEMIES[enemy.def])) return;
    // Standing inside the enemy always connects; there is no meaningful angle.
    if (dist > 1e-6 && (dx * fx + dy * fy) / dist < halfCos) return;

    swingHits.add(enemy.id);
    scratchWeapon.damage = weapon.damage;
    scratchWeapon.behavior.element = weapon.behavior.element;
    const out = computeDamage(stats, scratchWeapon, ENEMIES[enemy.def], ctx.rng());
    resolver.hitEnemy({
      enemy,
      amount: out.amount,
      crit: out.crit,
      by,
      invulnKey: `melee:${by}`,
      kx: dx,
      ky: dy,
      knockback: stats.knockback,
      lifesteal: stats.lifesteal,
    });
  }

  function spawnProjectile(
    s: GameState,
    from: PlayerState,
    dirX: number,
    dirY: number,
    speed: number,
    damage: number,
    element: Element,
  ): void {
    const len = Math.hypot(dirX, dirY);
    if (len <= 1e-6) return;
    const id = mintEntityId(s);
    s.world.projectiles[id] = {
      id,
      x: from.x,
      y: from.y,
      vx: (dirX / len) * speed,
      vy: (dirY / len) * speed,
      damage,
      element,
      owner: from.num,
      hostile: false,
      expiresAt: asTick(s.world.tick + BALANCE.combat.projectileLifetimeTicks),
    };
  }

  function handleAttack(cmd: AttackCmd, byRaw: string): Result {
    const s = ctx.store.state;
    const by = asPlayerId(byRaw);
    const p = s.players[by];
    if (p === undefined) return Err('notFound');

    const weapon = weaponFor(p);
    if (weapon === null) return Err('notPermitted');

    const stats = effectiveStats(s, by);
    const cost = weapon.energy;
    const gate = readyToSwing(p, s.world.tick, cost);
    if (!gate.ok) return gate;

    beginSwing(p, s.world.tick, stats, cost);
    ctx.bus.emit({ e: 'Attacked', by, facing: cmd.facing, at: { x: p.x, y: p.y } });

    // A client validates and animates locally but never resolves: the host owns
    // enemy health, and a client that applied damage itself would desync within
    // a tick of the first disagreement.
    if (!ctx.isHost()) return Ok(undefined);

    syncHash();

    // Clamp into the rewind window. A future tick is clamped down too — a client
    // claiming tomorrow must not be able to hit where an enemy is about to be.
    const now = s.world.tick;
    const atTick = Number.isFinite(cmd.atTick)
      ? Math.min(now, Math.max(now - BALANCE.combat.lagCompensationTicks, Math.floor(cmd.atTick)))
      : now;

    const dir = DIR_VEC[cmd.facing];
    const reach = weapon.behavior.range + stats.attackRange;

    if (weapon.behavior.kind === 'projectile') {
      const count = Math.max(1, Math.round(1 + stats.projectileCount));
      const speed = (weapon.behavior.projectileSpeed ?? 200) * Math.max(0.1, stats.projectileSpeed);
      ctx.store.txn('combat:fire', () => {
        for (let k = 0; k < count; k++) {
          // Fan a volley so extra arrows are visible as extra arrows rather than
          // stacking into one sprite.
          const spread = count === 1 ? 0 : (k - (count - 1) / 2) * 0.12;
          const cos = Math.cos(spread);
          const sin = Math.sin(spread);
          spawnProjectile(
            s,
            p,
            dir.x * cos - dir.y * sin,
            dir.x * sin + dir.y * cos,
            speed,
            weapon.damage + stats.attackDamage,
            weapon.behavior.element,
          );
        }
      });
      return Ok(undefined);
    }

    const halfCos = Math.cos(((weapon.behavior.arc ?? 90) * Math.PI) / 360);
    swingHits.clear();

    // Candidate set: the host's own query at rewound-inclusive radius, UNION the
    // client's claims. Every member is re-tested, so the union can only ever
    // agree with the host — never override it.
    enemyHash.forEachInCircle(p.x, p.y, reach + REWIND_SLACK_PX, (enemy) => {
      tryMelee(enemy, by, p, stats, weapon, atTick, reach, halfCos, dir.x, dir.y);
    });
    for (const claimed of cmd.hits) {
      const enemy = s.world.enemies[claimed];
      if (enemy === undefined) continue;
      tryMelee(enemy, by, p, stats, weapon, atTick, reach, halfCos, dir.x, dir.y);
    }
    return Ok(undefined);
  }

  function handleUseRod(cmd: UseRodCmd, byRaw: string): Result {
    const s = ctx.store.state;
    const by = asPlayerId(byRaw);
    const p = s.players[by];
    if (p === undefined) return Err('notFound');

    const rodId = p.gear.weapon;
    if (rodId === undefined || !(ELEMENTAL_ROD_IDS as readonly string[]).includes(rodId)) {
      return Err('notPermitted');
    }
    const weapon = weaponFor(p);
    if (weapon === null) return Err('notPermitted');

    if (!Number.isFinite(cmd.tx) || !Number.isFinite(cmd.ty)) return Err('malformed');
    const tx = (Math.floor(cmd.tx) + 0.5) * TILE_SIZE;
    const ty = (Math.floor(cmd.ty) + 0.5) * TILE_SIZE;

    const stats = effectiveStats(s, by);
    const reach = weapon.behavior.range + stats.attackRange;
    if (Math.hypot(tx - p.x, ty - p.y) > reach) return Err('outOfRange');

    const cost = weapon.energy;
    const gate = readyToSwing(p, s.world.tick, cost);
    if (!gate.ok) return gate;

    beginSwing(p, s.world.tick, stats, cost);
    ctx.bus.emit({ e: 'Attacked', by, facing: p.facing, at: { x: p.x, y: p.y } });
    if (!ctx.isHost()) return Ok(undefined);

    syncHash();
    swingHits.clear();

    const element = weapon.behavior.element;
    const damage = weapon.damage;

    if (weapon.behavior.kind === 'projectile') {
      ctx.store.txn('combat:rodFire', () => {
        spawnProjectile(
          s,
          p,
          tx - p.x,
          ty - p.y,
          (weapon.behavior.projectileSpeed ?? 200) * Math.max(0.1, stats.projectileSpeed),
          damage + stats.attackDamage,
          element,
        );
      });
      return Ok(undefined);
    }

    const hit = (enemy: EnemyEntity, kx: number, ky: number): void => {
      if (swingHits.has(enemy.id)) return;
      swingHits.add(enemy.id);
      scratchWeapon.damage = damage;
      scratchWeapon.behavior.element = element;
      const out = computeDamage(stats, scratchWeapon, ENEMIES[enemy.def], ctx.rng());
      resolver.hitEnemy({
        enemy,
        amount: out.amount,
        crit: out.crit,
        by,
        invulnKey: `rod:${by}`,
        kx,
        ky,
        knockback: stats.knockback,
        lifesteal: stats.lifesteal,
      });
    };

    if (weapon.behavior.kind === 'beam') {
      // One circle covering the corridor, then a perpendicular-distance test.
      // A beam with `pierce: 6` is "everything in the line" in practice, so no
      // ordering — and therefore no sort and no allocation — is needed.
      const mx = (p.x + tx) / 2;
      const my = (p.y + ty) / 2;
      const lx = tx - p.x;
      const ly = ty - p.y;
      const len = Math.hypot(lx, ly);
      enemyHash.forEachInCircle(mx, my, len / 2 + BEAM_HALF_WIDTH + TILE_SIZE, (enemy) => {
        if (len <= 1e-6) return;
        const t = Math.max(0, Math.min(1, ((enemy.x - p.x) * lx + (enemy.y - p.y) * ly) / (len * len)));
        const px = p.x + lx * t;
        const py = p.y + ly * t;
        if (Math.hypot(enemy.x - px, enemy.y - py) > BEAM_HALF_WIDTH + enemyRadius(ENEMIES[enemy.def])) return;
        hit(enemy, lx, ly);
      });
      return Ok(undefined);
    }

    const blast = Math.max(TILE_SIZE, reach * ROD_BLAST_FRACTION);
    enemyHash.forEachInCircle(tx, ty, blast, (enemy) => {
      hit(enemy, enemy.x - tx, enemy.y - ty);
    });
    return Ok(undefined);
  }

  function handleRespawn(_cmd: RespawnCmd, byRaw: string): Result {
    const s = ctx.store.state;
    const by = asPlayerId(byRaw);
    const p = s.players[by];
    if (p === undefined) return Err('notFound');
    if (p.health > 0) return Err('wrongState');

    const ready = p.cooldowns['respawn'];
    if (ready === undefined) return Err('wrongState');
    if (s.world.tick < ready) return Err('onCooldown');

    const stats = effectiveStats(s, by);
    const spawn = landCenter(STARTING_LAND);
    ctx.store.txn('combat:respawn', () => {
      p.x = spawn.x;
      p.y = spawn.y;
      p.health = Math.max(1, Math.round(stats.maxHealth));
      p.energy = Math.max(0, Math.round(stats.maxEnergy));
      delete p.cooldowns['respawn'];
      // A grace window on respawn, or a player who died in a nest dies again
      // before they can move.
      p.cooldowns['iframe'] = asTick(s.world.tick + BALANCE.combat.invulnerableTicks);
    });
    ctx.bus.emit({ e: 'PlayerRespawned', player: by });
    return Ok(undefined);
  }

  return {
    name: 'CombatSystem',
    handles,

    handle(cmd: Command, by: string): Result {
      switch (cmd.t) {
        case 'Attack':
          return handleAttack(cmd, by);
        case 'UseRod':
          return handleUseRod(cmd, by);
        case 'Respawn':
          return handleRespawn(cmd, by);
        default:
          return Err('malformed');
      }
    },

    update(tick: Tick): void {
      if (!ctx.isHost()) return;
      syncHash();
      // Recorded here rather than after AI runs, so the snapshot for tick T is
      // exactly the geometry a command arriving for tick T was resolved against.
      history.record(tick, ctx.store.state.world.enemies);
      resolver.sweepPlayerDeaths();
    },

    destroy(): void {
      history.clear();
      enemyHash.clear();
      swingHits.clear();
    },
  };
}
