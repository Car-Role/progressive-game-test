import { beforeEach, describe, expect, it } from 'vitest';
import { asPlayerId } from '../core/types';
import type { NetMessage } from './protocol';
import { PROTOCOL_VERSION, messageSize } from './protocol';
import { LoopbackHub } from './LoopbackTransport';
import type { LoopbackTransport } from './LoopbackTransport';
import { OfflineTransport } from './Transport';
import type { DisconnectReason, NetworkTransport, PeerId } from './Transport';

const ping = (t: number): NetMessage => ({ m: 'Ping', t });
const chat = (text: string): NetMessage => ({
  m: 'Chat',
  from: asPlayerId('p:alice'),
  text,
  at: 0,
});

/** Collects everything a transport observes, so assertions read as history. */
interface Recorder {
  msgs: { from: PeerId; msg: NetMessage }[];
  connected: PeerId[];
  disconnected: { peer: PeerId; reason: DisconnectReason }[];
  opened: PeerId[];
}

function record(t: NetworkTransport): Recorder {
  const r: Recorder = { msgs: [], connected: [], disconnected: [], opened: [] };
  t.setHandlers({
    onMessage: (from, msg) => r.msgs.push({ from, msg }),
    onPeerConnected: (peer) => r.connected.push(peer),
    onPeerDisconnected: (peer, reason) => r.disconnected.push({ peer, reason }),
    onOpen: (self) => r.opened.push(self),
  });
  return r;
}

/** Host plus `n` clients, all open in one room, with recorders attached. */
async function mesh(
  hub: LoopbackHub,
  n: number,
): Promise<{ ts: LoopbackTransport[]; rs: Recorder[] }> {
  const ts: LoopbackTransport[] = [];
  const rs: Recorder[] = [];
  for (let i = 0; i < n; i++) {
    const t = hub.createTransport(`peer${i}`);
    rs.push(record(t));
    ts.push(t);
    if (i === 0) await t.host('ROOM');
    else await t.join('ROOM');
  }
  return { ts, rs };
}

describe('delivery timing', () => {
  it('delivers only once the latency has elapsed', async () => {
    const hub = new LoopbackHub({ latencyMs: 50 });
    const { ts, rs } = await mesh(hub, 2);
    const [a] = ts;
    const [, rb] = rs;
    a?.send('peer1', ping(1));

    hub.advance(49);
    expect(rb?.msgs).toHaveLength(0);
    hub.advance(1);
    expect(rb?.msgs).toHaveLength(1);
    expect(rb?.msgs[0]?.from).toBe('peer0');
  });

  it('advance is a no-op when nothing is pending', async () => {
    const hub = new LoopbackHub({ latencyMs: 10 });
    await mesh(hub, 2);
    hub.advance(1000);
    expect(hub.now).toBe(1000);
    expect(hub.stats.delivered).toBe(0);
  });

  it('flush ignores latency and leaves the clock alone', async () => {
    const hub = new LoopbackHub({ latencyMs: 5000 });
    const { ts, rs } = await mesh(hub, 2);
    ts[0]?.send('peer1', ping(1));
    hub.flush();
    expect(rs[1]?.msgs).toHaveLength(1);
    expect(hub.now).toBe(0);
  });

  it('delivers a reply within one round trip of advance', async () => {
    const hub = new LoopbackHub({ latencyMs: 20 });
    const { ts, rs } = await mesh(hub, 2);
    ts[1]?.setHandlers({
      onMessage: (from, msg) => {
        if (msg.m === 'Ping') ts[1]?.send(from, { m: 'Pong', t: msg.t, tick: 0 as never });
      },
    });
    ts[0]?.send('peer1', ping(7));
    hub.advance(40);
    expect(rs[0]?.msgs.map((e) => e.msg.m)).toEqual(['Pong']);
  });

  it('hands a receiver its own copy of the payload', async () => {
    const hub = new LoopbackHub();
    const { ts, rs } = await mesh(hub, 2);
    const msg = chat('hello');
    ts[0]?.send('peer1', msg);
    hub.flush();
    expect(rs[1]?.msgs[0]?.msg).not.toBe(msg);
    expect(rs[1]?.msgs[0]?.msg).toEqual(msg);
  });
});

