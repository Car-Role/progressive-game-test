/**
 * Player-facing selectors. Pure functions of GameState.
 *
 * Panels read these and dispatch Commands; they never import a system. That
 * boundary is what lets a panel be written by an agent who has never seen the
 * system behind it, and it is enforced by eslint rather than by convention.
 *
 * Everything here must stay pure and allocation-light: `UiRoot` re-evaluates
 * every visible panel's selectors on any state change.
 */

import type { GameState } from '../GameState';
import type { InventorySlot, PlayerState } from '../PlayerState';
import type { ItemId, GearSlot, SkillId, StatCounterId } from '../../data/ids';
import type { PlayerId, Tick } from '../../core/types';
import { BASE_INVENTORY_SLOTS } from '../createState';
import { BALANCE } from '../../data/balance';
import { TOTAL_SKILL_POINTS } from '../../data/ids/skills';

export const player = (s: GameState, id?: PlayerId): PlayerState | undefined =>
  s.players[id ?? s.runtime.localId];

/** The local player, or throw — there is no valid running state without one. */
export function me(s: GameState): PlayerState {
  const p = s.players[s.runtime.localId];
  if (p === undefined) throw new Error(`Local player missing: ${s.runtime.localId}`);
  return p;
}

// ---------------------------------------------------------------------------
// Vitals
// ---------------------------------------------------------------------------

/**
 * Fractions rather than raw values, because that is what every bar needs and it
 * keeps the max-health calculation (which involves modifiers) in one place.
 */
export interface Vitals {
  health: number;
  maxHealth: number;
  healthFrac: number;
  energy: number;
  maxEnergy: number;
  energyFrac: number;
}

export function vitals(s: GameState, maxHealth: number, maxEnergy: number, id?: PlayerId): Vitals {
  const p = player(s, id);
  if (p === undefined) {
    return { health: 0, maxHealth: 1, healthFrac: 0, energy: 0, maxEnergy: 1, energyFrac: 0 };
  }
  const mh = Math.max(1, maxHealth);
  const men = Math.max(1, maxEnergy);
  return {
    health: p.health,
    maxHealth: mh,
    healthFrac: p.health / mh,
    energy: p.energy,
    maxEnergy: men,
    energyFrac: p.energy / men,
  };
}

// ---------------------------------------------------------------------------
// Progression
// ---------------------------------------------------------------------------

/**
 * XP needed to advance FROM `level` to the next.
 *
 * Soft-capped: past `linearAfter` the requirement grows linearly rather than
 * exponentially. Runaway late-game requirements are the single most cited
 * reason players abandoned the game this one succeeds, so the cap is a design
 * commitment, not a tuning detail.
 */
export function xpForLevel(level: number): number {
  const { base, exponent, flatPerLevel, linearAfter } = BALANCE.xp;
  if (level <= 0) return 0;
  if (level <= linearAfter) {
    return Math.round(base * Math.pow(level, exponent) + flatPerLevel * level);
  }
  const atCap = Math.round(base * Math.pow(linearAfter, exponent) + flatPerLevel * linearAfter);
  const slope = Math.round(base * exponent * Math.pow(linearAfter, exponent - 1) + flatPerLevel);
  return atCap + slope * (level - linearAfter);
}

/** Cumulative XP to reach a level from zero. */
export function totalXpToReach(level: number): number {
  let sum = 0;
  for (let l = 1; l < level; l++) sum += xpForLevel(l);
  return sum;
}

export interface LevelProgress {
  level: number;
  xp: number;
  xpForNext: number;
  frac: number;
  skillPoints: number;
  /** Points spent, so the UI can show "42 / 64 skills". */
  skillsUnlocked: number;
  totalSkills: number;
}

export function levelProgress(s: GameState, id?: PlayerId): LevelProgress {
  const p = player(s, id);
  if (p === undefined) {
    return { level: 1, xp: 0, xpForNext: 1, frac: 0, skillPoints: 0, skillsUnlocked: 0, totalSkills: TOTAL_SKILL_POINTS };
  }
  const need = xpForLevel(p.level);
  return {
    level: p.level,
    xp: p.xp,
    xpForNext: need,
    frac: need <= 0 ? 1 : Math.min(1, p.xp / need),
    skillPoints: p.skillPoints,
    skillsUnlocked: p.skills.length,
    totalSkills: TOTAL_SKILL_POINTS,
  };
}

export const hasSkill = (s: GameState, skill: SkillId, id?: PlayerId): boolean =>
  player(s, id)?.skills.includes(skill) === true;

export const statCount = (s: GameState, key: StatCounterId, id?: PlayerId): number =>
  player(s, id)?.stats[key] ?? 0;

// ---------------------------------------------------------------------------
// Inventory
// ---------------------------------------------------------------------------

