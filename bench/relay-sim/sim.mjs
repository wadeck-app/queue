// Seeded, deterministic, in-process simulation of a full mesh of queue machines relaying one event (QUEUE-10 benchmark).
// No network, no real time: a virtual clock and a priority queue. Plan: .claude/plans/2026-12-23_relay-benchmark-plan.md
// v3 (QUEUE-13): an approach is a combination of independent OPTIONS (send, forward, marker, delay, retry, dedupe), see OPTIONS and combos().

/** Every tunable of the model in one place. `measured` values come from machine-owner or the code; the others are assumptions, not measurements. */
export const PARAMS = {
  // machines in the mesh (the runner sweeps 3, 5, 8)
  nodes: 5,
  // assumed: one-way latency of one message, uniform in [latMinMs, latMaxMs]; the answer takes the same time back
  latMinMs: 50,
  latMaxMs: 300,
  // measured by the user / machine-owner: thinkcentre woken by Wake-on-LAN in 7.9 s
  wakeMs: 8_000,
  // measured in the code (remoteAction.ts): machine run is given up after 90 s
  timeoutMs: 90_000,
  // assumed: probability a message never arrives
  loss: 0.01,
  // assumed: probability the answer is lost after a delivery (the sender retries, the receiver already has it)
  ack: 0.02,
  // assumed: delay before retrying a peer that refuses or cannot be reached
  failMs: 20_000,
  // assumed: a sleepy machine falls asleep again after this idle time
  idleSleepMs: 60_000,
  // assumed: the daemon starts one delivery per peer, spaced
  gapMs: 100,
  // assumed: forwards that follow the dedupe set (flood, cover) stop after this many hops; ring and random forwards use the mesh size
  hopCap: 3,
  // assumed: fan-out of the `two` send option
  gossipK: 2,
  // assumed: with `delay = stagger` a machine waits rank x this before forwarding
  staggerMs: 2_000,
  // assumed: a crashed daemon is back after this long and resumes its pending deliveries from the WAL (scenario S7w)
  restartMs: 120_000,
  // v3 compatibility: false forces "nobody wakes a sleeper" whatever the approach says
  wake: true,
  // assumed: a sleeping machine that nobody wakes wakes up by itself (its user) this long after the start; used when the approach has wake `off` or `listeners`
  selfWakeMs: 1_800_000,
  // v5, assumed: a HUMAN-DRIVEN sleeper is opened by its user at a uniform random time in [humanMinMs, humanMaxMs] after the start (5 min to 8 h) and stays awake humanSessionMs
  humanMinMs: 300_000,
  humanMaxMs: 28_800_000,
  humanSessionMs: 1_800_000,
};

/** The assumed/measured status of every parameter, for the report. */
export const PARAM_SOURCE = {
  latMinMs: 'assumed', latMaxMs: 'assumed', wakeMs: 'measured (thinkcentre 7.9 s)', timeoutMs: 'measured (code)', loss: 'assumed', ack: 'assumed', failMs: 'assumed', idleSleepMs: 'assumed', gapMs: 'assumed', hopCap: 'assumed', gossipK: 'assumed', staggerMs: 'assumed', restartMs: 'assumed', selfWakeMs: 'assumed (v4 only, rejected by the user)', humanMinMs: 'assumed', humanMaxMs: 'assumed', humanSessionMs: 'assumed', wake: 'by design',
};

/**
 * The options of an approach. Each one is independent; `combos()` lists the meaningful combinations.
 *  send:    which machines the entry machine sends to first: `all` peers, or `two` random peers.
 *  forward: what a machine does when it receives an event for the first time: `none`, `ring` (send once to the next machine of a fixed ring), `ring2` (next and previous),
 *           `random` (one random peer), `flood` (every peer except the sender), `cover` (every peer the marker does not say already has it, or `two` of them).
 *  marker:  what the message carries about who has the event: `none`; `delivered` (machines whose delivery the sender saw acknowledged); `targets` (every machine the sender is
 *           sending to, acknowledged or not); `late-targets` (nothing from the entry machine, `targets` from a machine that forwards).
 *  delay:   `0` forward at once; `stagger` wait rank x 2 s and send only to machines no marker received meanwhile covers.
 *  retry:   how many times a failed delivery is sent again before it goes to the dead letter queue (0 = never, 3 = three more times).
 *  dedupe:  true = a machine drops an event id it already holds (local exactly-once); false only for the reference row.
 */
