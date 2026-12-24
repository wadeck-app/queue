// Real-peer test of the remote mode (QUEUE-1): ONE event pushed on a peer with `machine run ... queue push --stdin`, seen by `queue wait --remote`.
// Usage: node bench/remote-real/run.mjs <peer> [--check-only]
// Needs the set of `queue remote manifest` signed on the peer (the script checks it first and says what is missing). No loop, no repetition:
// at most 1 `queue --version`, 1 push and 2 wait slices run on the peer, under 2 minutes in total. Nothing is installed or written on the peer.
import { spawn, spawnSync } from 'node:child_process';

const peer = process.argv[2];
const checkOnly = process.argv.includes('--check-only');
if (peer === undefined || peer.startsWith('--')) {
  console.error('Usage: node bench/remote-real/run.mjs <peer> [--check-only]');
  process.exit(4);
}

function fail(message) {
  console.error(`[fail] ${message}`);
  process.exit(1);
}

function run(command, args, input) {
  const result = spawnSync(command, args, { encoding: 'utf-8', input, timeout: 120_000, shell: process.platform === 'win32' && command === 'queue' });
  if (result.error) {
    fail(`${command} ${args.join(' ')} could not run: ${result.error.message}`);
  }
  return result;
}

// 1. The set must be granted: every entry allowed, else say which one waits
const manifest = run('queue', ['remote', 'manifest', '--cli-foreground']);
if (manifest.status !== 0) {
  fail(`queue remote manifest failed: ${manifest.stderr}`);
}
// Exit 0 only when every entry is allowed (batch-allow --wait polls the status; 4 partly allowed, 5 denied, 6 expired, 7 withdrawn, 8 nothing allowed)
const status = run('machine', ['batch-allow', peer, '--manifest', '-', '--shell', 'sh', '--status', '--wait', '10s'], manifest.stdout);
process.stdout.write(status.stdout);
if (status.status !== 0) {
  fail(`the set is not fully allowed on ${peer} (machine batch-allow exit ${status.status}: 0 allowed, 4 partly, 5 denied, 6 expired, 7 withdrawn, 8 nothing allowed yet, 255 unreachable or too old). ${status.stderr}\nFix: send the set (queue remote manifest | machine batch-allow ${peer} --manifest - --shell sh), then the admin signs it: machine requests ${peer}, machine admin allow-set ${peer} <set-id> --all-entries`);
}
if (checkOnly) {
  console.log('[ok] set allowed, nothing run (--check-only)');
  process.exit(0);
}

// 2. The peer's queue: its version, from the command that is already allowed
const version = run('machine', ['run', peer, '--no-wait', '--no-wake', '--shell', 'sh', '--', 'queue', '--version']);
if (version.status !== 0) {
  fail(`'queue --version' on ${peer} failed (exit ${version.status}): ${version.stderr || version.stdout}`);
}
console.log(`[ok] queue on ${peer}: ${version.stdout.trim()}`);

// 3. One wait (remote) and one push on the peer
const event = `remote.test.t${Date.now()}`;
const probe = { probe: 'remote-test', from: 'queue-owner', n: 1 };
const startedAt = Date.now();
const waiter = spawn('queue', ['wait', event, '--remote', peer, '--since', '1m', '--timeout', '55s', '--name', 'queue-owner.remote-test', '--json', '--cli-foreground'], { shell: process.platform === 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
let err = '';
waiter.stdout.on('data', (chunk) => { out += chunk; });
waiter.stderr.on('data', (chunk) => { err += chunk; });
const finished = new Promise((resolve) => waiter.on('close', resolve));

// Let the first slice reach the peer before the event exists: the case the wait is for
await new Promise((resolve) => setTimeout(resolve, 4000));
const push = run('machine', ['run', peer, '--no-wait', '--no-wake', '--shell', 'sh', '--stdin', '-', '--', 'queue', 'push', event, '--stdin', '--cli-foreground'], JSON.stringify(probe));
console.log(`[push] exit ${push.status} ${((Date.now() - startedAt) / 1000).toFixed(1)}s ${push.stdout.trim()} ${push.stderr.trim()}`);
if (push.status !== 0) {
  waiter.kill();
  fail(`the push on ${peer} failed (exit ${push.status}): ${push.stderr || push.stdout}. 'refused:input-not-allowed' means the push entry was signed without --stdin json (sign the set from 'queue remote manifest').`);
}

const code = await finished;
console.log(`[wait] exit ${code} after ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
if (code !== 0) {
  fail(`the remote wait did not match (exit ${code}; 0 matched, 2 timeout, 1 machine failure): ${err.trim() || out.trim()}`);
}
const document = JSON.parse(out);
if (document.matched !== true || document.remote !== peer) {
  fail(`unexpected wait answer: ${out.trim()}`);
}
console.log(`[ok] the event ${event} pushed on ${peer} was seen by 'queue wait --remote' (payload ${JSON.stringify(document.payload ?? document.event?.payload ?? null)})`);