describe('open and connect', () => {
  it('reports self only after opening, and fires onOpen before any peer', async () => {
    const hub = new LoopbackHub();
    const t = hub.createTransport('solo');
    const r = record(t);
    expect(t.self).toBeNull();
    await t.host('ROOM');
    expect(t.self).toBe('solo');
    expect(r.opened).toEqual(['solo']);
    expect(t.role).toBe('host');
  });

  it('does not link transports in different rooms', async () => {
    const hub = new LoopbackHub();
    const a = hub.createTransport('a');
    const b = hub.createTransport('b');
    await a.host('ROOM_A');
    await b.host('ROOM_B');
    expect(a.peers).toEqual([]);
    expect(b.peers).toEqual([]);
  });

  it('connects 8 peers to each other', async () => {
    const hub = new LoopbackHub();
    const { ts } = await mesh(hub, 8);
    for (const t of ts) expect(t.peers).toHaveLength(7);
    expect(ts[0]?.role).toBe('host');
    expect(ts[7]?.role).toBe('client');
  });
});

describe('broadcast', () => {
  it('reaches every peer but not the sender', async () => {
    const hub = new LoopbackHub();
    const { ts, rs } = await mesh(hub, 8);
    ts[0]?.broadcast(ping(1));
    hub.flush();
    expect(rs[0]?.msgs).toHaveLength(0);
    for (let i = 1; i < 8; i++) expect(rs[i]?.msgs).toHaveLength(1);
    expect(hub.stats.sent).toBe(7);
  });

  it('respects except', async () => {
    const hub = new LoopbackHub();
    const { ts, rs } = await mesh(hub, 4);
    ts[0]?.broadcast(ping(1), 'peer2');
    hub.flush();
    expect(rs[1]?.msgs).toHaveLength(1);
    expect(rs[2]?.msgs).toHaveLength(0);
    expect(rs[3]?.msgs).toHaveLength(1);
  });

  it('is a no-op on a closed transport', async () => {
    const hub = new LoopbackHub();
    const { ts, rs } = await mesh(hub, 2);
    ts[0]?.close();
    ts[0]?.broadcast(ping(1));
    hub.flush();
    expect(rs[1]?.msgs).toHaveLength(0);
    expect(hub.stats.sent).toBe(0);
  });
});

describe('packet loss', () => {
  it('drops everything at lossRate 1', async () => {
    const hub = new LoopbackHub({ lossRate: 1, latencyMs: 10 });
    const { ts, rs } = await mesh(hub, 2);
    for (let i = 0; i < 20; i++) ts[0]?.send('peer1', ping(i));
    hub.advance(1000);
    expect(rs[1]?.msgs).toHaveLength(0);
    expect(hub.stats.sent).toBe(20);
    expect(hub.stats.dropped).toBe(20);
    expect(hub.stats.delivered).toBe(0);
  });

  it('delivers everything at lossRate 0', async () => {
    const hub = new LoopbackHub({ lossRate: 0, latencyMs: 10 });
    const { ts, rs } = await mesh(hub, 2);
    for (let i = 0; i < 20; i++) ts[0]?.send('peer1', ping(i));
    hub.advance(1000);
    expect(rs[1]?.msgs).toHaveLength(20);
    expect(hub.stats.dropped).toBe(0);
  });

  it('is reproducible across two identically seeded hubs', async () => {
    const run = async (): Promise<number[]> => {
      const hub = new LoopbackHub({ lossRate: 0.5, jitterMs: 30, latencyMs: 20, seed: 'seed-9' });
      const { ts, rs } = await mesh(hub, 2);
      for (let i = 0; i < 200; i++) ts[0]?.send('peer1', ping(i));
      hub.advance(10_000);
      return (rs[1]?.msgs ?? []).map((e) => (e.msg.m === 'Ping' ? e.msg.t : -1));
    };
    const first = await run();
    const second = await run();
    expect(first.length).toBeGreaterThan(50);
    expect(first.length).toBeLessThan(150);
    expect(second).toEqual(first);
  });

  it('diverges with a different seed', async () => {
    const run = async (seed: string): Promise<number> => {
      const hub = new LoopbackHub({ lossRate: 0.5, seed });
      const { ts } = await mesh(hub, 2);
      for (let i = 0; i < 200; i++) ts[0]?.send('peer1', ping(i));
      hub.flush();
      return hub.stats.delivered;
    };
    expect(await run('alpha')).not.toBe(await run('omega'));
  });
});

