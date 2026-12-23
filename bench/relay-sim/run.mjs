// Runs the relay simulation (v3, options matrix): node bench/relay-sim/run.mjs [--budget-s 600] [--out <dir>]
// One process, one thread, no network. Probes the cost first and stops if it is over the budget, or if the real run goes past 10x its own projection.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { PARAMS, PARAM_SOURCE, SCENARIOS, cfgKey, cfgName, combos, runOne } from './sim.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
};
const budgetS = Number(opt('--budget-s', '600'));
const outDir = opt('--out', fileURLToPath(new URL('./results', import.meta.url)));
const SIZES = [5, 3, 8];
if (!Number.isFinite(budgetS) || budgetS <= 0) {
  throw new Error(`--budget-s must be a positive number of seconds, got ${opt('--budget-s')}`);
}
mkdirSync(outDir, { recursive: true });

const clock = () => Number(process.hrtime.bigint()) / 1e9;
const withNodes = (nodes, extra = {}) => ({ ...PARAMS, nodes, ...extra });
// 200 seeds at N = 5, 100 at N = 3 and N = 8; the burst keeps its own small count
const seedsFor = (n, sid) => (sid === 'S8' ? SCENARIOS[sid].seeds : n === 5 ? SCENARIOS[sid].seeds : Math.min(SCENARIOS[sid].seeds, 100));
const COMBOS = combos();

// Determinism: the same triple must give the same metrics
const probeCfg = COMBOS.find((c) => c.forward === 'cover' && c.delay === 'stagger');
const a = JSON.stringify(runOne(probeCfg, 'S7w', 7, withNodes(5)));
const b = JSON.stringify(runOne(probeCfg, 'S7w', 7, withNodes(5)));
if (a !== b) {
  throw new Error(`the simulation is not deterministic:\n${a}\n${b}`);
}

// Timing probe: 2 seeds (1 for the burst) of every (size, scenario, approach), extrapolated to the real seed counts
let projected = 0;
for (const n of SIZES) {
  for (const sid of Object.keys(SCENARIOS)) {
    const t = clock();
    const probeSeeds = sid === 'S8' ? 1 : 2;
    for (const c of COMBOS) {
      for (let s = 1; s <= probeSeeds; s++) {
        runOne(c, sid, s, withNodes(n));
      }
    }
    projected += ((clock() - t) / probeSeeds) * seedsFor(n, sid);
  }
}
console.log(`probe: ${COMBOS.length} approaches; projected full set ${projected.toFixed(1)} s (budget ${budgetS} s, abort past ${(10 * projected).toFixed(0)} s)`);
if (projected > budgetS) {
  throw new Error(`projected ${projected.toFixed(1)} s is over the budget of ${budgetS} s: stopped before the full set. Raise --budget-s only with the user's approval.`);
}

const rows = [];
const started = clock();
for (const n of SIZES) {
  for (const sid of Object.keys(SCENARIOS)) {
    for (const c of COMBOS) {
      for (let s = 1; s <= seedsFor(n, sid); s++) {
        rows.push(runOne(c, sid, s, withNodes(n)));
      }
    }
    if (clock() - started > 10 * projected) {
      throw new Error(`the run passed 10x its projection (${(10 * projected).toFixed(0)} s) at N=${n} ${sid}: stopped, no file written.`);
    }
  }
}
const elapsed = clock() - started;

// Sanity checks: a failure here is a bug of the model, never a result
for (const r of rows) {
  if (!r.key.endsWith('no-dedupe') && r.scenario !== 'S4b' && r.dupCons !== 0) {
    throw new Error(`model error: ${r.key} ${r.scenario} N=${r.nodes} seed ${r.seed} consumed an event ${r.dupCons + 1} times with a dedupe set`);
  }
}

