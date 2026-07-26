/**
 * CombatSystem integration tests.
 *
 * The interesting cases are the adversarial ones: a swing that must hit because
 * the host rewound, the same swing that must miss because it rewound too far, and
 * a client naming a target it cannot possibly have reached. Those three are what
 * separate "lag compensation" from "trust the client".
 */

import { describe, expect, it } from 'vitest';
import { simWith, type SimHarness } from '../test/fixtures/SimHarness';
import { createCombatSystem } from './CombatSystem';
import type { AttackCmd, RespawnCmd, UseRodCmd } from '../core/Commands';
import type { EnemyEntity } from '../state/WorldState';
import type { Modifier } from '../data/schema/effects';
import type { Dir, EntityId, PlayerId } from '../core/types';
import { asEntityId, asLandIndex, asPlayerId, asTick } from '../core/types';
import { ENEMIES } from '../data/enemies';
import type { EnemyId } from '../data/ids';
import { BALANCE } from '../data/balance';
import { landCenter } from '../state/createState';
import { _clearEnemyStatsCache } from './combat/damage';

const CENTRE = landCenter(24);
const P1 = asPlayerId('p1');
const P2 = asPlayerId('p2');

let seq = 0;

function sim(opts: { players?: number; isHost?: boolean; seed?: number } = {}): SimHarness {
  _clearEnemyStatsCache();
  const h = simWith(createCombatSystem, { seed: opts.seed ?? 4242, players: opts.players ?? 1, isHost: opts.isHost ?? true });
  h.store.txn('test:place', (s) => {
    for (const p of Object.values(s.players)) {
      p.x = CENTRE.x;
      p.y = CENTRE.y;
      p.facing = 'down';
    }
  });
  return h;
}

let enemyCounter = 0;

function addEnemy(h: SimHarness, def: EnemyId, x: number, y: number, hp?: number): EnemyEntity {
  const id = asEntityId(`test:e${++enemyCounter}`);
  const e: EnemyEntity = {
    id,
    def,
    x,
    y,
    vx: 0,
    vy: 0,
    hp: hp ?? ENEMIES[def].hp,
    land: asLandIndex(24),
    ai: 'idle',
    target: null,
    nextAttackAt: asTick(0),
    phase: 0,
    fromWave: 0,
  };
  h.store.txn('test:addEnemy', (s) => {
    s.world.enemies[id] = e;
  });
  return e;
}

function buff(h: SimHarness, mods: Modifier[], who: PlayerId = P1): void {
  h.store.txn('test:buff', (s) => {
    s.players[who]?.buffs.push({ tag: 'shrine', mods, expiresAt: asTick(1_000_000), source: 'test' });
  });
}

function attack(h: SimHarness, over: Partial<AttackCmd> = {}): AttackCmd {
  return {
    t: 'Attack',
    seq: ++seq,
    atTick: h.state.world.tick,
    facing: 'down',
    hits: [],
    ...over,
  };
}

const RESPAWN: RespawnCmd = { t: 'Respawn' };

function moveEnemy(h: SimHarness, e: EnemyEntity, x: number, y: number): void {
  h.store.txn('test:moveEnemy', () => {
    e.x = x;
    e.y = y;
  });
}

// ---------------------------------------------------------------------------
// Melee geometry
// ---------------------------------------------------------------------------

