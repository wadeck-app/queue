// Prints the raw metrics of one seed for every approach in a scenario, to check the model by eye: node bench/relay-sim/sample.mjs [scenario] [seed] [nodes]
import { PARAMS, cfgKey, combos, runOne } from './sim.mjs';

const scenario = process.argv[2] ?? 'S1';
const seed = Number(process.argv[3] ?? '1');
const nodes = Number(process.argv[4] ?? '5');
for (const c of combos().filter((x) => x.retry === 3)) {
  const r = runOne(c, scenario, seed, { ...PARAMS, nodes });
  console.log(`${cfgKey(c).padEnd(34)} msgs=${r.msgsPerEvent} dupWire=${r.dupWire} missed=${r.missed} dlq=${r.dlq} lat=${r.latMs === null ? '-' : Math.round(r.latMs)}ms marker=${r.markerBytesMax}`);
}
