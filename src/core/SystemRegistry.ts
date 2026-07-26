/**
 * System construction, ordering and the tick loop. INTEGRATOR-OWNED.
 *
 * No system agent edits this file. Systems export a `create(ctx)` factory and a
 * test that instantiates it directly; the integrator adds the registration and
 * decides the order. That rule is what let nine systems be written in parallel
 * without a merge conflict on a shared registration list.
 *
 * Tick order is explicit and deterministic. It is not alphabetical and not
 * insertion order — it is a dependency order, and getting it wrong produces
 * one-tick lag bugs that look like input latency. The reasoning for each
 * position is recorded inline so a future change is made deliberately.
 */

import type { System, SystemCtx, SystemFactory } from './System';
import { MAX_CATCHUP_TICKS, TICK_MS } from './System';
import type { CommandKind } from './Commands';
import type { CommandQueue } from './CommandQueue';
import type { EventBus } from './EventBus';
import type { StateStoreLike } from './System';
import { asTick } from './types';

/**
 * Canonical tick order.
 *
 * Rationale for the grouping:
 *  1. Input/prediction first, so the local player's intent is in state before
 *     anything reads a position.
 *  2. Movement next, so collision and range checks see this tick's positions.
 *  3. Player-initiated actions (harvest, build, craft, combat) before AI, so a
 *     player's swing resolves against enemies at their pre-move positions —
 *     which is what the client predicted, minimising reconciliation snap.
 *  4. AI and projectiles after, so enemies react to what just happened.
 *  5. Automation and economy late: they are staggered and latency-insensitive.
 *  6. Progression/quests/feats last, so they observe a fully settled tick.
 *  7. Persistence absolutely last, so an autosave can never capture a
 *     half-applied tick.
 */
export const TICK_ORDER: readonly string[] = [
  'InputSystem',
  'PredictionSystem',
  'MovementSystem',
  'HarvestSystem',
  'InventorySystem',
  'CraftingSystem',
  'BuildSystem',
  'CombatSystem',
  'EnemyAiSystem',
  'ProjectileSystem',
  'AutomationSystem',
  'EconomySystem',
  'PuzzleSystem',
  'TimeSystem',
  'StatusSystem',
  'SkillSystem',
  'ProgressionSystem',
  'QuestSystem',
  'NetworkSystem',
  'PersistSystem',
];

export interface RegistryDeps {
  store: StateStoreLike;
  bus: EventBus;
  queue: CommandQueue;
  ctx: SystemCtx;
}

export class SystemRegistry {
  private readonly systems: System[] = [];
  private readonly byName = new Map<string, System>();
  /** CommandKind -> the one system that handles it. */
  private readonly routes = new Map<CommandKind, System>();
  private accumulator = 0;
  private readonly profile = new Map<string, number>();

  constructor(private readonly deps: RegistryDeps) {}

  /**
   * Construct and register a system.
   *
   * Registration order is irrelevant; `finalize` sorts by TICK_ORDER. That
   * decoupling is what lets the integrator add registrations in any order as
   * parallel agents land their systems.
   */
  register(factory: SystemFactory): this {
    const sys = factory(this.deps.ctx);
    if (this.byName.has(sys.name)) {
      throw new Error(`Duplicate system name: ${sys.name}`);
    }
    this.byName.set(sys.name, sys);
    this.systems.push(sys);
    return this;
  }

  /**
   * Sort into tick order, build the command routing table, and assert the
   * invariants.
   *
   * The two assertions here are worth more than they look. A command handled by
   * two systems means one silently wins; a command handled by none means a UI
   * button does nothing with no error. Both are cheap to catch at boot and
   * miserable to debug at runtime.
   */
  finalize(): void {
    const rank = new Map(TICK_ORDER.map((n, i) => [n, i]));
    for (const s of this.systems) {
      if (!rank.has(s.name)) {
        throw new Error(`System '${s.name}' is not listed in TICK_ORDER; add it deliberately.`);
      }
    }
    this.systems.sort((a, b) => (rank.get(a.name) ?? 0) - (rank.get(b.name) ?? 0));

    for (const s of this.systems) {
      for (const kind of s.handles) {
        const existing = this.routes.get(kind);
        if (existing !== undefined) {
          throw new Error(
            `Command '${kind}' is handled by both '${existing.name}' and '${s.name}'. ` +
              `Exactly one system must own each command.`,
          );
        }
        this.routes.set(kind, s);
      }
    }

    for (const s of this.systems) s.init?.();
  }

  /** Commands declared by no system. Asserted empty by a boot-time test. */
  unhandledCommands(all: readonly CommandKind[]): CommandKind[] {
    return all.filter((k) => !this.routes.has(k));
  }

  /**
   * Advance the simulation by real elapsed time, in fixed steps.
   *
   * A fixed step is mandatory: a variable step makes the simulation
   * non-deterministic, which breaks replay, breaks the seeded-world guarantee,
   * and makes two peers drift apart even with identical inputs.
   */
  advance(realDtMs: number): number {
    if (this.deps.store.state.world.paused) return 0;
    this.accumulator += realDtMs;
    let ticks = 0;
    while (this.accumulator >= TICK_MS && ticks < MAX_CATCHUP_TICKS) {
      this.accumulator -= TICK_MS;
      this.tick();
      ticks++;
    }
    // Discard a backlog rather than simulating minutes of a backgrounded tab.
    if (this.accumulator > TICK_MS * MAX_CATCHUP_TICKS) this.accumulator = 0;
    return ticks;
  }

  /** One deterministic step. Called directly by tests and by the soak harness. */
  tick(): void {
    const { store, bus, queue } = this.deps;

    // Phase 1 — route commands. Rejections become events, never exceptions.
    for (const q of queue.drain()) {
      const sys = this.routes.get(q.cmd.t);
      if (sys?.handle === undefined) continue;
      const result = sys.handle(q.cmd, q.by);
      if (!result.ok) {
        bus.emit({ e: 'Rejected', player: q.by as never, command: q.cmd.t, reason: result.error });
      }
    }

    // Phase 2 — advance systems in dependency order.
    const tick = store.state.world.tick;
    for (const s of this.systems) {
      if (s.update === undefined) continue;
      const t0 = performance.now();
      try {
        s.update(tick, TICK_MS);
      } catch (err) {
        // One broken system must not stop the world; the rest of the tick and
        // every other peer keep running.
        console.error(`System '${s.name}' threw during update:`, err);
      }
      this.profile.set(s.name, performance.now() - t0);
    }

    // Phase 3 — advance the clock, then let listeners react to a settled tick.
    store.txn('tick', (s) => {
      s.world.tick = asTick(s.world.tick + 1);
    });
    bus.drain();
  }

  get(name: string): System | undefined {
    return this.byName.get(name);
  }

  /** Per-system update cost in ms, last tick. Read by the debug overlay. */
  get timings(): ReadonlyMap<string, number> {
    return this.profile;
  }

  get names(): readonly string[] {
    return this.systems.map((s) => s.name);
  }

  destroy(): void {
    for (const s of [...this.systems].reverse()) s.destroy?.();
    this.systems.length = 0;
    this.byName.clear();
    this.routes.clear();
  }
}