export const OPTIONS = {
  send: ['all', 'two'],
  forward: ['none', 'ring', 'ring2', 'random', 'flood', 'cover'],
  marker: ['none', 'delivered', 'targets', 'late-targets'],
  delay: ['0', 'stagger'],
  retry: [0, 3],
};

const cfg = (send, forward, marker, delay, retry, dedupe = true) => ({ send, forward, marker, delay, retry, dedupe });

/** Every combination run: the meaningful ones only (a marker means nothing to a ring forward, a delay only applies to `cover`). */
export function combos() {
  const out = [];
  for (const retry of OPTIONS.retry) {
    out.push(cfg('all', 'none', 'none', '0', retry));
    out.push(cfg('two', 'none', 'none', '0', retry));
    for (const f of ['ring', 'ring2', 'random', 'flood']) {
      out.push(cfg('all', f, 'none', '0', retry));
    }
    for (const marker of OPTIONS.marker) {
      for (const delay of OPTIONS.delay) {
        out.push(cfg('all', 'cover', marker, delay, retry));
      }
    }
    out.push(cfg('two', 'cover', 'targets', '0', retry));
    out.push(cfg('two', 'cover', 'delivered', '0', retry));
  }
  // Reference: the same as `all+cover(delivered)` but with no dedupe set
  out.push(cfg('all', 'cover', 'delivered', '0', 3, false));
  return out;
}

/**
 * Added in v4 (absent in v3, where every sleeper was woken):
 *  wake:    `off` (default of v4: nobody is woken), `listeners` (only machines registered as active listeners are woken by a sender), `all` (v3: every sleeper).
 *  catchup: `none`, or `pull` (a machine that wakes up by itself asks one awake peer for the events it missed: 2 messages).
 */
export const cfgKey = (c) => `${c.send}/${c.forward}/${c.marker}/${c.delay}/r${c.retry}${c.dedupe ? '' : '/no-dedupe'}${c.wake === undefined ? '' : `/w:${c.wake}`}${c.catchup === undefined ? '' : `/c:${c.catchup}`}`;

/** A short keyword name for the approach part of a row (retry is its own column). */
export function cfgName(c) {
  const dd = c.dedupe ? '' : ' (no dedupe set)';
  if (c.forward === 'none') {
    return (c.send === 'all' ? 'all' : 'two-only') + dd;
  }
  if (c.forward === 'cover') {
    const m = c.marker === 'none' ? '' : `(${c.marker})`;
    const d = c.delay === 'stagger' ? '+stagger' : '';
    return (c.send === 'two' ? `gossip${m}` : `all+cover${m}${d}`) + dd;
  }
  return (c.forward === 'flood' ? 'flood' : `all+${c.forward}`) + dd;
}

const ev = (t, origin, id, lg = id) => ({ t, origin, id, lg });
const last = (n) => n[n.length - 1];
const beforeLast = (n) => n[n.length - 2];