describe('CombatSystem — melee geometry', () => {
  it('hits an enemy inside the swing arc', () => {
    const h = sim();
    const e = addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 18);
    h.do(attack(h));
    expect(h.emitted('EnemyDamaged')).toHaveLength(1);
    expect(e.hp).toBeLessThan(ENEMIES.larva.hp);
  });

  it('emits Attacked even when nothing is in reach', () => {
    const h = sim();
    h.do(attack(h));
    expect(h.emitted('Attacked')).toHaveLength(1);
    expect(h.emitted('EnemyDamaged')).toHaveLength(0);
  });

  it('misses an enemy outside the arc but inside the range', () => {
    const h = sim();
    addEnemy(h, 'larva', CENTRE.x + 18, CENTRE.y);
    h.do(attack(h));
    expect(h.emitted('EnemyDamaged')).toHaveLength(0);
  });

  it('misses an enemy in front but out of range', () => {
    const h = sim();
    addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 120);
    h.do(attack(h));
    expect(h.emitted('EnemyDamaged')).toHaveLength(0);
  });

  it('respects facing: the same enemy is hit facing up, missed facing down', () => {
    const above = (facing: Dir): number => {
      const h = sim();
      addEnemy(h, 'larva', CENTRE.x, CENTRE.y - 18);
      h.do(attack(h, { facing }));
      return h.emitted('EnemyDamaged').length;
    };
    expect(above('up')).toBe(1);
    expect(above('down')).toBe(0);
  });

  it('hits every enemy in the arc with one swing', () => {
    const h = sim();
    addEnemy(h, 'larva', CENTRE.x - 6, CENTRE.y + 16);
    addEnemy(h, 'larva', CENTRE.x + 6, CENTRE.y + 16);
    h.do(attack(h));
    expect(h.emitted('EnemyDamaged')).toHaveLength(2);
  });

  it('never damages the same enemy twice within one swing', () => {
    const h = sim();
    const e = addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 18);
    // The enemy is both found by the host's own query and named by the client.
    h.do(attack(h, { hits: [e.id] }));
    expect(h.emitted('EnemyDamaged')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Gating
// ---------------------------------------------------------------------------

describe('CombatSystem — gating', () => {
  it('rejects a second swing inside the cooldown', () => {
    const h = sim();
    addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 18);
    h.send(attack(h)).send(attack(h)).tick(1);
    const rejects = h.rejections();
    expect(rejects).toHaveLength(1);
    expect(rejects[0]?.reason).toBe('onCooldown');
  });

  it('allows a swing once the cooldown has elapsed', () => {
    const h = sim();
    addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 18);
    h.do(attack(h));
    h.tick(BALANCE.combat.attackCooldownTicks);
    h.do(attack(h));
    expect(h.rejections()).toHaveLength(0);
  });

  it('rejects a swing with no energy', () => {
    const h = sim();
    h.store.txn('test:drain', (s) => {
      const p = s.players[P1];
      if (p !== undefined) p.energy = 0;
    });
    h.do(attack(h));
    expect(h.rejections()[0]?.reason).toBe('insufficientEnergy');
  });

  it('spends the weapon energy cost on a swing', () => {
    const h = sim();
    const before = h.state.players[P1]?.energy ?? 0;
    h.do(attack(h));
    expect(h.state.players[P1]?.energy).toBe(before - 2);
  });

  it('rejects a swing while dead', () => {
    const h = sim();
    h.store.txn('test:kill', (s) => {
      const p = s.players[P1];
      if (p !== undefined) p.health = 0;
    });
    h.send(attack(h)).tick(1);
    expect(h.rejections().some((r) => r.reason === 'wrongState')).toBe(true);
  });

  it('rejects a swing from an unknown player', () => {
    const h = sim();
    h.send(attack(h), asPlayerId('ghost')).tick(1);
    expect(h.rejections()[0]?.reason).toBe('notFound');
  });

  it('does not resolve damage on a client, but still animates and cools down', () => {
    const h = sim({ isHost: false });
    const e = addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 18);
    h.do(attack(h));
    expect(h.emitted('Attacked')).toHaveLength(1);
    expect(h.emitted('EnemyDamaged')).toHaveLength(0);
    expect(e.hp).toBe(ENEMIES.larva.hp);
  });
});

// ---------------------------------------------------------------------------
// Damage, crits, knockback, i-frames
// ---------------------------------------------------------------------------

