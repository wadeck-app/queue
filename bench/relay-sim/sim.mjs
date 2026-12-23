// Seeded, deterministic, in-process simulation of a full mesh of queue machines relaying one event (QUEUE-10 benchmark).
// No network, no real time: a virtual clock and a priority queue. Plan: .claude/plans/2026-12-23_relay-benchmark-plan.md
// v2 (QUEUE-12): N machines (3, 5, 8), more variants (ring, random single forward, staggered delayed forward), ingress WAL resume.

/** Every tunable of the model in one place. Values marked "assumed" are guesses, not measurements. */
export const PARAMS = {
  // machines in the mesh (the runner sweeps 3, 5, 8)
  nodes: 5,
  // assumed
  latMinMs: 50,
  latMaxMs: 300,
  // measured by machine-owner (remote.md)
  wakeMs: 8_000,
  // remoteAction.ts: machine run is given up after 90 s
  timeoutMs: 90_000,
  // assumed: probability a message never arrives
  loss: 0.01,
  // assumed: probability the answer is lost after a delivery (the sender retries, the receiver already has it)
  ack: 0.02,
  // assumed: attempts per delivery (first send + retries) before the dead letter queue
  maxAttempts: 4,
  // assumed: delay before retrying a peer that refuses or cannot be reached
  failMs: 20_000,
  // assumed: a sleepy node falls asleep again after this idle time
  idleSleepMs: 60_000,
  // assumed: the daemon starts one delivery per peer, spaced
  gapMs: 100,
  hopCap: 3,
  gossipK: 2,
  // assumed: D5 waits rank x this before forwarding, so the first forwarder's copy can cancel the others
  staggerMs: 2_000,
  // assumed: a crashed daemon is back after this long and resumes its pending deliveries from the WAL (scenario S7w)
  restartMs: 120_000,
};

export const VARIANTS = ['A0', 'A1', 'A2', 'A2t', 'A3', 'A4', 'R1', 'R2', 'K1', 'D5'];

/** What each variant is, for the report. */
export const VARIANT_INFO = {
  A0: 'A2 without a dedupe set (reference: what the set is worth)',
  A1: 'send to all, nobody forwards, no marker',
  A2: 'marker = confirmed delivered, forward to peers not in it',
  A2t: 'marker = all targets of the fan-out, forward to peers not in it',
  A3: 'gossip: 2 random peers, marker = targets',
  A4: 'naive flood: everyone forwards to all but the sender, no marker',
  R1: 'send to all + each receiver forwards once to its ring successor, no marker',
  R2: 'send to all + each receiver forwards once to ring successor AND predecessor, no marker',
  K1: 'send to all + each receiver forwards once to 1 random peer, no marker',
  D5: 'send to all with a minimal marker + staggered delayed forward (rank x 2 s) to peers no received marker covers',
};

const ev = (t, origin, id, lg = id) => ({ t, origin, id, lg });
const last = (n) => n[n.length - 1];
const beforeLast = (n) => n[n.length - 2];

/** `seeds`: seeds per run; `setup`: node properties (any mesh size); `events`: ingress events; `forceAckLoss`, `originDies`, `originRestart`: failure injection. */
export const SCENARIOS = {
  S1: { title: 'all awake, one event', seeds: 200, events: () => [ev(0, 0, 'e1')] },
  S2: { title: '1 sleeper (the last machine), woken by the first send (8 s)', seeds: 200, setup: (n) => sleepy(last(n)), events: () => [ev(0, 0, 'e1')] },
  S3: { title: '2 sleepers (the last two): wake 8 s and 60 s (cold boot)', seeds: 200, setup: (n) => { sleepy(beforeLast(n)); sleepy(last(n), 60_000); }, events: () => [ev(0, 0, 'e1')] },
  S4: { title: 'same event ingested by 2 machines at once, same dedupe key', seeds: 200, events: () => [ev(0, 0, 'e1'), ev(0, 1, 'e1')] },
  S4b: { title: 'same event ingested by 2 machines at once, DIFFERENT dedupe keys', seeds: 200, events: () => [ev(0, 0, 'e1#0', 'e1'), ev(0, 1, 'e1#1', 'e1')] },
  S5: { title: 'lost ack: first send to machine 2 is delivered, answer lost', seeds: 200, forceAckLoss: (d) => d.to === 2 && d.n === 0, events: () => [ev(0, 0, 'e1')] },
  S6: { title: 'the last machine is offline for the whole window', seeds: 200, setup: (n) => { last(n).state = 'offline'; }, events: () => [ev(0, 0, 'e1')] },
  S7: { title: 'ingress dies for good right after its first send', seeds: 200, originDies: 0, events: () => [ev(0, 0, 'e1')] },
  S7w: { title: 'ingress dies right after its first send, back after 120 s and resumes its deliveries from the WAL', seeds: 200, originDies: 0, originRestart: true, events: () => [ev(0, 0, 'e1')] },
  S8: { title: 'burst: 1000 events in 10 s, 1 sleeper', seeds: 20, setup: (n) => sleepy(last(n)), events: () => Array.from({ length: 1000 }, (_, i) => ev(i * 10, 0, `e${i}`)) },
};