/** `seeds`: seeds per run; `setup`: machine properties (any mesh size); `events`: ingress events; `forceAckLoss`, `originDies`, `originRestart`: failure injection. */
export const SCENARIOS = {
  S1: { title: 'normal day: all machines awake, one event', seeds: 200, events: () => [ev(0, 0, 'e1')] },
  S2: { title: 'one sleeping machine, woken by the first send (8 s)', seeds: 200, setup: (n) => sleepy(last(n)), events: () => [ev(0, 0, 'e1')] },
  S3: { title: 'late wake: two sleeping machines, woken after 8 s and after 60 s (cold boot)', seeds: 200, setup: (n) => { sleepy(beforeLast(n)); sleepy(last(n), 60_000); }, events: () => [ev(0, 0, 'e1')] },
  S4: { title: 'the same event enters on 2 machines at the same instant, same dedupe key', seeds: 200, events: () => [ev(0, 0, 'e1'), ev(0, 1, 'e1')] },
  S4b: { title: 'the same event enters on 2 machines at the same instant, DIFFERENT dedupe keys', seeds: 200, events: () => [ev(0, 0, 'e1#0', 'e1'), ev(0, 1, 'e1#1', 'e1')] },
  S5: { title: 'lost answer: the first send to machine 2 is delivered but its answer is lost', seeds: 200, forceAckLoss: (d) => d.to === 2 && d.n === 0, events: () => [ev(0, 0, 'e1')] },
  S6: { title: 'one machine (the last) is off for the whole window', seeds: 200, setup: (n) => { last(n).state = 'offline'; }, events: () => [ev(0, 0, 'e1')] },
  S7: { title: 'entry machine dies for good right after its first send', seeds: 200, originDies: 0, events: () => [ev(0, 0, 'e1')] },
  S7w: { title: 'entry machine dies right after its first send, is back after 120 s and resumes its pending deliveries from the WAL', seeds: 200, originDies: 0, originRestart: true, events: () => [ev(0, 0, 'e1')] },
  // v4: a sleeping machine that is NOT a registered listener (nobody wakes it), alone and with 20 events during its sleep
  S2N: { title: 'one sleeping machine that is not a registered listener, one event', seeds: 200, setup: (n) => sleepy(last(n), undefined, false), events: () => [ev(0, 0, 'e1')] },
  S2N20: { title: 'one sleeping machine that is not a registered listener, 20 events during its sleep (one every 30 s)', seeds: 100, setup: (n) => sleepy(last(n), undefined, false), events: () => Array.from({ length: 20 }, (_, i) => ev(i * 30_000, 0, `e${i}`)) },
  // v5: the two kinds of sleeper of the user's network, 20 events (one every 30 s) during the first 10 minutes. PASSIVE never wakes by itself; HUMAN-DRIVEN wakes when its user opens it (random time).
  P1: { title: 'PASSIVE sleeper, not a registered listener, 20 events', seeds: 200, setup: (n) => sleepy(last(n), undefined, false, 'passive'), events: () => twenty() },
  P2: { title: 'PASSIVE sleeper, registered listener, 20 events', seeds: 200, setup: (n) => sleepy(last(n), undefined, true, 'passive'), events: () => twenty() },
  H1: { title: 'HUMAN-DRIVEN sleeper, not a registered listener, 20 events', seeds: 200, setup: (n) => sleepy(last(n), undefined, false, 'human'), events: () => twenty() },
  H2: { title: 'HUMAN-DRIVEN sleeper, registered listener, 20 events', seeds: 200, setup: (n) => sleepy(last(n), undefined, true, 'human'), events: () => twenty() },
  P3: { title: 'PASSIVE sleeper, registered listener, 20 events one every 5 minutes (it falls asleep between them)', seeds: 200, setup: (n) => sleepy(last(n), undefined, true, 'passive'), events: () => Array.from({ length: 20 }, (_, i) => ev(i * 300_000, 0, `e${i}`)) },
  S8: { title: 'burst: 1000 events in 10 s, one sleeping machine', seeds: 5, setup: (n) => sleepy(last(n)), events: () => Array.from({ length: 1000 }, (_, i) => ev(i * 10, 0, `e${i}`)) },
};

const twenty = () => Array.from({ length: 20 }, (_, i) => ev(i * 30_000, 0, `e${i}`));

/** `kind`: `passive` (never wakes by itself), `human` (its user wakes it at a random time), absent (v4: wakes by itself after selfWakeMs, a rejected assumption). */
function sleepy(node, wakeMs, listener = true, kind = undefined) {
  node.sleepy = true;
  node.state = 'asleep';
  node.listener = listener;
  node.kind = kind;
  if (wakeMs !== undefined) {
    node.wakeMs = wakeMs;
  }
}

/** A hash of its parts into [0, 1): the same parts give the same number, so every approach meets the same losses and latencies. */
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

