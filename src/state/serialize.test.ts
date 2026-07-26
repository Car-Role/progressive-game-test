import { describe, expect, it } from 'vitest';
import { asEntityId, asLandIndex, asPlayerId, asPlayerNum, asTick } from '../core/types';
import type { PersistentState } from './GameState';
import type {
  CropEntity,
  DungeonState,
  EnemyEntity,
  LandState,
  PuzzleProgress,
  ResourceNodeEntity,
  StructureEntity,
  WorldState,
} from './WorldState';
import type { InventorySlot, PlayerState, QuestProgress } from './PlayerState';
import type { BundleId, DungeonId, GearSlot, ItemId, PuzzleId, QuestId, SkillId, StatCounterId } from '../data/ids';
import {
  BIOME_IDS,
  BUNDLE_IDS,
  DUNGEON_IDS,
  ENEMY_IDS,
  FEAT_IDS,
  GEAR_SLOTS,
  ITEM_IDS,
  NODE_IDS,
  PUZZLE_IDS,
  QUEST_IDS,
  SKILL_IDS,
  STAT_COUNTER_IDS,
  STRUCTURE_IDS,
} from '../data/ids';
import {
  SAVE_VERSION,
  cloneState,
  deserializeFromJson,
  fromSnapshot,
  serializeToJson,
  stateChecksum,
  toSnapshot,
} from './serialize';
import type { Snapshot } from './serialize';

// ---------------------------------------------------------------------------
// Fixture builder — local by design; src/test/fixtures/ is owned elsewhere.
// ---------------------------------------------------------------------------

/** Indexed pick that satisfies noUncheckedIndexedAccess without a `!`. */
function pick<T>(arr: readonly T[], i: number): T {
  const v = arr[((i % arr.length) + arr.length) % arr.length];
  if (v === undefined) throw new Error('pick from empty array');
  return v;
}