function sleepy(node, wakeMs) {
  node.sleepy = true;
  node.state = 'asleep';
  if (wakeMs !== undefined) {
    node.wakeMs = wakeMs;
  }
}

/** A hash of its parts into [0, 1): the same parts give the same number, so every variant meets the same losses and latencies. */
function hash(...parts) {
  let h = 2166136261;
  for (const part of parts) {
    const s = String(part);
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    h ^= 0x9e;
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x45d9f3b);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const less = (x, y) => x.t < y.t || (x.t === y.t && x.s < y.s);

class Heap {
  constructor() {
    this.a = [];
    this.seq = 0;
  }

  get size() {
    return this.a.length;
  }

  push(t, fn) {
    const e = { t, s: this.seq++, fn };
    const a = this.a;
    let i = a.length;
    a.push(e);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (less(a[p], e)) {
        break;
      }
      a[i] = a[p];
      i = p;
    }
    a[i] = e;
  }

  pop() {
    const a = this.a;
    const top = a[0];
    const lastE = a.pop();
    if (a.length > 0) {
      const n = a.length;
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) {
          break;
        }
        if (c + 1 < n && less(a[c + 1], a[c])) {
          c++;
        }
        if (!less(a[c], lastE)) {
          break;
        }
        a[i] = a[c];
        i = c;
      }
      a[i] = lastE;
    }
    return top;
  }
}

const MAX_STEPS = 50_000_000;

