/**
 * The command queue. FROZEN after Wave 0.
 *
 * Both the UI and the network push into this; the registry drains it once per
 * tick and routes each command to the single system that declares it. Because
 * everything funnels through one ordered queue, a tick is reproducible from its
 * command list alone — which is what makes the multiplayer convergence tests
 * and the headless 10,000-tick soak possible.
 */

import type { Command, CommandKind } from './Commands';
import { HIGH_FREQUENCY_COMMANDS } from './Commands';

export interface QueuedCommand {
  readonly cmd: Command;
  /** Player who issued it. On the host this is always the verified sender. */
  readonly by: string;
  /** Insertion order, for a stable sort. */
  readonly seq: number;
}

/** Beyond this the queue is being flooded; drop the excess and warn. */
const MAX_QUEUE = 4096;

export class CommandQueue {
  private items: QueuedCommand[] = [];
  private seq = 0;
  private dropped = 0;

  /**
   * `Move` is coalesced rather than appended.
   *
   * A client sends movement intent every frame, so at 60fps with 8 players an
   * uncoalesced queue would carry ~480 Move commands per second, most of them
   * superseded before they are read. Keeping only the latest per player per
   * tick is not an approximation — the tick applies exactly one movement step
   * regardless, so the earlier ones were never going to be used.
   */
  private readonly coalesced = new Map<string, QueuedCommand>();

  push(cmd: Command, by: string): void {
    if (this.items.length + this.coalesced.size >= MAX_QUEUE) {
      this.dropped++;
      if (this.dropped % 256 === 1) {
        console.warn(`CommandQueue full (${MAX_QUEUE}); dropped ${this.dropped} commands.`);
      }
      return;
    }
    const entry: QueuedCommand = { cmd, by, seq: this.seq++ };
    if (HIGH_FREQUENCY_COMMANDS.includes(cmd.t)) {
      this.coalesced.set(`${by}:${cmd.t}`, entry);
    } else {
      this.items.push(entry);
    }
  }

  /**
   * Take everything queued, in issue order, and reset.
   *
   * Coalesced commands are merged back in by their original sequence number so
   * a Move issued before a Harvest still resolves first — otherwise a player
   * could appear to harvest a node they had already walked away from.
   */
  drain(): QueuedCommand[] {
    if (this.coalesced.size === 0) {
      const out = this.items;
      this.items = [];
      return out;
    }
    const out = [...this.items, ...this.coalesced.values()].sort((a, b) => a.seq - b.seq);
    this.items = [];
    this.coalesced.clear();
    return out;
  }

  /** Peek without draining. Used by the network layer to batch outbound sends. */
  peek(): readonly QueuedCommand[] {
    return this.coalesced.size === 0
      ? this.items
      : [...this.items, ...this.coalesced.values()].sort((a, b) => a.seq - b.seq);
  }

  get size(): number {
    return this.items.length + this.coalesced.size;
  }

  get droppedCount(): number {
    return this.dropped;
  }

  clear(): void {
    this.items = [];
    this.coalesced.clear();
  }

  /** Discard queued commands from one player. Used on kick and on disconnect. */
  removeFrom(by: string): void {
    this.items = this.items.filter((q) => q.by !== by);
    for (const key of [...this.coalesced.keys()]) {
      if (key.startsWith(`${by}:`)) this.coalesced.delete(key);
    }
  }

  /** Whether a kind is currently queued. Used to debounce duplicate UI clicks. */
  hasKind(kind: CommandKind): boolean {
    return this.peek().some((q) => q.cmd.t === kind);
  }
}