describe('CombatSystem — damage application', () => {
  it('applies critDamage and flags the event so the view can render it', () => {
    const h = sim();
    buff(h, [
      { stat: 'critChance', op: 'set', value: 1 },
      { stat: 'critDamage', op: 'set', value: 3 },
    ]);
    // Ice, so a physical sword is neither strong nor resisted and the crit
    // multiplier is the only thing moving the number.
    addEnemy(h, 'ice_bat', CENTRE.x, CENTRE.y + 18);
    h.do(attack(h));
    const ev = h.last('EnemyDamaged');
    expect(ev?.crit).toBe(true);
    // sword_basic damage 5, no flat attack damage, x3 crit.
    expect(ev?.amount).toBe(15);
  });

  it('reports a non-crit as a non-crit', () => {
    const h = sim();
    buff(h, [{ stat: 'critChance', op: 'set', value: 0 }]);
    addEnemy(h, 'ice_bat', CENTRE.x, CENTRE.y + 18);
    h.do(attack(h));
    expect(h.last('EnemyDamaged')?.crit).toBe(false);
    expect(h.last('EnemyDamaged')?.amount).toBe(5);
  });

  it('honours the target element multiplier', () => {
    const h = sim();
    buff(h, [{ stat: 'critChance', op: 'set', value: 0 }]);
    // An element hitting itself is resisted, so a physical sword only does half
    // to a physical larva: 5 -> 2.5 -> 3.
    addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 18);
    h.do(attack(h));
    expect(h.last('EnemyDamaged')?.amount).toBe(3);
    // Neutral against a non-physical target, for contrast.
    const other = sim();
    buff(other, [{ stat: 'critChance', op: 'set', value: 0 }]);
    addEnemy(other, 'ice_bat', CENTRE.x, CENTRE.y + 18);
    other.do(attack(other));
    expect(other.last('EnemyDamaged')?.amount).toBe(5);
  });

  it('applies knockback away from the attacker', () => {
    const h = sim();
    const e = addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 18);
    h.do(attack(h));
    expect(e.vy).toBeGreaterThan(0);
    expect(Math.abs(e.vx)).toBeLessThan(1e-6);
    expect(e.ai).toBe('stunned');
  });

  it('i-frames prevent a second melee hit inside the window', () => {
    const h = sim();
    addEnemy(h, 'slime', CENTRE.x, CENTRE.y + 18, 500);
    h.do(attack(h));
    // Cooldown is shorter than the invulnerability window, so the next legal
    // swing lands while the enemy is still recovering.
    h.tick(BALANCE.combat.attackCooldownTicks);
    h.do(attack(h));
    expect(h.emitted('EnemyDamaged')).toHaveLength(1);
  });

  it('allows a hit once the i-frames have expired', () => {
    const h = sim();
    addEnemy(h, 'slime', CENTRE.x, CENTRE.y + 18, 500);
    h.do(attack(h));
    h.tick(BALANCE.combat.invulnerableTicks);
    h.do(attack(h));
    expect(h.emitted('EnemyDamaged')).toHaveLength(2);
  });

  it('never reduces a hit below one point', () => {
    const h = sim();
    buff(h, [
      { stat: 'critChance', op: 'set', value: 0 },
      { stat: 'attackDamage', op: 'set', value: -100 },
    ]);
    addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 18);
    h.do(attack(h));
    expect(h.last('EnemyDamaged')?.amount).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Kills, loot and attribution
// ---------------------------------------------------------------------------

describe('CombatSystem — kills', () => {
  it('kills, removes the enemy, spawns drops and emits EnemyKilled', () => {
    const h = sim();
    const e = addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 18, 1);
    h.do(attack(h));
    expect(h.state.world.enemies[e.id]).toBeUndefined();
    expect(h.emitted('EnemyKilled')).toHaveLength(1);
    expect(Object.keys(h.state.world.drops).length).toBeGreaterThan(0);
  });

  it('awards XP to the killer, not to the local player', () => {
    const h = sim({ players: 2 });
    addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 18, 1);
    h.do(attack(h), P2);
    expect(h.state.players[P2]?.xp).toBe(ENEMIES.larva.xp);
    expect(h.state.players[P1]?.xp).toBe(0);
    expect(h.last('XpGained')?.player).toBe(P2);
  });

  it('increments enemiesKilled on the killer only', () => {
    const h = sim({ players: 2 });
    addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 18, 1);
    h.do(attack(h), P2);
    expect(h.state.players[P2]?.stats.enemiesKilled).toBe(1);
    expect(h.state.players[P1]?.stats.enemiesKilled).toBe(0);
  });

  it('increments bossesKilled for a boss', () => {
    const h = sim();
    addEnemy(h, 'slime_king', CENTRE.x, CENTRE.y + 18, 1);
    h.do(attack(h));
    expect(h.state.players[P1]?.stats.bossesKilled).toBe(1);
    expect(h.state.players[P1]?.stats.enemiesKilled).toBe(1);
  });

  it('spawns a boss guaranteed reward pile', () => {
    const h = sim();
    addEnemy(h, 'slime_king', CENTRE.x, CENTRE.y + 18, 1);
    h.do(attack(h));
    const items = Object.values(h.state.world.drops).map((d) => d.item);
    expect(items).toContain('legendary_gem');
    expect(items).toContain('pickaxe_slimy');
  });

  it('scales coin drops by enemyCoinDrop', () => {
    const zero = sim();
    buff(zero, [{ stat: 'enemyCoinDrop', op: 'set', value: 0 }]);
    addEnemy(zero, 'larva', CENTRE.x, CENTRE.y + 18, 1);
    zero.do(attack(zero));
    expect(zero.state.players[P1]?.coins).toBe(0);

    const triple = sim();
    buff(triple, [{ stat: 'enemyCoinDrop', op: 'set', value: 3 }]);
    addEnemy(triple, 'larva', CENTRE.x, CENTRE.y + 18, 1);
    triple.do(attack(triple));
    const coins = triple.state.players[P1]?.coins ?? 0;
    // larva coinDrop is [1, 3].
    expect(coins).toBeGreaterThanOrEqual(3);
    expect(coins).toBeLessThanOrEqual(9);
    expect(triple.state.players[P1]?.stats.coinsEarned).toBe(coins);
  });

  it('suppresses drops entirely at enemyDropRate 0', () => {
    const h = sim();
    buff(h, [{ stat: 'enemyDropRate', op: 'set', value: 0 }]);
    addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 18, 1);
    h.do(attack(h));
    expect(Object.keys(h.state.world.drops)).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Lag compensation
// ---------------------------------------------------------------------------

describe('CombatSystem — lag compensation', () => {
  /** Sets up an enemy that WAS in reach and has since stepped out of it. */
  function movedAway(warmup: number): { h: SimHarness; e: EnemyEntity } {
    const h = sim();
    const e = addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 18, 500);
    h.tick(warmup);
    // 48px away: out of the 34px reach threshold, well inside the rewind slack,
    // so the enemy is still offered as a candidate at its live position.
    moveEnemy(h, e, CENTRE.x, CENTRE.y + 48);
    // One more tick so the new position is itself recorded — otherwise the
    // newest snapshot still shows the enemy in reach and every swing would hit.
    h.tick(1);
    h.clearEvents();
    return { h, e };
  }

  it('a swing at a position the host has already left MISSES without rewind', () => {
    const { h } = movedAway(5);
    h.do(attack(h)); // atTick = now, so no rewind applies
    expect(h.emitted('EnemyDamaged')).toHaveLength(0);
  });

  it('the same swing HITS when atTick is inside the compensation window', () => {
    const { h } = movedAway(5);
    // Two ticks back is still inside the 5-tick window, and is a tick at which
    // the enemy was standing in the arc.
    const atTick = asTick(h.state.world.tick - 2);
    h.do(attack(h, { atTick }));
    expect(h.emitted('EnemyDamaged')).toHaveLength(1);
  });

  it('the same swing MISSES when atTick is beyond lagCompensationTicks', () => {
    const { h } = movedAway(5);
    const stale = asTick(h.state.world.tick - 2);
    // Let the window slide past the moment the enemy was still in reach.
    h.tick(BALANCE.combat.lagCompensationTicks + 3);
    h.clearEvents();
    h.do(attack(h, { atTick: stale }));
    expect(h.emitted('EnemyDamaged')).toHaveLength(0);
  });

  it('clamps a future atTick down to now rather than trusting it', () => {
    const { h } = movedAway(5);
    h.do(attack(h, { atTick: asTick(h.state.world.tick + 1000) }));
    expect(h.emitted('EnemyDamaged')).toHaveLength(0);
  });

  it('ignores a forged hits entry naming a far-away enemy', () => {
    const h = sim();
    const far = addEnemy(h, 'slime_king', CENTRE.x + 900, CENTRE.y + 900, 5000);
    h.tick(3);
    h.do(attack(h, { hits: [far.id] }));
    expect(h.emitted('EnemyDamaged')).toHaveLength(0);
    expect(far.hp).toBe(5000);
  });

  it('ignores a hits entry naming an enemy that no longer exists', () => {
    const h = sim();
    h.do(attack(h, { hits: [asEntityId('p9:404') as EntityId] }));
    expect(h.emitted('EnemyDamaged')).toHaveLength(0);
    expect(h.rejections()).toHaveLength(0);
  });

  it('accepts a hits entry the host can independently justify', () => {
    const h = sim();
    const e = addEnemy(h, 'larva', CENTRE.x, CENTRE.y + 18, 500);
    h.tick(3);
    h.do(attack(h, { hits: [e.id] }));
    expect(h.emitted('EnemyDamaged')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Boss phases
// ---------------------------------------------------------------------------

describe('CombatSystem — boss phases', () => {
  it('fires each phase once, in order, as health falls', () => {
    const h = sim();
    buff(h, [
      { stat: 'critChance', op: 'set', value: 0 },
      { stat: 'attackDamage', op: 'set', value: 200 },
    ]);
    // slime_king is physical, so a physical sword is resisted: (5 + 200) / 2 = 103.
    const boss = addEnemy(h, 'slime_king', CENTRE.x, CENTRE.y + 18, 560);
    h.do(attack(h)); // 457 / 900 = 0.508 -> crosses 0.6 only
    expect(h.emitted('BossPhaseChanged').map((e) => e.phase)).toEqual([1]);

    h.store.txn('test:wear', () => {
      boss.hp = 240; // 0.267, still above the 0.25 threshold
    });
    h.tick(BALANCE.combat.invulnerableTicks);
    h.do(attack(h)); // 137 / 900 = 0.152 -> crosses 0.25
    expect(h.emitted('BossPhaseChanged').map((e) => e.phase)).toEqual([1, 2]);
    expect(boss.phase).toBe(2);
  });

  it('fires BOTH phases, in order, when one hit crosses two thresholds', () => {
    const h = sim();
    buff(h, [
      { stat: 'critChance', op: 'set', value: 0 },
      { stat: 'attackDamage', op: 'set', value: 700 },
    ]);
    const boss = addEnemy(h, 'slime_king', CENTRE.x, CENTRE.y + 18, 560);
    // 353 damage -> 207 / 900 = 0.23, past both 0.6 and 0.25 in one blow.
    h.do(attack(h));
    expect(boss.hp).toBeGreaterThan(0);
    expect(h.emitted('BossPhaseChanged').map((e) => e.phase)).toEqual([1, 2]);
    expect(boss.phase).toBe(2);
  });

  it('summons every skipped phase wave, not just the last', () => {
    const h = sim();
    buff(h, [
      { stat: 'critChance', op: 'set', value: 0 },
      { stat: 'attackDamage', op: 'set', value: 700 },
    ]);
    addEnemy(h, 'slime_king', CENTRE.x, CENTRE.y + 18, 560);
    h.do(attack(h));
    const defs = Object.values(h.state.world.enemies).map((e) => e.def);
    // phase 1 summons 3 slimes, phase 2 summons 5 larva.
    expect(defs.filter((d) => d === 'slime')).toHaveLength(3);
    expect(defs.filter((d) => d === 'larva')).toHaveLength(5);
  });

  it('does not escalate a boss that the hit killed', () => {
    const h = sim();
    buff(h, [{ stat: 'attackDamage', op: 'set', value: 5000 }]);
    addEnemy(h, 'slime_king', CENTRE.x, CENTRE.y + 18, 560);
    h.do(attack(h));
    expect(h.emitted('BossPhaseChanged')).toHaveLength(0);
    expect(h.emitted('EnemyKilled')).toHaveLength(1);
  });

  it('never re-fires a phase after the boss is healed above the threshold', () => {
    const h = sim();
    buff(h, [
      { stat: 'critChance', op: 'set', value: 0 },
      { stat: 'attackDamage', op: 'set', value: 200 },
    ]);
    const boss = addEnemy(h, 'slime_king', CENTRE.x, CENTRE.y + 18, 560);
    h.do(attack(h));
    h.store.txn('test:heal', () => {
      boss.hp = 890;
    });
    h.tick(BALANCE.combat.invulnerableTicks);
    h.do(attack(h));
    expect(h.emitted('BossPhaseChanged').map((e) => e.phase)).toEqual([1]);
    expect(boss.phase).toBe(1);
  });

  it('applies phase mods through enemyStats: phase 2 damage reduction bites', () => {
    const h = sim();
    buff(h, [{ stat: 'critChance', op: 'set', value: 0 }]);
    const boss = addEnemy(h, 'skeleton_king', CENTRE.x, CENTRE.y + 18, 1600);
    h.do(attack(h));
    const full = h.last('EnemyDamaged')?.amount ?? 0;
    h.store.txn('test:phase', () => {
      boss.phase = 2; // +0.2 damageReduction
    });
    h.tick(BALANCE.combat.invulnerableTicks);
    h.do(attack(h));
    const reduced = h.last('EnemyDamaged')?.amount ?? 0;
    expect(reduced).toBeLessThan(full);
  });
});

// ---------------------------------------------------------------------------
// Rods
// ---------------------------------------------------------------------------

describe('CombatSystem — UseRod', () => {
  function equipRod(h: SimHarness, rod: 'rod_thunder' | 'rod_necro'): void {
    h.store.txn('test:equip', (s) => {
      const p = s.players[P1];
      if (p !== undefined) p.gear.weapon = rod;
    });
  }

  const rod = (_h: SimHarness, tx: number, ty: number): UseRodCmd => ({ t: 'UseRod', seq: ++seq, tx, ty });

  it('rejects UseRod without a rod equipped', () => {
    const h = sim();
    h.do(rod(h, 42, 44));
    expect(h.rejections()[0]?.reason).toBe('notPermitted');
  });

  it('blasts every enemy around the target tile', () => {
    const h = sim();
    equipRod(h, 'rod_thunder');
    const tx = Math.floor(CENTRE.x / 16);
    const ty = Math.floor(CENTRE.y / 16) + 2;
    addEnemy(h, 'larva', (tx + 0.5) * 16, (ty + 0.5) * 16, 500);
    addEnemy(h, 'larva', (tx + 0.5) * 16 + 10, (ty + 0.5) * 16, 500);
    h.do(rod(h, tx, ty));
    expect(h.emitted('EnemyDamaged')).toHaveLength(2);
  });

  it('rejects a rod cast beyond its reach', () => {
    const h = sim();
    equipRod(h, 'rod_thunder');
    h.do(rod(h, Math.floor(CENTRE.x / 16) + 40, Math.floor(CENTRE.y / 16)));
    expect(h.rejections()[0]?.reason).toBe('outOfRange');
  });

  it('a projectile rod launches a projectile instead of blasting', () => {
    const h = sim();
    equipRod(h, 'rod_necro');
    const tx = Math.floor(CENTRE.x / 16);
    const ty = Math.floor(CENTRE.y / 16) + 2;
    addEnemy(h, 'larva', (tx + 0.5) * 16, (ty + 0.5) * 16, 500);
    h.do(rod(h, tx, ty));
    expect(Object.keys(h.state.world.projectiles)).toHaveLength(1);
    expect(h.emitted('EnemyDamaged')).toHaveLength(0);
  });

  it('rejects a malformed target tile', () => {
    const h = sim();
    equipRod(h, 'rod_thunder');
    h.do({ t: 'UseRod', seq: ++seq, tx: Number.NaN, ty: 0 });
    expect(h.rejections()[0]?.reason).toBe('malformed');
  });
});

// ---------------------------------------------------------------------------
// Death and respawn
// ---------------------------------------------------------------------------

describe('CombatSystem — death and respawn', () => {
  function die(h: SimHarness): void {
    h.store.txn('test:zero', (s) => {
      const p = s.players[P1];
      if (p !== undefined) p.health = 0;
    });
    h.tick(1);
  }

  it('loses the configured fraction of carried resources', () => {
    const h = sim();
    h.giveItem('wood', 10);
    die(h);
    expect(h.countItem('wood')).toBe(10 - Math.floor(10 * BALANCE.player.deathLossFraction));
    expect(h.last('PlayerDied')?.itemsLost).toBe(5);
  });

  it('loses carried coins but NEVER banked coins', () => {
    const h = sim();
    h.store.txn('test:wealth', (s) => {
      const p = s.players[P1];
      if (p !== undefined) {
        p.coins = 100;
        p.banked = 250;
      }
    });
    die(h);
    expect(h.state.players[P1]?.coins).toBe(50);
    expect(h.state.players[P1]?.banked).toBe(250);
  });

  it('does not take tools or weapons', () => {
    const h = sim();
    h.giveItem('sword_void', 1);
    die(h);
    expect(h.countItem('sword_void')).toBe(1);
  });

  it('emits PlayerDied once and counts the death', () => {
    const h = sim();
    die(h);
    h.tick(3);
    expect(h.emitted('PlayerDied')).toHaveLength(1);
    expect(h.state.players[P1]?.stats.deaths).toBe(1);
  });

  it('refuses Respawn before respawnTicks have elapsed', () => {
    const h = sim();
    die(h);
    h.do(RESPAWN);
    expect(h.rejections()[0]?.reason).toBe('onCooldown');
  });

  it('refuses Respawn while alive', () => {
    const h = sim();
    h.do(RESPAWN);
    expect(h.rejections()[0]?.reason).toBe('wrongState');
  });

  it('restores position and health at the world centre', () => {
    const h = sim();
    h.store.txn('test:wander', (s) => {
      const p = s.players[P1];
      if (p !== undefined) {
        p.x = 40;
        p.y = 40;
      }
    });
    die(h);
    h.tick(BALANCE.player.respawnTicks);
    h.do(RESPAWN);
    const p = h.state.players[P1];
    expect(p?.x).toBe(CENTRE.x);
    expect(p?.y).toBe(CENTRE.y);
    expect(p?.health).toBe(100);
    expect(h.emitted('PlayerRespawned')).toHaveLength(1);
  });

  it('grants respawn invulnerability so a nest cannot re-kill instantly', () => {
    const h = sim();
    die(h);
    h.tick(BALANCE.player.respawnTicks);
    h.do(RESPAWN);
    const p = h.state.players[P1];
    expect(p?.cooldowns['iframe']).toBeGreaterThan(h.state.world.tick);
  });
});

// ---------------------------------------------------------------------------
// Determinism
// ---------------------------------------------------------------------------

describe('CombatSystem — determinism', () => {
  function run(seed: number): string {
    const h = sim({ seed });
    for (let i = 0; i < 6; i++) {
      addEnemy(h, 'larva', CENTRE.x + (i % 3) * 6 - 6, CENTRE.y + 14 + i, 6);
      addEnemy(h, 'slime', CENTRE.x + 4, CENTRE.y + 20, 8);
    }
    for (let t = 0; t < 20; t++) {
      h.send(attack(h));
      h.tick(BALANCE.combat.attackCooldownTicks);
    }
    const out = JSON.stringify({ world: h.state.world, players: h.state.players });
    h.destroy();
    return out;
  }

  it('produces identical state from an identical seed and command stream', () => {
    enemyCounter = 0;
    const a = run(99);
    enemyCounter = 0;
    const b = run(99);
    expect(a).toBe(b);
  });

  it('produces different loot from a different seed', () => {
    enemyCounter = 0;
    const a = run(1);
    enemyCounter = 0;
    const b = run(2);
    expect(a).not.toBe(b);
  });

  it('leaves no NaN in state after a long exchange', () => {
    const h = sim();
    for (let i = 0; i < 8; i++) addEnemy(h, 'slime', CENTRE.x, CENTRE.y + 16 + i, 400);
    for (let t = 0; t < 30; t++) {
      h.send(attack(h));
      h.tick(BALANCE.combat.attackCooldownTicks);
    }
    h.assertNoNaN();
    h.assertSettled();
  });
});