describe('per-pair ordering', () => {
  it('never reorders within a pair under heavy jitter', async () => {
    const hub = new LoopbackHub({ latencyMs: 20, jitterMs: 500, seed: 'jitter' });
    const { ts, rs } = await mesh(hub, 2);
    for (let i = 0; i < 500; i++) ts[0]?.send('peer1', ping(i));
    hub.advance(100_000);

    const seen = (rs[1]?.msgs ?? []).map((e) => (e.msg.m === 'Ping' ? e.msg.t : -1));
    expect(seen).toHaveLength(500);
    for (let i = 1; i < seen.length; i++) {
      expect(seen[i]).toBeGreaterThan(seen[i - 1] ?? -1);
    }
  });

  it('holds when both directions of a pair are busy', async () => {
    const hub = new LoopbackHub({ latencyMs: 5, jitterMs: 200, seed: 'both-ways' });
    const { ts, rs } = await mesh(hub, 2);
    for (let i = 0; i < 100; i++) {
      ts[0]?.send('peer1', ping(i));
      ts[1]?.send('peer0', ping(i));
    }
    hub.advance(100_000);
    for (const r of rs) {
      const seen = r.msgs.map((e) => (e.msg.m === 'Ping' ? e.msg.t : -1));
      expect(seen).toHaveLength(100);
      expect([...seen].sort((x, y) => x - y)).toEqual(seen);
    }
  });

  it('makes no cross-pair promise, so a slow pair does not block a fast one', async () => {
    // Documented non-guarantee: A->C and B->C may interleave in any order.
    const hub = new LoopbackHub({ latencyMs: 10, seed: 'cross' });
    const { ts, rs } = await mesh(hub, 3);
    ts[1]?.send('peer0', ping(1));
    ts[2]?.send('peer0', ping(2));
    hub.advance(100);
    expect(rs[0]?.msgs).toHaveLength(2);
    expect(new Set(rs[0]?.msgs.map((e) => e.from))).toEqual(new Set(['peer1', 'peer2']));
  });
});

describe('kill', () => {
  it('stops delivery and reports timeout to the survivors', async () => {
    const hub = new LoopbackHub({ latencyMs: 10 });
    const { ts, rs } = await mesh(hub, 3);
    ts[0]?.send('peer1', ping(1)); // in flight when the host dies

    hub.kill('peer0');
    expect(rs[1]?.disconnected).toEqual([{ peer: 'peer0', reason: 'timeout' }]);
    expect(rs[2]?.disconnected).toEqual([{ peer: 'peer0', reason: 'timeout' }]);
    expect(ts[1]?.peers).toEqual(['peer2']);

    hub.advance(1000);
    expect(rs[1]?.msgs).toHaveLength(0);
  });

  it('leaves the killed peer inert rather than throwing', async () => {
    const hub = new LoopbackHub();
    const { ts, rs } = await mesh(hub, 2);
    hub.kill('peer0');
    expect(ts[0]?.self).toBeNull();
    expect(() => ts[0]?.send('peer1', ping(1))).not.toThrow();
    hub.flush();
    expect(rs[1]?.msgs).toHaveLength(0);
  });

  it('is idempotent', async () => {
    const hub = new LoopbackHub();
    const { rs } = await mesh(hub, 2);
    hub.kill('peer0');
    hub.kill('peer0');
    expect(rs[1]?.disconnected).toHaveLength(1);
  });
});