function buildWorld(): WorldState {
  const lands: LandState[] = [];
  for (let i = 0; i < 49; i++) {
    lands.push({
      biome: pick(BIOME_IDS, i),
      owned: i % 3 === 0,
      filled: i % 5 === 0 ? [1, 2, 3] : [],
      bridged: i % 7 === 0 ? [11, 12] : [],
    });
  }

  const resources: Record<string, ResourceNodeEntity> = {};
  for (let i = 0; i < 30; i++) {
    const id = asEntityId(`p${(i % 8) + 1}:${100 + i}`);
    resources[id] = {
      id,
      node: pick(NODE_IDS, i),
      tx: i * 3,
      ty: i * 5,
      land: asLandIndex(i % 49),
      hp: i % 4,
      respawnAt: asTick(1000 + i),
    };
  }

  const structures: Record<string, StructureEntity> = {};
  for (let i = 0; i < 40; i++) {
    const id = asEntityId(`p${(i % 8) + 1}:${200 + i}`);
    structures[id] = {
      id,
      def: pick(STRUCTURE_IDS, i),
      tx: i * 2,
      ty: i * 4,
      land: asLandIndex((i * 7) % 49),
      builtBy: asPlayerNum((i % 8) + 1),
      progress: i * 1.5,
      buffer: i % 2 === 0 ? { [pick(ITEM_IDS, i)]: i + 1 } : {},
      job: i % 5 === 0 ? { recipe: `recipe_${i}`, remaining: 40 - i, count: 3, owner: asPlayerNum(1) } : null,
      nuclear: i % 9 === 0,
      auraDirty: i % 4 === 0,
    };
  }

  const enemies: Record<string, EnemyEntity> = {};
  const aiStates = ['idle', 'wander', 'chase', 'attack', 'flee', 'stunned'] as const;
  for (let i = 0; i < 10; i++) {
    const id = asEntityId(`p1:${300 + i}`);
    enemies[id] = {
      id,
      def: pick(ENEMY_IDS, i),
      x: i * 16,
      y: i * 32,
      vx: 0.5,
      vy: -0.25,
      hp: 20 + i,
      land: asLandIndex(i),
      ai: pick(aiStates, i),
      target: i % 3 === 0 ? asEntityId('p2:1') : null,
      nextAttackAt: asTick(500 + i),
      phase: i % 3,
      fromWave: i % 2 === 0 ? 4 : 0,
    };
  }

  const crops: Record<string, CropEntity> = {};
  for (let i = 0; i < 6; i++) {
    const id = asEntityId(`p3:${400 + i}`);
    crops[id] = {
      id,
      seed: 'wheat_seed',
      tx: i,
      ty: i,
      land: asLandIndex(24),
      growth: i / 6,
      watered: i % 2 === 0,
    };
  }

  const puzzles = {} as Record<PuzzleId, PuzzleProgress>;
  PUZZLE_IDS.forEach((id, i) => {
    puzzles[id] = { solved: i < 6, progress: [i, i * 2, i * 3], claimed: i < 4 };
  });

  const dungeons = {} as Record<DungeonId, DungeonState>;
  DUNGEON_IDS.forEach((id, i) => {
    dungeons[id] = { cleared: i < 2, seed: 900 + i, bossDefeated: i < 1 };
  });

  const museum = {} as Record<BundleId, ItemId[]>;
  BUNDLE_IDS.forEach((id, i) => {
    museum[id] = [pick(ITEM_IDS, i), pick(ITEM_IDS, i + 11)];
  });

  return {
    version: SAVE_VERSION,
    seed: 0x51ab_cdef,
    tick: asTick(123_456),
    rng: { v: 1, s0: 1, s1: 2, s2: 3, s3: 4 },
    lands,
    resources,
    structures,
    enemies,
    drops: {
      'p1:900': { id: asEntityId('p1:900'), item: 'wood', n: 12, x: 40, y: 80, expiresAt: asTick(130_000) },
    },
    projectiles: {
      'p2:901': {
        id: asEntityId('p2:901'),
        x: 10, y: 20, vx: 3, vy: 0, damage: 12.5,
        element: 'fire', owner: asPlayerNum(2), hostile: false, expiresAt: asTick(124_000),
      },
    },
    crops,
    puzzles,
    dungeons,
    museum,
    museumClaimed: ['bundle_mining', 'bundle_cooking'],
    shrines: { 'p1:950': { uses: 3, readyAt: asTick(200_000) } },
    market: { stock: { wood: 40, stone: 25 }, restockAt: asTick(140_000) },
    void: { active: true, round: 7, roundEndsAt: asTick(125_000), bestRound: 11, enemiesRemaining: 4 },
    timeOfDay: 0.42,
    dayCount: 31,
    weather: 'storm',
    weatherUntil: asTick(128_000),
    summonedBosses: ['slime_king'],
    entityCounters: { '1': 900, '2': 901, '3': 400 },
    paused: false,
  };
}

function buildPlayer(seat: number): PlayerState {
  const inventory: (InventorySlot | null)[] = [];
  for (let i = 0; i < 24; i++) {
    inventory.push(i % 4 === 3 ? null : { item: pick(ITEM_IDS, i + seat * 3), n: i + 1 });
  }
  const gear: Partial<Record<GearSlot, ItemId>> = {
    [pick(GEAR_SLOTS, seat)]: pick(ITEM_IDS, seat * 5),
    [pick(GEAR_SLOTS, seat + 4)]: pick(ITEM_IDS, seat * 7),
  };
  const quests: Partial<Record<QuestId, QuestProgress>> = {};
  for (let i = 0; i < 5; i++) {
    quests[pick(QUEST_IDS, i + seat)] = {
      state: i === 0 ? 'complete' : i === 1 ? 'active' : 'available',
      counters: [i, i * 3],
      node: i === 1 ? `node_${i}` : null,
    };
  }
  const stats = {} as Record<StatCounterId, number>;
  STAT_COUNTER_IDS.forEach((id, i) => {
    stats[id] = i * seat;
  });
  const skills: SkillId[] = [];
  for (let i = 0; i < 12; i++) skills.push(pick(SKILL_IDS, i * 3 + seat));

  return {
    id: asPlayerId(`peer-${seat}`),
    num: asPlayerNum(seat),
    name: `Player ${seat}`,
    avatar: seat % 6,
    x: seat * 64,
    y: seat * 48,
    facing: seat % 2 === 0 ? 'left' : 'down',
    land: asLandIndex((seat * 6) % 49),
    health: 80 + seat,
    maxHealthBase: 100,
    energy: 55.5,
    maxEnergyBase: 100,
    level: 20 + seat,
    xp: 12_000 + seat,
    skillPoints: 3,
    skills,
    feats: [pick(FEAT_IDS, seat), pick(FEAT_IDS, seat + 3)],
    prestige: 2,
    inventory,
    hotbar: [0, 1, null, 4, null, 6, 7, 8],
    gear,
    coins: 9_000 + seat * 13,
    banked: 4_200,
    buffs: [
      {
        tag: 'potion',
        mods: [{ stat: 'gatherYield', op: 'mul', value: 1.25 }],
        expiresAt: asTick(130_000),
        source: 'Potion of Greed',
      },
      { tag: 'shrine', mods: [{ stat: 'moveSpeed', op: 'add', value: 12 }], expiresAt: asTick(126_000), source: 'Shrine' },
    ],
    cooldowns: { dash: 1200, attack: 60 },
    usingStructure: seat === 1 ? asEntityId('p1:200') : null,
    quests,
    stats,
    archaeologyAttempts: { dino_bone: 41, ancient_coin: 7 },
    connected: seat !== 8,
    lastSeenAt: asTick(123_400 + seat),
  };
}