/** Total across all slots. Items legitimately occupy several partial stacks. */
export function itemCount(s: GameState, item: ItemId, id?: PlayerId): number {
  const p = player(s, id);
  if (p === undefined) return 0;
  let total = 0;
  for (const slot of p.inventory) {
    if (slot !== null && slot.item === item) total += slot.n;
  }
  return total;
}

/** One pass over the inventory, for callers checking many items at once (the
 *  crafting panel checks every input of every visible recipe every frame). */
export function itemCounts(s: GameState, id?: PlayerId): Partial<Record<ItemId, number>> {
  const out: Partial<Record<ItemId, number>> = {};
  const p = player(s, id);
  if (p === undefined) return out;
  for (const slot of p.inventory) {
    if (slot === null) continue;
    out[slot.item] = (out[slot.item] ?? 0) + slot.n;
  }
  return out;
}

export const hasItem = (s: GameState, item: ItemId, n = 1, id?: PlayerId): boolean =>
  itemCount(s, item, id) >= n;

export function freeSlots(s: GameState, id?: PlayerId): number {
  const p = player(s, id);
  if (p === undefined) return 0;
  let free = 0;
  for (const slot of p.inventory) {
    if (slot === null) free++;
  }
  return free;
}

export const isInventoryFull = (s: GameState, id?: PlayerId): boolean => freeSlots(s, id) === 0;

/** Inventory capacity, including the equipped backpack's bonus. */
export const inventoryCapacity = (s: GameState, bonusSlots = 0, id?: PlayerId): number =>
  (player(s, id)?.inventory.length ?? BASE_INVENTORY_SLOTS) + bonusSlots;

/** Hotbar resolved to items. Entries are inventory indices, so a moved item
 *  must not silently point at whatever now occupies that slot. */
export function hotbar(s: GameState, id?: PlayerId): (InventorySlot | null)[] {
  const p = player(s, id);
  if (p === undefined) return [];
  return p.hotbar.map((idx) => (idx === null ? null : p.inventory[idx] ?? null));
}

export const equipped = (s: GameState, slot: GearSlot, id?: PlayerId): ItemId | undefined =>
  player(s, id)?.gear[slot];

// ---------------------------------------------------------------------------
// Buffs & cooldowns
// ---------------------------------------------------------------------------

export interface BuffView {
  tag: string;
  source: string;
  remainingTicks: number;
}

export function activeBuffs(s: GameState, id?: PlayerId): BuffView[] {
  const p = player(s, id);
  if (p === undefined) return [];
  const now = s.world.tick;
  return p.buffs
    .filter((b) => b.expiresAt > now)
    .map((b) => ({ tag: b.tag, source: b.source, remainingTicks: b.expiresAt - now }));
}

export function cooldownRemaining(s: GameState, key: string, id?: PlayerId): number {
  const p = player(s, id);
  if (p === undefined) return 0;
  return Math.max(0, (p.cooldowns[key] ?? 0) - s.world.tick);
}

export const isOnCooldown = (s: GameState, key: string, id?: PlayerId): boolean =>
  cooldownRemaining(s, key, id) > 0;

// ---------------------------------------------------------------------------
// Party (co-op roster)
// ---------------------------------------------------------------------------

export interface PartyMember {
  id: PlayerId;
  num: number;
  name: string;
  avatar: number;
  connected: boolean;
  isMe: boolean;
  isHost: boolean;
  healthFrac: number;
  level: number;
  land: number;
  latencyMs: number;
}

/**
 * The roster, sorted by seat.
 *
 * Sorted rather than object order so the party list does not reshuffle when a
 * player reconnects — a list that reorders under the cursor is how a player
 * accidentally kicks or trades with the wrong person.
 */
export function party(s: GameState): PartyMember[] {
  const hostNum = Math.min(...Object.values(s.players).filter((p) => p.connected).map((p) => p.num));
  return Object.values(s.players)
    .slice()
    .sort((a, b) => a.num - b.num)
    .map((p) => ({
      id: p.id,
      num: p.num,
      name: p.name,
      avatar: p.avatar,
      connected: p.connected,
      isMe: p.id === s.runtime.localId,
      isHost: p.num === hostNum,
      healthFrac: p.maxHealthBase <= 0 ? 0 : p.health / p.maxHealthBase,
      level: p.level,
      land: p.land,
      latencyMs: Math.round(s.runtime.latency[p.id] ?? 0),
    }));
}

export const isMultiplayer = (s: GameState): boolean => Object.keys(s.players).length > 1;

export const isDead = (s: GameState, id?: PlayerId): boolean => (player(s, id)?.health ?? 1) <= 0;

/** Tick the player may next act. Used to grey out the attack affordance. */
export const nextActionAt = (s: GameState, id?: PlayerId): Tick =>
  (player(s, id)?.cooldowns['attack'] ?? 0) as Tick;