/** One run: returns its metrics. Throws on a model error (never a silent default). */
export function runOne(variant, scenarioId, seed, P = PARAMS) {
  const scn = SCENARIOS[scenarioId];
  if (scn === undefined) {
    throw new Error(`unknown scenario ${scenarioId}`);
  }
  if (!VARIANTS.includes(variant)) {
    throw new Error(`unknown variant ${variant}`);
  }
  const N = P.nodes;
  const dedupe = variant !== 'A0';
  const heap = new Heap();
  let now = 0;
  const at = (t, fn) => heap.push(t, fn);
  const rand = (...k) => hash(seed, ...k);
  const nodes = Array.from({ length: N }, (_, i) => ({
    i, state: 'awake', sleepy: false, wakeMs: P.wakeMs, wakeEnd: 0, ids: new Set(), lg: new Map(), lastAct: 0, sleepTimer: false, conf: new Map(), known: new Map(), resume: [],
  }));
  scn.setup?.(nodes);
  const st = { msgs: 0, dupWire: 0, wakes: 0, extraWakes: 0, dlq: 0, hopViol: 0, markerMax: 0 };
  // The ring and single forwards run until the dedupe set stops them, so their hop count is bounded by the mesh size
  const hopCap = variant === 'R1' || variant === 'R2' || variant === 'K1' ? Math.max(P.hopCap, N) : P.hopCap;

  const armSleep = (t) => {
    if (!t.sleepy || t.sleepTimer || t.state !== 'awake') {
      return;
    }
    t.sleepTimer = true;
    const check = () => {
      if (t.state !== 'awake') {
        t.sleepTimer = false;
        return;
      }
      const end = t.lastAct + P.idleSleepMs;
      if (now >= end) {
        t.state = 'asleep';
        t.sleepTimer = false;
      } else {
        at(end, check);
      }
    };
    at(t.lastAct + P.idleSleepMs, check);
  };

  const consume = (t, lg) => {
    const rec = t.lg.get(lg);
    if (rec === undefined) {
      t.lg.set(lg, { n: 1, t: now });
    } else {
      rec.n++;
    }
  };

  /** Who a machine sends to, in order, for a message it received (or created: `origin`). */
  const plan = (node, msg, origin, fromId) => {
    const peers = [];
    for (let j = 0; j < N; j++) {
      if (j !== node.i) {
        peers.push(j);
      }
    }
    if (origin) {
      if (variant === 'A3') {
        const c = peers.filter((j) => !msg.seen.has(j));
        c.sort((a, b) => rand('g', msg.id, node.i, a) - rand('g', msg.id, node.i, b));
        return c.slice(0, P.gossipK);
      }
      return peers;
    }
    if (msg.hops + 1 > hopCap) {
      return [];
    }
    switch (variant) {
      case 'A1':
      case 'D5':
        return [];
      case 'A4':
        return peers.filter((j) => j !== fromId);
      case 'A3': {
        const c = peers.filter((j) => !msg.seen.has(j));
        c.sort((a, b) => rand('g', msg.id, node.i, a) - rand('g', msg.id, node.i, b));
        return c.slice(0, P.gossipK);
      }
      case 'R1': {
        const succ = (node.i + 1) % N;
        return succ === msg.org ? [] : [succ];
      }
      case 'R2': {
        const succ = (node.i + 1) % N;
        const pred = (node.i + N - 1) % N;
        return [succ, pred].filter((j) => j !== msg.org && j !== node.i);
      }
      case 'K1': {
        const c = peers.filter((j) => j !== fromId && j !== msg.org);
        if (c.length === 0) {
          return [];
        }
        c.sort((a, b) => rand('k', msg.id, node.i, a) - rand('k', msg.id, node.i, b));
        return [c[0]];
      }
      default:
        return peers.filter((j) => !msg.seen.has(j));
    }
  };

  const retry = (d, delay) => {
    if (d.n + 1 >= P.maxAttempts) {
      st.dlq++;
      return;
    }
    at(now + delay, () => attempt({ ...d, n: d.n + 1 }));
  };

  const attempt = (d) => {
    const s = nodes[d.from];
    if (s.state === 'dead') {
      // With a WAL the delivery survives the crash and is resumed when the daemon is back
      if (scn.originRestart) {
        s.resume.push(() => attempt(d));
      }
      return;
    }
    st.msgs++;
    const t = nodes[d.to];
    const sendT = now;
    if (t.state === 'dead' || t.state === 'offline') {
      retry(d, P.failMs);
      return;
    }
    if (t.state === 'asleep') {
      st.wakes++;
      if (t.ids.has(d.msg.id)) {
        st.extraWakes++;
      }
      t.state = 'waking';
      t.wakeEnd = now + t.wakeMs;
      at(t.wakeEnd, () => {
        if (t.state === 'waking') {
          t.state = 'awake';
          t.lastAct = now;
          armSleep(t);
        }
      });
    }
    const lat = P.latMinMs + (P.latMaxMs - P.latMinMs) * rand('lat', d.msg.id, d.from, d.to, d.n);
    const arrive = (t.state === 'waking' ? t.wakeEnd : now) + lat;
    if (rand('loss', d.msg.id, d.from, d.to, d.n) < P.loss) {
      retry(d, P.timeoutMs);
      return;
    }
    at(arrive, () => {
      if (t.state === 'dead' || t.state === 'offline') {
        retry(d, sendT + P.timeoutMs - now);
        return;
      }
      if (t.state !== 'awake') {
        t.state = 'awake';
      }
      receive(t, d);
      const ackLost = (scn.forceAckLoss?.(d) ?? false) || rand('ack', d.msg.id, d.from, d.to, d.n) < P.ack;
      if (ackLost) {
        retry(d, sendT + P.timeoutMs - now);
        return;
      }
      at(now + lat, () => {
        let c = s.conf.get(d.msg.id);
        if (c === undefined) {
          c = new Set();
          s.conf.set(d.msg.id, c);
        }
        c.add(d.to);
      });
    });
  };

  const receive = (t, d) => {
    const m = d.msg;
    t.lastAct = now;
    armSleep(t);
    if (variant === 'D5') {
      let k = t.known.get(m.id);
      if (k === undefined) {
        k = new Set();
        t.known.set(m.id, k);
      }
      for (const x of m.seen) {
        k.add(x);
      }
    }
    const had = t.ids.has(m.id);
    if (had) {
      st.dupWire++;
      if (dedupe) {
        return;
      }
      // Without a dedupe set the machine forwards again an event it already had
      st.hopViol++;
    }
    t.ids.add(m.id);
    consume(t, m.lg);
    if (variant === 'D5') {
      // Rank in ring order from the origin: the machine after the origin forwards first, the others wait to be told that they are covered
      const rank = (t.i - m.org + N) % N;
      at(now + rank * P.staggerMs, () => {
        if (t.state === 'dead') {
          return;
        }
        const known = t.known.get(m.id);
        const targets = [];
        for (let j = 0; j < N; j++) {
          if (j !== t.i && !known.has(j)) {
            targets.push(j);
          }
        }
        if (targets.length === 0) {
          return;
        }
        const seen = new Set([...known, t.i, ...targets]);
        targets.forEach((to, idx) => at(now + idx * P.gapMs, () => {
          if (t.state === 'dead') {
            return;
          }
          st.markerMax = Math.max(st.markerMax, 80 + 37 * seen.size);
          attempt({ from: t.i, to, msg: { id: m.id, lg: m.lg, org: m.org, hops: m.hops + 1, seen }, n: 0 });
        }));
      });
      return;
    }
    dispatch(t, m, false, d.from);
  };

  const dispatch = (node, msg, origin, fromId) => {
    const targets = plan(node, msg, origin, fromId);
    const all = new Set(targets);
    targets.forEach((to, idx) => {
      const fire = () => {
        let seen = new Set();
        if (variant === 'A0' || variant === 'A2') {
          const c = node.conf.get(msg.id);
          if (msg.seen.has(to) || (c !== undefined && c.has(to))) {
            return;
          }
          seen = new Set([...msg.seen, node.i, ...(c ?? [])]);
        } else if (variant === 'A2t' || variant === 'A3') {
          seen = new Set([...msg.seen, node.i, ...all]);
        } else if (variant === 'D5') {
          seen = new Set([node.i]);
        }
        const out = { id: msg.id, lg: msg.lg, org: msg.org, hops: origin ? 0 : msg.hops + 1, seen };
        st.markerMax = Math.max(st.markerMax, 80 + 37 * seen.size);
        attempt({ from: node.i, to, msg: out, n: 0 });
      };
      at(now + idx * P.gapMs, () => {
        if (node.state === 'dead') {
          if (scn.originRestart) {
            node.resume.push(fire);
          }
          return;
        }
        fire();
        if (origin && idx === 0 && scn.originDies === node.i) {
          at(now + 1, () => { node.state = 'dead'; });
          if (scn.originRestart) {
            at(now + 1 + P.restartMs, () => {
              node.state = 'awake';
              node.lastAct = now;
              const todo = node.resume.splice(0);
              todo.forEach((fn, k) => at(now + k * P.gapMs, fn));
            });
          }
        }
      });
    });
  };

  const events = scn.events();
  const t0 = new Map();
  for (const e of events) {
    t0.set(e.lg, Math.min(t0.get(e.lg) ?? Infinity, e.t));
    at(e.t, () => {
      const o = nodes[e.origin];
      if (o.state === 'dead') {
        return;
      }
      o.lastAct = now;
      if (o.ids.has(e.id) && dedupe) {
        return;
      }
      o.ids.add(e.id);
      consume(o, e.lg);
      const base = { id: e.id, lg: e.lg, org: e.origin, hops: 0, seen: new Set([e.origin]) };
      if (variant === 'D5') {
        // D5 origin: unconditioned send to all with a marker of one entry; its own forward step is not needed
        o.known.set(e.id, new Set([e.origin]));
      }
      dispatch(o, base, true, undefined);
    });
  }

  let steps = 0;
  while (heap.size > 0) {
    if (++steps > MAX_STEPS) {
      throw new Error(`runaway simulation: ${variant} ${scenarioId} seed ${seed} passed ${MAX_STEPS} steps`);
    }
    const e = heap.pop();
    now = e.t;
    e.fn();
  }

  let dupCons = 0;
  let missed = 0;
  let latSum = 0;
  let latN = 0;
  for (const [lg, start] of t0) {
    let lastT = -1;
    for (const n of nodes) {
      if (n.state === 'offline') {
        continue;
      }
      const rec = n.lg.get(lg);
      if (rec === undefined) {
        missed++;
      } else {
        dupCons += rec.n - 1;
        lastT = Math.max(lastT, rec.t);
      }
    }
    if (lastT >= 0) {
      latSum += lastT - start;
      latN++;
    }
  }
  const lgCount = t0.size;
  return {
    variant, scenario: scenarioId, nodes: N, seed,
    dupCons, dupWire: st.dupWire, missed, anyMiss: missed > 0 ? 1 : 0,
    msgsPerEvent: st.msgs / lgCount, wakes: st.wakes, extraWakes: st.extraWakes, dlq: st.dlq, hopViol: st.hopViol,
    latMs: latN === 0 ? null : latSum / latN, dedupePeak: Math.max(...nodes.map((n) => n.ids.size)), markerBytesMax: st.markerMax, endMs: now,
  };
}