describe('partition and heal', () => {
  it('isolates the two groups without tearing down links', async () => {
    const hub = new LoopbackHub({ latencyMs: 10 });
    const { ts, rs } = await mesh(hub, 4);
    hub.partition(['peer0', 'peer1'], ['peer2', 'peer3']);

    ts[0]?.broadcast(ping(1));
    hub.advance(100);
    expect(rs[1]?.msgs).toHaveLength(1);
    expect(rs[2]?.msgs).toHaveLength(0);
    expect(rs[3]?.msgs).toHaveLength(0);
    // No disconnect fires: that is what makes a simultaneous-claim test possible.
    expect(rs[2]?.disconnected).toEqual([]);
    expect(ts[0]?.peers).toHaveLength(3);
  });

  it('restores full connectivity on heal', async () => {
    const hub = new LoopbackHub({ latencyMs: 10 });
    const { ts, rs } = await mesh(hub, 4);
    hub.partition(['peer0', 'peer1'], ['peer2', 'peer3']);
    hub.heal();
    ts[0]?.broadcast(ping(1));
    hub.advance(100);
    for (let i = 1; i < 4; i++) expect(rs[i]?.msgs).toHaveLength(1);
  });

  it('discards traffic already in flight across the split', async () => {
    const hub = new LoopbackHub({ latencyMs: 100 });
    const { ts, rs } = await mesh(hub, 2);
    ts[0]?.send('peer1', ping(1));
    hub.partition(['peer0'], ['peer1']);
    hub.advance(500);
    expect(rs[1]?.msgs).toHaveLength(0);
    expect(hub.stats.dropped).toBe(1);
  });
});

describe('role changes', () => {
  it('promoteToHost flips the role and keeps every link', async () => {
    const hub = new LoopbackHub({ latencyMs: 10 });
    const { ts, rs } = await mesh(hub, 3);
    hub.kill('peer0');
    const before = ts[1]?.peers ?? [];

    const res = await ts[1]?.promoteToHost();
    expect(res?.ok).toBe(true);
    expect(ts[1]?.role).toBe('host');
    expect(ts[1]?.peers).toEqual(before);

    ts[1]?.broadcast(ping(9));
    hub.advance(100);
    expect(rs[2]?.msgs).toHaveLength(1);
  });

  it('disconnect drops one link in both directions', async () => {
    const hub = new LoopbackHub();
    const { ts, rs } = await mesh(hub, 3);
    ts[0]?.disconnect('peer1');
    expect(ts[0]?.peers).toEqual(['peer2']);
    expect(ts[1]?.peers).toEqual(['peer2']);
    expect(rs[1]?.disconnected).toEqual([{ peer: 'peer0', reason: 'closed' }]);
  });

  it('close drops all links and clears self', async () => {
    const hub = new LoopbackHub();
    const { ts, rs } = await mesh(hub, 3);
    ts[0]?.close();
    expect(ts[0]?.self).toBeNull();
    expect(ts[0]?.role).toBe('offline');
    expect(rs[1]?.disconnected).toHaveLength(1);
    expect(rs[2]?.disconnected).toHaveLength(1);
  });
});