function buildState(): PersistentState {
  const players: Record<string, PlayerState> = {};
  for (let seat = 1; seat <= 8; seat++) players[`peer-${seat}`] = buildPlayer(seat);
  return { world: buildWorld(), players };
}

/** A snapshot as bytes, then back to a mutable plain object we can damage. */
function rawSnapshot(): Record<string, unknown> {
  return JSON.parse(serializeToJson(buildState())) as Record<string, unknown>;
}

function expectErr(json: string): { kind: string; message: string; path?: string } {
  const r = deserializeFromJson(json);
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error('expected failure');
  return r.error;
}

// ---------------------------------------------------------------------------

describe('snapshot round-trip', () => {
  it('restores a fully populated state unchanged', () => {
    const golden = buildState();
    const restored = fromSnapshot(toSnapshot(golden));
    expect(restored.ok).toBe(true);
    if (!restored.ok) return;
    expect(restored.value).toEqual(golden);
  });

  it('toSnapshot(fromSnapshot(golden)) equals golden', () => {
    const golden = toSnapshot(buildState());
    const restored = fromSnapshot(golden);
    if (!restored.ok) throw new Error(restored.error.message);
    expect(toSnapshot(restored.value)).toEqual(golden);
  });

  it('stamps the current version and the world tick', () => {
    const s = buildState();
    const snap = toSnapshot(s);
    expect(snap.v).toBe(SAVE_VERSION);
    expect(snap.tick).toBe(s.world.tick);
  });

  it('is a deep copy: mutating the source afterwards does not change the snapshot', () => {
    const s = buildState();
    const snap = toSnapshot(s);
    s.world.tick = asTick(999_999);
    s.world.lands[0] = { biome: 'void', owned: true, filled: [7], bridged: [] };
    const p1 = s.players['peer-1'];
    if (p1 === undefined) throw new Error('missing player');
    p1.health = 1;
    p1.inventory[0] = { item: 'stone', n: 99 };
    p1.buffs.push({ tag: 'food', mods: [], expiresAt: asTick(1), source: 'x' });

    expect(snap.tick).toBe(123_456);
    expect(snap.world.lands[0]?.biome).toBe('grass');
    expect(snap.players['peer-1']?.health).toBe(81);
    expect(snap.players['peer-1']?.inventory[0]).toEqual({ item: pick(ITEM_IDS, 3), n: 1 });
    expect(snap.players['peer-1']?.buffs).toHaveLength(2);
  });

  it('shares no container references with the source', () => {
    const s = buildState();
    const snap = toSnapshot(s);
    expect(snap.world).not.toBe(s.world);
    expect(snap.players).not.toBe(s.players);
    expect(snap.world.lands).not.toBe(s.world.lands);
    expect(snap.players['peer-1']).not.toBe(s.players['peer-1']);
  });

  it('fromSnapshot does not alias the snapshot it was given', () => {
    const snap = toSnapshot(buildState());
    const restored = fromSnapshot(snap);
    if (!restored.ok) throw new Error(restored.error.message);
    snap.world.dayCount = 4242;
    expect(restored.value.world.dayCount).toBe(31);
  });

  it('state survives a raw JSON round-trip (the POJO guarantee at runtime)', () => {
    const s = buildState();
    expect(JSON.parse(JSON.stringify(s))).toEqual(s);
  });

  it('deserializeFromJson(serializeToJson(s)) equals s', () => {
    const s = buildState();
    const r = deserializeFromJson(serializeToJson(s));
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value).toEqual(s);
  });

  it('accepts null inventory slots', () => {
    const s = buildState();
    const p = s.players['peer-2'];
    if (p === undefined) throw new Error('missing player');
    p.inventory = [null, null, { item: 'wood', n: 1 }, null];
    expect(deserializeFromJson(serializeToJson(s)).ok).toBe(true);
  });
});

