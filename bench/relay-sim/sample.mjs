// Prints the raw metrics of one seed for every variant of a scenario, to check the model by eye: node bench/relay-sim/sample.mjs [scenario] [seed]
import { VARIANTS, runOne } from './sim.mjs';

const scenario = process.argv[2] ?? 'S1';
const seed = Number(process.argv[3] ?? '1');
for (const v of VARIANTS) {
  console.log(JSON.stringify(runOne(v, scenario, seed)));
}
