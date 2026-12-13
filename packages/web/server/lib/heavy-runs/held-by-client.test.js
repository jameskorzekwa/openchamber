import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import { openHeavyRuns } from './queue.js';

const HEAVY = fileURLToPath(new URL('../../../bin/heavy.cjs', import.meta.url));
const NODE = process.versions.bun ? 'node' : process.execPath;

// The CLI reads this computer's load and memory. A busy test runner must not decide whether a test is admitted.
const CALM_HOST = `
import fs from 'node:fs';
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
const read = fs.readFileSync;
fs.readFileSync = (file, ...rest) => file === '/proc/meminfo'
  ? 'MemAvailable: 999999999 kB\\nSwapTotal: 0 kB\\nSwapFree: 0 kB\\n'
  : read(file, ...rest);
os.loadavg = () => [0, 0, 0];
syncBuiltinESMExports();
`;

// A server process that holds a ticket the documented way and reports on stdout.
const CLIENT = `
const { spawn } = require('node:child_process');
const [heavy, label] = process.argv.slice(1);
const holder = spawn(process.execPath, [heavy, 'run', label, '--', 'cat'], { stdio: ['pipe', 'pipe', 'ignore'] });
holder.stdin.write('held\\n');
holder.stdout.once('data', () => console.log('admitted'));
console.log('asked');
`;

describe.skipIf(process.platform === 'win32')('a ticket held by a running server process', () => {
  let home;
  let env;
  let queue;
  let children;

  beforeEach(() => {
    home = mkdtempSync(path.join(tmpdir(), 'oc-heavy-held-'));
    const calm = path.join(home, 'calm-host.mjs');
    writeFileSync(calm, CALM_HOST);
    env = { ...process.env, HOME: home, NODE_OPTIONS: `--import=${pathToFileURL(calm).href}` };
    queue = openHeavyRuns({ dir: path.join(home, '.openchamber', 'heavy-runs'), pressure: () => null });
    queue.setCapacity(1);
    children = [];
  });

  afterEach(() => {
    for (const child of children) child.kill('SIGKILL');
    queue.close();
    rmSync(home, { recursive: true, force: true });
  });

  const start = (args, stdio) => {
    const child = spawn(NODE, args, { env, stdio });
    children.push(child);
    return child;
  };

  const rows = () => queue.list().map(({ label, state }) => `${label} ${state}`);
  const eventually = (expected) => expect.poll(rows, { timeout: 15_000 }).toEqual(expected);

  /** What a server does around one check: admitted resolves on the echo, release closes the pipe. */
  const hold = (label) => {
    const child = start([HEAVY, 'run', label, '--', 'cat'], ['pipe', 'pipe', 'ignore']);
    child.stdin.on('error', () => undefined);
    child.stdin.write('held\n');
    return { child, admitted: once(child.stdout, 'data'), ended: once(child, 'exit'), release: () => child.stdin.end() };
  };

  const runCheck = async (script, timeout) => {
    const check = spawn(NODE, ['-e', script], { timeout, killSignal: 'SIGKILL', stdio: 'ignore' });
    children.push(check);
    const [code, signal] = await once(check, 'exit');
    return code ?? signal;
  };

  test.each([
    ['passes', 'process.exit(0)', undefined, 0],
    ['fails', 'process.exit(3)', undefined, 3],
    ['times out', 'setInterval(() => {}, 1000)', 500, 'SIGKILL'],
  ])('lasts until a check that %s has ended', async (_name, script, timeout, outcome) => {
    const first = hold('go-test');
    await first.admitted;
    const second = hold('go-vet');
    await eventually(['go-test running', 'go-vet waiting']);
    expect(await runCheck(script, timeout)).toBe(outcome);
    expect(rows()).toEqual(['go-test running', 'go-vet waiting']);
    first.release();
    await second.admitted;
    expect(rows()).toEqual(['go-vet running']);
    second.release();
    await eventually([]);
  });

  test('is given back when the server process is killed during a check', async () => {
    const client = start(['-e', CLIENT, HEAVY, 'go-test'], ['ignore', 'pipe', 'ignore']);
    let output = '';
    client.stdout.on('data', (chunk) => { output += chunk; });
    await expect.poll(() => output, { timeout: 15_000 }).toContain('admitted');
    expect(rows()).toEqual(['go-test running']);
    client.kill('SIGKILL');
    await eventually([]);
  });

  test('a place whose server was killed while waiting passes to the next in line', async () => {
    const first = hold('build');
    await first.admitted;
    const client = start(['-e', CLIENT, HEAVY, 'go-test'], ['ignore', 'pipe', 'ignore']);
    await eventually(['build running', 'go-test waiting']);
    client.kill('SIGKILL');
    const last = hold('suite');
    await eventually(['build running', 'go-test waiting', 'suite waiting']);
    first.release();
    await last.admitted;
    expect(rows()).toEqual(['suite running']);
    last.release();
    await eventually([]);
  });

  test('a killed holder frees the slot and its exit tells the server', async () => {
    const held = hold('go-test');
    await held.admitted;
    held.child.kill('SIGKILL');
    expect(await held.ended).toEqual([null, 'SIGKILL']);
    expect(rows()).toEqual([]);
  });

  test('a server that stops waiting leaves the queue without being admitted', async () => {
    const first = hold('build');
    await first.admitted;
    const cancelled = hold('go-test');
    await eventually(['build running', 'go-test waiting']);
    cancelled.child.kill('SIGKILL');
    await cancelled.ended;
    expect(rows()).toEqual(['build running']);
    first.release();
    await eventually([]);
  });
});