describe('canonical JSON', () => {
  it('emits sorted keys at every level', () => {
    const json = serializeToJson(buildState());
    expect(json.startsWith('{"players":')).toBe(true);
    expect(json.indexOf('"tick"')).toBeLessThan(json.indexOf('"world"'));
    expect(json).toContain('"v":1');
  });

  it('is byte-identical for two independently built equal states', () => {
    expect(serializeToJson(buildState())).toBe(serializeToJson(buildState()));
  });
});

describe('validation', () => {
  it('rejects malformed JSON', () => {
    const e = expectErr('{"v":1,"world":');
    expect(e.kind).toBe('badJson');
  });

  it('rejects a non-object root', () => {
    expect(expectErr('42').kind).toBe('schemaMismatch');
  });

  it('rejects an unknown (future) version', () => {
    const raw = rawSnapshot();
    raw['v'] = 99;
    const e = expectErr(JSON.stringify(raw));
    expect(e.kind).toBe('unknownVersion');
    expect(e.path).toBe('v');
    expect(e.message).toContain('newer version');
  });

  it('rejects a version below the oldest loadable', () => {
    const raw = rawSnapshot();
    raw['v'] = 0;
    expect(expectErr(JSON.stringify(raw)).kind).toBe('unknownVersion');
  });

  it('rejects a missing version', () => {
    const raw = rawSnapshot();
    delete raw['v'];
    expect(expectErr(JSON.stringify(raw)).kind).toBe('unknownVersion');
  });

  it('rejects a missing world', () => {
    const raw = rawSnapshot();
    delete raw['world'];
    const e = expectErr(JSON.stringify(raw));
    expect(e.kind).toBe('schemaMismatch');
    expect(e.path).toBe('world');
  });

  it('rejects a missing players map', () => {
    const raw = rawSnapshot();
    delete raw['players'];
    const e = expectErr(JSON.stringify(raw));
    expect(e.kind).toBe('schemaMismatch');
    expect(e.path).toBe('players');
  });

  it('rejects a negative tick', () => {
    const raw = rawSnapshot();
    raw['tick'] = -1;
    const e = expectErr(JSON.stringify(raw));
    expect(e.kind).toBe('corruptField');
    expect(e.path).toBe('tick');
  });

  it('rejects a fractional tick', () => {
    const raw = rawSnapshot();
    raw['tick'] = 12.5;
    expect(expectErr(JSON.stringify(raw)).path).toBe('tick');
  });

  it('rejects lands.length !== 49', () => {
    const raw = rawSnapshot();
    const world = raw['world'] as Record<string, unknown>;
    world['lands'] = (world['lands'] as unknown[]).slice(0, 48);
    const e = expectErr(JSON.stringify(raw));
    expect(e.kind).toBe('schemaMismatch');
    expect(e.path).toBe('world.lands');
    expect(e.message).toContain('48');
  });

  it('rejects a non-array lands', () => {
    const raw = rawSnapshot();
    (raw['world'] as Record<string, unknown>)['lands'] = {};
    expect(expectErr(JSON.stringify(raw)).path).toBe('world.lands');
  });

  it('rejects a non-object land entry', () => {
    const raw = rawSnapshot();
    const lands = (raw['world'] as Record<string, unknown>)['lands'] as unknown[];
    lands[3] = 'grass';
    expect(expectErr(JSON.stringify(raw)).path).toBe('world.lands.3');
  });

  it('rejects a non-finite world field', () => {
    const raw = rawSnapshot();
    (raw['world'] as Record<string, unknown>)['timeOfDay'] = null;
    const e = expectErr(JSON.stringify(raw));
    expect(e.kind).toBe('corruptField');
    expect(e.path).toBe('world.timeOfDay');
  });

  it('rejects a NaN health (NaN survives JSON as null and must not load)', () => {
    const raw = rawSnapshot();
    const players = raw['players'] as Record<string, Record<string, unknown>>;
    const p = players['peer-3'];
    if (p === undefined) throw new Error('missing player');
    p['health'] = Number.NaN;
    const e = expectErr(JSON.stringify(raw));
    expect(e.kind).toBe('corruptField');
    expect(e.path).toBe('players.peer-3.health');
  });

  it('rejects a NaN health passed directly to fromSnapshot', () => {
    const snap = toSnapshot(buildState());
    const p = snap.players['peer-4'];
    if (p === undefined) throw new Error('missing player');
    p.health = Number.NaN;
    const r = fromSnapshot(snap);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.kind).toBe('corruptField');
    expect(r.error.path).toBe('players.peer-4.health');
  });

  it('rejects Infinity in a vital', () => {
    const snap = toSnapshot(buildState());
    const p = snap.players['peer-5'];
    if (p === undefined) throw new Error('missing player');
    p.coins = Number.POSITIVE_INFINITY;
    const r = fromSnapshot(snap);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.error.path).toBe('players.peer-5.coins');
  });

  it('rejects a duplicate player seat number', () => {
    const raw = rawSnapshot();
    const players = raw['players'] as Record<string, Record<string, unknown>>;
    const p = players['peer-6'];
    if (p === undefined) throw new Error('missing player');
    p['num'] = 1;
    const e = expectErr(JSON.stringify(raw));
    expect(e.kind).toBe('corruptField');
    expect(e.message).toContain('duplicate');
    expect(e.path).toBe('players.peer-6.num');
  });

  it('rejects a seat number of 0', () => {
    const raw = rawSnapshot();
    const players = raw['players'] as Record<string, Record<string, unknown>>;
    const p = players['peer-1'];
    if (p === undefined) throw new Error('missing player');
    p['num'] = 0;
    const e = expectErr(JSON.stringify(raw));
    expect(e.kind).toBe('corruptField');
    expect(e.path).toBe('players.peer-1.num');
  });

  it('rejects a seat number of 9', () => {
    const raw = rawSnapshot();
    const players = raw['players'] as Record<string, Record<string, unknown>>;
    const p = players['peer-2'];
    if (p === undefined) throw new Error('missing player');
    p['num'] = 9;
    expect(expectErr(JSON.stringify(raw)).path).toBe('players.peer-2.num');
  });

  it('rejects an inventory slot with n: 0', () => {
    const raw = rawSnapshot();
    const players = raw['players'] as Record<string, Record<string, unknown>>;
    const p = players['peer-1'];
    if (p === undefined) throw new Error('missing player');
    (p['inventory'] as unknown[])[4] = { item: 'wood', n: 0 };
    const e = expectErr(JSON.stringify(raw));
    expect(e.kind).toBe('corruptField');
    expect(e.path).toBe('players.peer-1.inventory.4.n');
  });

  it('rejects an inventory slot that is a bare string', () => {
    const raw = rawSnapshot();
    const players = raw['players'] as Record<string, Record<string, unknown>>;
    const p = players['peer-1'];
    if (p === undefined) throw new Error('missing player');
    (p['inventory'] as unknown[])[2] = 'wood';
    const e = expectErr(JSON.stringify(raw));
    expect(e.kind).toBe('schemaMismatch');
    expect(e.path).toBe('players.peer-1.inventory.2');
  });

  it('rejects an inventory slot with a non-string item', () => {
    const raw = rawSnapshot();
    const players = raw['players'] as Record<string, Record<string, unknown>>;
    const p = players['peer-1'];
    if (p === undefined) throw new Error('missing player');
    (p['inventory'] as unknown[])[1] = { item: 7, n: 2 };
    expect(expectErr(JSON.stringify(raw)).path).toBe('players.peer-1.inventory.1.item');
  });

  it('rejects a missing inventory', () => {
    const raw = rawSnapshot();
    const players = raw['players'] as Record<string, Record<string, unknown>>;
    const p = players['peer-7'];
    if (p === undefined) throw new Error('missing player');
    delete p['inventory'];
    expect(expectErr(JSON.stringify(raw)).path).toBe('players.peer-7.inventory');
  });

  it('rejects a non-object player entry', () => {
    const raw = rawSnapshot();
    (raw['players'] as Record<string, unknown>)['peer-8'] = 5;
    expect(expectErr(JSON.stringify(raw)).path).toBe('players.peer-8');
  });

  it('never throws on hostile input', () => {
    for (const junk of ['null', '[]', '"x"', '{}', '{"v":1}', '{"v":1,"tick":0,"world":[],"players":[]}']) {
      expect(() => deserializeFromJson(junk)).not.toThrow();
      expect(deserializeFromJson(junk).ok).toBe(false);
    }
  });
});