/** One run of one approach `c` in one scenario: returns its metrics. Throws on a model error (never a silent default). */
export function runOne(c, scenarioId, seed, P = PARAMS) {
  const scn = SCENARIOS[scenarioId];
  if (scn === undefined) {
    throw new Error(`unknown scenario ${scenarioId}`);
  }
  const N = P.nodes;
  const heap = new Heap();
  let now = 0;
  const at = (t, fn) => heap.push(t, fn);
  const rand = (...k) => hash(seed, ...k);
  const nodes = Array.from({ length: N }, (_, i) => ({
    i, state: 'awake', sleepy: false, wakeMs: P.wakeMs, wakeEnd: 0, ids: new Set(), lg: new Map(), lastAct: 0, sleepTimer: false, conf: new Map(), known: new Map(), resume: [], lgOf: new Map(),
  }));
  scn.setup?.(nodes);
  const st = { pulls: 0, msgs: 0, dupWire: 0, wakes: 0, extraWakes: 0, dlq: 0, hopViol: 0, markerMax: 0 };
  const maxAttempts = c.retry + 1;
  // Ring and random forwards stop only at the dedupe set, so their hop count is bounded by the mesh size
  const hopCap = c.forward === 'ring' || c.forward === 'ring2' || c.forward === 'random' ? Math.max(P.hopCap, N) : P.hopCap;
  const peersOf = (i) => {
    const p = [];
    for (let j = 0; j < N; j++) {
      if (j !== i) {
        p.push(j);
      }
    }
    return p;
  };
  const pickRandom = (list, k, ...key) => [...list].sort((a, b) => rand('pick', ...key, a) - rand('pick', ...key, b)).slice(0, k);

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

  const retry = (d, delay) => {
    if (d.n + 1 >= maxAttempts) {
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
    // Nobody wakes a sleeper unless the approach says so: `all` (v3), or `listeners` for a machine registered as an active listener
    const wakeMode = P.wake === false ? 'off' : (c.wake ?? 'all');
    const canWake = wakeMode === 'all' || (wakeMode === 'listeners' && t.listener === true);
    if (t.state === 'dead' || t.state === 'offline' || (t.state === 'asleep' && !canWake)) {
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
        let cs = s.conf.get(d.msg.id);
        if (cs === undefined) {
          cs = new Set();
          s.conf.set(d.msg.id, cs);
        }
        cs.add(d.to);
      });
    });
  };

  /** Sends `targets` one after the other from `node`, each message carrying the marker the `marker` option asks for. */
  const sendAll = (node, msg, targets, origin, seenBase) => {
    const all = new Set(targets);
    targets.forEach((to, idx) => {
      const fire = () => {
        let seen = new Set();
        if (c.marker === 'delivered') {
          const cs = node.conf.get(msg.id);
          if (seenBase.has(to) || (cs !== undefined && cs.has(to))) {
            return;
          }
          seen = new Set([...seenBase, node.i, ...(cs ?? [])]);
        } else if (c.marker === 'targets' || (c.marker === 'late-targets' && !origin)) {
          seen = new Set([...seenBase, node.i, ...all]);
        }
        st.markerMax = Math.max(st.markerMax, 80 + 37 * seen.size);
        attempt({ from: node.i, to, msg: { id: msg.id, lg: msg.lg, org: msg.org, hops: origin ? 0 : msg.hops + 1, seen }, n: 0 });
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
              node.resume.splice(0).forEach((fn, k) => at(now + k * P.gapMs, fn));
            });
          }
        }
      });
    });
  };

  const forward = (t, m, fromId) => {
    if (c.forward === 'none' || m.hops + 1 > hopCap) {
      return;
    }
    const peers = peersOf(t.i);
    let targets;
    switch (c.forward) {
      case 'ring': {
        const succ = (t.i + 1) % N;
        targets = succ === m.org ? [] : [succ];
        break;
      }
      case 'ring2': {
        targets = [(t.i + 1) % N, (t.i + N - 1) % N].filter((j) => j !== m.org && j !== t.i);
        break;
      }
      case 'random':
        targets = pickRandom(peers.filter((j) => j !== fromId && j !== m.org), 1, m.id, t.i);
        break;
      case 'flood':
        targets = peers.filter((j) => j !== fromId);
        break;
      default: {
        const known = new Set([...m.seen, m.org, t.i, fromId]);
        const need = peers.filter((j) => !known.has(j));
        targets = c.send === 'two' ? pickRandom(need, P.gossipK, m.id, t.i) : need;
      }
    }
    if (targets.length > 0) {
      sendAll(t, m, targets, false, c.forward === 'cover' ? m.seen : new Set());
    }
  };

  const receive = (t, d) => {
    const m = d.msg;
    t.lastAct = now;
    armSleep(t);
    if (c.delay === 'stagger') {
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
      if (c.dedupe) {
        return;
      }
      // Without a dedupe set the machine forwards again an event it already had
      st.hopViol++;
    }
    t.ids.add(m.id);
    t.lgOf.set(m.id, m.lg);
    consume(t, m.lg);
    if (c.forward === 'cover' && c.delay === 'stagger') {
      // Rank in ring order from the entry machine: the machine after it forwards first, the others wait to be told that they are covered
      const rank = (t.i - m.org + N) % N;
      at(now + rank * P.staggerMs, () => {
        if (t.state === 'dead') {
          return;
        }
        const known = new Set([...t.known.get(m.id), m.org, t.i]);
        const need = peersOf(t.i).filter((j) => !known.has(j));
        if (need.length === 0) {
          return;
        }
        const targets = c.send === 'two' ? pickRandom(need, P.gossipK, m.id, t.i) : need;
        sendAll(t, m, targets, false, known);
      });
      return;
    }
    forward(t, m, d.from);
  };

  // v4: a sleeper nobody woke is woken by its user after selfWakeMs; with catch-up `pull` it then asks one awake peer for what it missed (a request and an answer)
  if (c.wake === 'off' || c.wake === 'listeners') {
    for (const t of nodes) {
      if (!t.sleepy || t.kind === 'passive') {
        continue;
      }
      const human = t.kind === 'human';
      const wakeAt = human ? P.humanMinMs + (P.humanMaxMs - P.humanMinMs) * rand('human', t.i) : P.selfWakeMs;
      at(wakeAt, () => {
        // A human opens the machine even if a sender woke it earlier: the session lasts humanSessionMs
        if (human ? t.state === 'dead' || t.state === 'offline' || t.state === 'waking' : t.state !== 'asleep') {
          return;
        }
        t.state = 'awake';
        t.lastAct = human ? now + P.humanSessionMs - P.idleSleepMs : now;
        armSleep(t);
        if (c.catchup !== 'pull') {
          return;
        }
        const peer = pickRandom(peersOf(t.i), N, 'pull', t.i).map((j) => nodes[j]).find((p) => p.state === 'awake');
        if (peer === undefined) {
          return;
        }
        st.msgs += 2;
        st.pulls++;
        const lat = P.latMinMs + (P.latMaxMs - P.latMinMs) * rand('lat', 'pull', t.i);
        at(now + 2 * lat, () => {
          for (const id of peer.ids) {
            if (!t.ids.has(id)) {
              t.ids.add(id);
              // The lg of a pulled event is the id of the peer's record
              consume(t, peer.lgOf.get(id));
            }
          }
        });
      });
    }
  }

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
      if (o.ids.has(e.id) && c.dedupe) {
        return;
      }
      o.ids.add(e.id);
      o.lgOf.set(e.id, e.lg);
      consume(o, e.lg);
      const base = { id: e.id, lg: e.lg, org: e.origin, hops: 0, seen: new Set([e.origin]) };
      if (c.delay === 'stagger') {
        o.known.set(e.id, new Set([e.origin]));
      }
      const peers = peersOf(o.i);
      sendAll(o, base, c.send === 'two' ? pickRandom(peers, P.gossipK, e.id, o.i) : peers, true, base.seen);
    });
  }

  let steps = 0;
  while (heap.size > 0) {
    if (++steps > MAX_STEPS) {
      throw new Error(`runaway simulation: ${cfgKey(c)} ${scenarioId} seed ${seed} passed ${MAX_STEPS} steps`);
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
  // The last machine (the sleeper in the v5 scenarios): how many events it got and how long after their entry
  let lastRecv = 0;
  let lastLatSum = 0;
  for (const [lg, start] of t0) {
    const rec = nodes[N - 1].lg.get(lg);
    if (rec !== undefined) {
      lastRecv++;
      lastLatSum += rec.t - start;
    }
  }
  return {
    key: cfgKey(c), scenario: scenarioId, nodes: N, seed,
    lastRecv, lastLatMs: lastRecv === 0 ? null : lastLatSum / lastRecv,
    dupCons, dupWire: st.dupWire, missed, anyMiss: missed > 0 ? 1 : 0,
    msgsPerEvent: st.msgs / lgCount, pulls: st.pulls, wakes: st.wakes, extraWakes: st.extraWakes, dlq: st.dlq, hopViol: st.hopViol,
    latMs: latN === 0 ? null : latSum / latN, dedupePeak: Math.max(...nodes.map((n) => n.ids.size)), markerBytesMax: st.markerMax, endMs: now,
  };
}
