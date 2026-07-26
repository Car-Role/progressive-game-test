import { describe, expect, it } from 'vitest';
import { asPlayerId, asPlayerNum, asTick } from '../core/types';
import type { PersistentState } from '../state/GameState';
import type {
  NetMessage,
  NetMessageKind,
  StatePatch,
  _NetMessageIsJson,
  _StatePatchIsJson,
} from './protocol';
import {
  MAX_MESSAGE_BYTES,
  NET_MESSAGE_KINDS,
  PROTOCOL_VERSION,
  SYNC_RATES,
  isNetMessage,
  isOversized,
  isPatchRemove,
  messageSize,
} from './protocol';

const PID = asPlayerId('p:alice');
const NUM = asPlayerNum(1);
const T = asTick(120);

/** Snapshot payload shape only — the state module owns building a real one. */
const emptyState = { world: {}, players: {} } as unknown as PersistentState;

/** One instance of every kind. The `Record` type is what makes it exhaustive. */
const SAMPLES: { [K in NetMessageKind]: Extract<NetMessage, { m: K }> } = {
  Hello: { m: 'Hello', version: PROTOCOL_VERSION, name: 'Alice', avatar: 3, reconnectToken: 'tok' },
  Welcome: {
    m: 'Welcome',
    version: PROTOCOL_VERSION,
    playerId: PID,
    playerNum: NUM,
    epoch: 0,
    worldSeed: 12345,
    reconnectToken: 'fresh',
  },
  Rejected: { m: 'Rejected', version: PROTOCOL_VERSION, reason: 'roomFull' },
  PeerList: {
    m: 'PeerList',
    peers: [{ playerId: PID, playerNum: NUM, name: 'Alice', avatar: 3, connected: true }],
  },
  Bye: { m: 'Bye', playerId: PID, holdSeat: true },
  Cmd: { m: 'Cmd', cmd: { cmd: { t: 'SortInventory' }, by: PID, at: T } },
  CmdBatch: {
    m: 'CmdBatch',
    cmds: [
      { cmd: { t: 'Move', seq: 1, dx: 1, dy: 0, facing: 'right', dt: 16 }, by: PID, at: T },
      { cmd: { t: 'Dash', seq: 2, facing: 'right' }, by: PID, at: T },
    ],
  },
  Ack: { m: 'Ack', tick: T, seqs: { 'p:alice': 42 } },
  Events: { m: 'Events', tick: T, events: [{ e: 'DayBroke', day: 4 }] },
  Delta: {
    m: 'Delta',
    tick: T,
    baseTick: asTick(119),
    patch: [{ path: ['players', 'p:alice', 'coins'], value: 100 }],
  },
  Snapshot: { m: 'Snapshot', tick: T, epoch: 2, state: emptyState, reason: 'migration' },
  ResyncRequest: { m: 'ResyncRequest', haveTick: asTick(110) },
  SnapshotOffer: { m: 'SnapshotOffer', epoch: 2, tick: T, state: emptyState },
  ClaimHost: { m: 'ClaimHost', epoch: 3, playerNum: asPlayerNum(2), lastSnapshotTick: T },
  ClaimAck: { m: 'ClaimAck', epoch: 3, playerNum: NUM, accept: true },
  Ping: { m: 'Ping', t: 1_700_000_000_000 },
  Pong: { m: 'Pong', t: 1_700_000_000_000, tick: T },
  Chat: { m: 'Chat', from: PID, text: 'hi', at: 1_700_000_000_000 },
};

const ALL = Object.values(SAMPLES) as NetMessage[];

describe('NetMessage JSON round-trip', () => {
  for (const msg of ALL) {
    it(`${msg.m} survives JSON.parse(JSON.stringify(m))`, () => {
      expect(JSON.parse(JSON.stringify(msg))).toEqual(msg);
    });
  }

  it('covers every declared kind', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...NET_MESSAGE_KINDS].sort());
  });
});

describe('AssertJson proofs', () => {
  it('are declared for the union and the patch representation', () => {
    // These aliases only need to resolve; the runtime guarantee is the
    // round-trip suite above. See the note on `_NetMessageIsJson`.
    const proofs: [_NetMessageIsJson | null, _StatePatchIsJson | null] = [null, null];
    expect(proofs).toHaveLength(2);
  });
});