describe('stateChecksum', () => {
  it('agrees for two independently built identical states', () => {
    expect(stateChecksum(buildState())).toBe(stateChecksum(buildState()));
  });

  it('returns 16 hex digits', () => {
    expect(stateChecksum(buildState())).toMatch(/^[0-9a-f]{16}$/);
  });

  it('changes when a single deep field changes', () => {
    const a = buildState();
    const b = buildState();
    const p = b.players['peer-4'];
    if (p === undefined) throw new Error('missing player');
    p.coins += 1;
    expect(stateChecksum(a)).not.toBe(stateChecksum(b));
  });

  it('changes when a single world field changes', () => {
    const a = buildState();
    const b = buildState();
    b.world.lands[17] = { biome: 'fire', owned: true, filled: [], bridged: [] };
    expect(stateChecksum(a)).not.toBe(stateChecksum(b));
  });

  it('is independent of key insertion order', () => {
    const forward = buildState();
    // Same players, rebuilt with the map keys inserted in reverse order.
    const reversed: Record<string, PlayerState> = {};
    for (const key of Object.keys(forward.players).reverse()) {
      const p = forward.players[key];
      if (p === undefined) throw new Error('missing player');
      reversed[key] = p;
    }
    const shuffledWorld = {} as Record<string, unknown>;
    for (const key of Object.keys(forward.world).reverse()) {
      shuffledWorld[key] = (forward.world as unknown as Record<string, unknown>)[key];
    }
    const other: PersistentState = {
      players: reversed,
      world: shuffledWorld as unknown as WorldState,
    };
    expect(Object.keys(other.players)[0]).not.toBe(Object.keys(forward.players)[0]);
    expect(stateChecksum(other)).toBe(stateChecksum(forward));
  });

  it('ignores runtime-only differences by construction (only world+players are hashed)', () => {
    const a = buildState();
    const b = cloneState(a);
    expect(stateChecksum(b)).toBe(stateChecksum(a));
  });
});

describe('cloneState', () => {
  it('produces an equal but independent tree', () => {
    const a = buildState();
    const b = cloneState(a);
    expect(b).toEqual(a);
    expect(b).not.toBe(a);
    expect(b.world).not.toBe(a.world);
    expect(b.world.structures).not.toBe(a.world.structures);
  });

  it('is deep: mutating a nested value in the clone does not touch the original', () => {
    const a = buildState();
    const b = cloneState(a);
    const bp = b.players['peer-1'];
    if (bp === undefined) throw new Error('missing player');
    bp.stats.enemiesKilled = 12_345;
    bp.inventory[0] = null;
    b.world.market.stock.wood = 1;
    expect(a.players['peer-1']?.stats.enemiesKilled).not.toBe(12_345);
    expect(a.players['peer-1']?.inventory[0]).not.toBeNull();
    expect(a.world.market.stock.wood).toBe(40);
  });
});

describe('type surface', () => {
  it('Snapshot carries exactly v, tick, world and players', () => {
    const snap: Snapshot = toSnapshot(buildState());
    expect(Object.keys(snap).sort()).toEqual(['players', 'tick', 'v', 'world']);
  });
});