const idx = new Map();
for (const r of rows) {
  const k = `${r.nodes}|${r.scenario}|${r.key}`;
  let l = idx.get(k);
  if (l === undefined) {
    l = [];
    idx.set(k, l);
  }
  l.push(r);
}
const pick = (n, sid, c) => idx.get(`${n}|${sid}|${cfgKey(c)}`) ?? [];
const mean = (xs) => (xs.length === 0 ? NaN : xs.reduce((p, q) => p + q, 0) / xs.length);
const pct = (xs, p) => {
  if (xs.length === 0) {
    return NaN;
  }
  const s = [...xs].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)];
};
const f = (x, d = 1) => (Number.isNaN(x) ? '-' : x.toFixed(d));
const m = (n, sid, c, key) => mean(pick(n, sid, c).map((r) => r[key]));
const missPct = (n, sid, c) => `${f(100 * m(n, sid, c, 'anyMiss'))} %`;
const lat = (n, sid, c) => pick(n, sid, c).map((r) => r.latMs).filter((x) => x !== null).map((x) => x / 1000);

const day = new Date().toISOString().slice(0, 10);

const legend = `## Legend

### Options (an approach = one value of each)

| option | values | plain meaning |
|---|---|---|
| send | \`all\` / \`two\` | The machine where the event enters first sends it to every other machine (\`all\`) or only to 2 random ones (\`two\`). |
| forward | \`none\` | A machine that receives the event does nothing more. |
| | \`ring\` | It sends the event once to the next machine of a fixed circle (machine i to i+1), unless that is the entry machine. |
| | \`ring2\` | The same to the next AND the previous machine of the circle. |
| | \`random\` | It sends it once to one random other machine (not the sender, not the entry machine). |
| | \`flood\` | It sends it to every other machine except the one it came from. |
| | \`cover\` | It sends it only to machines the marker does not already show as having it (all of them, or 2 of them with \`send = two\`). |
| marker | \`none\` | The message carries nothing about who has the event. |
| | \`delivered\` | It lists the machines whose delivery the sender saw acknowledged (the answers arrive after the next send, so the list is often short). |
| | \`targets\` | It lists every machine the sender is sending to, acknowledged or not. |
| | \`late-targets\` | The entry machine sends no list; a machine that forwards lists its targets. |
| delay | \`0\` / \`stagger\` | A machine forwards at once, or waits (its rank after the entry machine, in the circle) x 2 s and then forwards only to machines no list received meanwhile covers. |
| retry | \`0\` / \`3\` | A failed delivery is never sent again (goes straight to the dead letter queue), or is sent again up to 3 times. |
| dedupe | always on | A machine ignores an event id it already holds, so each machine consumes the event once. Only the row marked "no dedupe set" turns it off, to show what it is worth. |
| wake | always on | A sender wakes a sleeping machine (as \`machine run\` does). Tested off in a side table. |

Old names: A1 = all, A2 = all+cover(delivered), A2t = all+cover(targets), A3 = gossip(targets), A4 = flood, A0 = all+cover(delivered) with no dedupe set, R1 = all+ring, R2 = all+ring2, K1 = all+random, D5 = all+cover(late-targets)+stagger (all with retry 3).

### Columns

| column | plain meaning |
|---|---|
| msgs/event | Messages sent over the network for one event, retries included (at least machines - 1). |
| wire dup | Messages that reached a machine already holding the event; wasted, but harmless with the dedupe set. |
| consumed twice | Times a machine consumed an event beyond the first, averaged over the scenarios below except the burst and the different-key one; 0 means exactly once. |
| lost, normal day | Share of runs of scenario S1 where a machine never got the event (message loss is 1 %). |
| lost, entry dies | The same in S7. |
| lost, WAL resume / time | The same in S7w, then the mean time until the last machine had it. |
| lost, late wake | The same in S3. |
| dead letters | Deliveries given up per event in S6 (one machine off); each is a manual replay for the user. |
| latency | Seconds from entry to the last machine having the event in S1: mean / 95th percentile. A lost message adds 90 s. |
| marker B | Largest message overhead in bytes (80 + 37 per machine listed). |

### Scenarios

| id | plain meaning |
|---|---|
${Object.entries(SCENARIOS).map(([id, s]) => `| ${id} | ${s.title[0].toUpperCase()}${s.title.slice(1)}. |`).join('\n')}

### Which numbers are assumptions

| parameter | value | status |
|---|---|---|
${Object.entries(PARAM_SOURCE).map(([k, v]) => `| ${k} | ${PARAMS[k]} | ${v} |`).join('\n')}

Latency model: each message takes a uniform random time between ${PARAMS.latMinMs} and ${PARAMS.latMaxMs} ms to arrive (assumed, not measured), the answer takes the same time back; the same message gets the same latency whatever the approach. Real \`machine run\` latency (connection, signature, process start) is not measured. Seeds: 200 per scenario at N = 5, 100 at N = 3 and N = 8, 5 for the burst.
`;