describe('isNetMessage', () => {
  it('accepts every valid kind', () => {
    for (const msg of ALL) expect(isNetMessage(msg)).toBe(true);
  });

  it.each<[string, unknown]>([
    ['null', null],
    ['undefined', undefined],
    ['a number', 42],
    ['a string', 'str'],
    ['an object with no discriminant', {}],
    ['an unknown discriminant', { m: 'nope' }],
    ['an array', []],
    ['an array of valid messages', [SAMPLES.Ping]],
    ['a non-string discriminant', { m: 7 }],
  ])('rejects %s', (_label, value) => {
    expect(isNetMessage(value)).toBe(false);
  });

  it('does not deep-validate — a known kind with a broken body passes', () => {
    // Documented behaviour: field validation is the host's job at the command
    // layer, where a rejection can carry a RejectReason.
    expect(isNetMessage({ m: 'Cmd' })).toBe(true);
  });
});

describe('messageSize', () => {
  it('is monotonic in payload size', () => {
    const short = messageSize({ m: 'Chat', from: PID, text: 'a', at: 0 });
    const mid = messageSize({ m: 'Chat', from: PID, text: 'a'.repeat(100), at: 0 });
    const long = messageSize({ m: 'Chat', from: PID, text: 'a'.repeat(10_000), at: 0 });
    expect(short).toBeLessThan(mid);
    expect(mid).toBeLessThan(long);
  });

  it('counts UTF-8 bytes, not UTF-16 code units', () => {
    const ascii = messageSize({ m: 'Chat', from: PID, text: 'aaa', at: 0 });
    const multi = messageSize({ m: 'Chat', from: PID, text: '日本語', at: 0 });
    expect(multi).toBe(ascii + 6);
  });

  it('agrees with isOversized at the MAX_MESSAGE_BYTES boundary', () => {
    const small = SAMPLES.Ping;
    expect(messageSize(small)).toBeLessThan(MAX_MESSAGE_BYTES);
    expect(isOversized(small)).toBe(false);
    const huge: NetMessage = { m: 'Chat', from: PID, text: 'x'.repeat(MAX_MESSAGE_BYTES), at: 0 };
    expect(isOversized(huge)).toBe(true);
  });
});

describe('StatePatch', () => {
  it('round-trips set and remove ops and keeps them distinguishable', () => {
    const patch: StatePatch = [
      { path: ['world', 'tick'], value: 500 },
      { path: ['players', 'p:alice', 'inventory', 0], value: { id: 'wood', n: 3 } },
      { path: ['world', 'nodes', 'p1:9'], remove: true },
    ];
    const back = JSON.parse(JSON.stringify(patch)) as StatePatch;
    expect(back).toEqual(patch);
    expect(back.map(isPatchRemove)).toEqual([false, false, true]);
  });

  it('addresses array elements with numeric path segments', () => {
    const op = { path: ['players', 'p:alice', 'hotbar', 2], value: null };
    const back = JSON.parse(JSON.stringify(op)) as typeof op;
    expect(back.path[3]).toBe(2);
  });
});

describe('constants', () => {
  it('orders the sync tiers from most to least frequent', () => {
    expect(SYNC_RATES.position).toBeLessThan(SYNC_RATES.enemy);
    expect(SYNC_RATES.enemy).toBeLessThan(SYNC_RATES.structure);
    expect(SYNC_RATES.structure).toBeLessThan(SYNC_RATES.fullState);
    expect(SYNC_RATES.fullState).toBeLessThan(SYNC_RATES.snapshotOffer);
  });

  it('freezes SYNC_RATES so a system cannot retune the mesh at runtime', () => {
    expect(Object.isFrozen(SYNC_RATES)).toBe(true);
  });

  it('has a positive integer PROTOCOL_VERSION', () => {
    expect(Number.isInteger(PROTOCOL_VERSION)).toBe(true);
    expect(PROTOCOL_VERSION).toBeGreaterThan(0);
  });

  it('lists kinds without duplicates', () => {
    expect(new Set(NET_MESSAGE_KINDS).size).toBe(NET_MESSAGE_KINDS.length);
  });
});