describe('instrumentation', () => {
  let hub: LoopbackHub;

  beforeEach(() => {
    hub = new LoopbackHub({ latencyMs: 10 });
  });

  it('accounts for sent, delivered, dropped, bytes and byKind', async () => {
    const { ts } = await mesh(hub, 3);
    const m = chat('hello there');
    ts[0]?.send('peer1', m);
    ts[0]?.send('peer2', m);
    ts[0]?.send('ghost', ping(1)); // unknown peer
    hub.advance(100);

    const s = hub.stats;
    expect(s.sent).toBe(3);
    expect(s.delivered).toBe(2);
    expect(s.dropped).toBe(1);
    expect(s.bytes).toBe(messageSize(m) * 2 + messageSize(ping(1)));
    expect(s.byKind).toEqual({ Chat: 2, Ping: 1 });
  });

  it('returns a stats snapshot that does not alias hub state', async () => {
    const { ts } = await mesh(hub, 2);
    const before = hub.stats;
    ts[0]?.send('peer1', ping(1));
    hub.advance(100);
    expect(before.sent).toBe(0);
    expect(hub.stats.sent).toBe(1);
  });

  it('logs every delivery with its virtual arrival time', async () => {
    const { ts } = await mesh(hub, 2);
    ts[0]?.send('peer1', ping(1));
    hub.advance(100);
    expect(hub.log).toHaveLength(1);
    expect(hub.log[0]).toMatchObject({ from: 'peer0', to: 'peer1', at: 10 });
  });

  it('caps the log and keeps the newest entries', async () => {
    const capped = new LoopbackHub({ logCap: 10 });
    const { ts } = await mesh(capped, 2);
    for (let i = 0; i < 100; i++) {
      ts[0]?.send('peer1', ping(i));
      capped.flush();
    }
    expect(capped.log).toHaveLength(10);
    const first = capped.log[0]?.msg;
    expect(first?.m === 'Ping' ? first.t : -1).toBe(90);
    expect(capped.stats.delivered).toBe(100);
  });

  it('tracks the pending queue', async () => {
    const { ts } = await mesh(hub, 2);
    ts[0]?.send('peer1', ping(1));
    expect(hub.pendingCount).toBe(1);
    hub.advance(10);
    expect(hub.pendingCount).toBe(0);
  });

  it('rejects duplicate peer ids and negative advance', async () => {
    hub.createTransport('dup');
    expect(() => hub.createTransport('dup')).toThrow(/duplicate/);
    expect(() => hub.advance(-1)).toThrow(/negative/);
  });
});

describe('OfflineTransport', () => {
  it('satisfies the interface and no-ops safely', async () => {
    const t: NetworkTransport = new OfflineTransport();
    const r = record(t);
    expect(t.role).toBe('offline');
    expect(t.self).toBeNull();

    const res = await t.host('SOLO');
    expect(res.ok).toBe(true);
    expect(t.self).toBe('offline:SOLO');
    expect(r.opened).toEqual(['offline:SOLO']);
    expect(t.peers).toEqual([]);

    expect(() => {
      t.send('nobody', ping(1));
      t.broadcast(ping(1));
      t.broadcast(ping(1), 'nobody');
      t.disconnect();
      t.disconnect('nobody');
    }).not.toThrow();
    expect(r.msgs).toEqual([]);

    expect((await t.promoteToHost()).ok).toBe(true);
    t.close();
    expect(t.self).toBeNull();
  });

  it('reopens after close, so a lobby can restart a solo session', async () => {
    const t = new OfflineTransport();
    await t.host('A');
    t.close();
    const res = await t.join('B');
    expect(res.ok).toBe(true);
    expect(t.self).toBe('offline:B');
  });
});

describe('protocol interop', () => {
  it('carries a real handshake exchange end to end', async () => {
    const hub = new LoopbackHub({ latencyMs: 25 });
    const { ts, rs } = await mesh(hub, 2);
    ts[1]?.send('peer0', {
      m: 'Hello',
      version: PROTOCOL_VERSION,
      name: 'Bob',
      avatar: 2,
    });
    hub.advance(25);
    const got = rs[0]?.msgs[0]?.msg;
    expect(got?.m).toBe('Hello');
    expect(got?.m === 'Hello' ? got.version : -1).toBe(PROTOCOL_VERSION);
  });
});