function table(n) {
  const head = '| approach | send | forward | marker | delay | retry | msgs/event | wire dup | consumed twice | lost, normal day | lost, entry dies | lost, WAL resume / time | lost, late wake | dead letters | latency s mean / p95 | marker B |\n|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|';
  const lines = COMBOS.map((c) => {
    const twice = mean(['S1', 'S2', 'S3', 'S4', 'S5', 'S6', 'S7', 'S7w'].map((s) => m(n, s, c, 'dupCons')));
    const l = lat(n, 'S1', c);
    const w = lat(n, 'S7w', c);
    return `| ${cfgName(c)} | ${c.send} | ${c.forward} | ${c.marker} | ${c.delay} | ${c.retry} | ${f(m(n, 'S1', c, 'msgsPerEvent'))} | ${f(m(n, 'S1', c, 'dupWire'))} | ${f(twice)} | ${missPct(n, 'S1', c)} | ${missPct(n, 'S7', c)} | ${missPct(n, 'S7w', c)} / ${f(mean(w))} s | ${missPct(n, 'S3', c)} | ${f(m(n, 'S6', c, 'dlq'))} | ${f(mean(l))} / ${f(pct(l, 0.95))} | ${Math.max(...pick(n, 'S1', c).map((r) => r.markerBytesMax))} |`;
  });
  return `${head}\n${lines.join('\n')}`;
}

let md = `# Relay simulation v3: options matrix (${day})\n\nGenerated by \`bench/relay-sim/run.mjs\`: ${rows.length} runs in ${elapsed.toFixed(1)} s on one thread (projected ${projected.toFixed(1)} s), no network. Raw rows: \`${day}_v3_runs.jsonl.gz\`. Each machine consumes an event once (dedupe set); the wire may duplicate. Nothing here is a decision.\n\n${legend}\n`;
for (const n of SIZES) {
  md += `\n## Results for N = ${n} machines (${seedsFor(n, 'S1')} seeds per scenario)\n\nMeans over the seeds; "lost" = share of runs where at least one reachable machine never got the event. Rows: the approach (keyword) and its options, then the metrics.\n\n${table(n)}\n`;
}

md += '\n## Messages per event in S1, by number of machines\n\n| approach | retry | N = 3 machines | N = 5 machines | N = 8 machines |\n|---|---|---|---|---|\n';
for (const c of COMBOS.filter((x) => x.retry === 3 || !x.dedupe)) {
  md += `| ${cfgName(c)} | ${c.retry} | ${[3, 5, 8].map((n) => f(m(n, 'S1', c, 'msgsPerEvent'))).join(' | ')} |\n`;
}

// Wake off, N = 5, a few approaches: shows what the sender's wake is worth
md += '\n## Wake of sleeping machines on or off, N = 5 machines (S2 one sleeper, S3 two sleepers; lost = share of runs where a sleeper never got the event)\n\n| approach | retry | wake on: S2 / S3 | wake off: S2 / S3 |\n|---|---|---|---|\n';
for (const c of COMBOS.filter((x) => x.retry === 3 && x.dedupe && ['none', 'ring', 'flood'].includes(x.forward) && x.send === 'all')) {
  const off = (sid) => {
    const r = [];
    for (let s = 1; s <= 100; s++) {
      r.push(runOne(c, sid, s, withNodes(5, { wake: false })).anyMiss);
    }
    return `${f(100 * mean(r))} %`;
  };
  md += `| ${cfgName(c)} | ${c.retry} | ${missPct(5, 'S2', c)} / ${missPct(5, 'S3', c)} | ${off('S2')} / ${off('S3')} |\n`;
}

writeFileSync(join(outDir, `${day}_v3_runs.jsonl.gz`), gzipSync(`${rows.map((r) => JSON.stringify(r)).join('\n')}\n`));
writeFileSync(join(outDir, `${day}_v3_summary.md`), md);
console.log(`done: ${rows.length} runs in ${elapsed.toFixed(1)} s (projected ${projected.toFixed(1)} s); wrote ${join(outDir, `${day}_v3_summary.md`)}`);
