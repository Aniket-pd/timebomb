import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { main, parseCommand } from '../src/cli.mjs';

async function harness(t) {
  const dir = await mkdtemp(join(tmpdir(), 'timebomb-cli-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const messages = [], calls = [];
  const close = t.mock.fn();
  const review = t.mock.fn();
  const runtime = {
    launchBrowser: async () => ({version: () => 'mock-browser', close}),
    log: text => messages.push(text),
    reviewTeam: (directory, executable) => {
      assert.equal(directory, dir);
      assert.ok(executable);
      return review;
    },
    shift: async options => {
      calls.push(options);
      const rows = options.specs.map(spec => ({
        ...spec, ok: spec.from === spec.to, expected: 'A', actual: spec.from === spec.to ? 'A' : 'B',
        message: 'Saved', status: 200, durationMs: 10, steps: ['saved'], reason: '',
      }));
      rows.forEach(options.onProgress);
      await options.agentReview?.(rows);
      return rows;
    },
  };
  const run = (...args) => main([...args, '--dir', dir], runtime);
  return { run, dir, runtime, messages, calls, close, review };
}

test('help works without launching a browser', async t => {
  const {runtime, messages, close} = await harness(t);
  assert.equal(await main([],runtime), 0);
  assert.equal(await main(['-h'],runtime), 0);
  assert.match(messages[0], /replay/);
  assert.equal(close.mock.callCount(), 0);
});

test('strict argument checks reject invalid flags, IDs and ranges', () => {
  for (const args of [['bad'], ['demo', 'extra'], ['replay'], ['demo','--seeds','1'],
    ['demo','--workers','7'],['run','--seeds','1e3'],['run','--workers','0'],
    ['run','--bogus'],['run','--dir',' '],['run','--seeds','2x'],['bench','--review'],
    ['run','--dir=a','--dir=b']]) {
    assert.throws(() => parseCommand(args));
  }
  assert.equal(parseCommand(['demo']).specs.length, 32);
  assert.equal(parseCommand(['run','--seeds','2']).specs.length, 192);
});

test('interruption closes the browser exactly once and releases the signal handler', async t => {
  const {run,runtime,close,messages} = await harness(t);
  const existing = new Set(process.listeners('SIGINT'));
  runtime.shift = async () => {
    const interrupt = process.listeners('SIGINT').find(fn => !existing.has(fn));
    interrupt();
    throw new Error('Browser closed');
  };
  assert.equal(await run('demo'),130);
  assert.equal(close.mock.callCount(),1);
  assert.match(messages.at(-1), /Resume/);
  assert.equal(process.listenerCount('SIGINT'),existing.size);
});

test('invalid replay exits with usage error before launching Chrome', () => {
  const child = spawnSync(process.execPath, ['src/cli.mjs', 'replay', '../escape'], {encoding:'utf8'});
  assert.equal(child.status,2);
  assert.match(child.stderr, /Invalid replay ID/);
});

test('demo writes evidence and calls review only with explicit flag', async t => {
  const {run,dir,calls,close,review,messages} = await harness(t);
  assert.equal(await run('demo','--review'),0);
  assert.equal(calls[0].concurrency,3);
  assert.equal(review.mock.callCount(),1);
  assert.equal(close.mock.callCount(),1);
  assert.equal(JSON.parse(await readFile(join(dir,'results.json'))).length,32);
  assert.match(await readFile(join(dir,'report.html'),'utf8'), /html/i);
  assert.equal(JSON.parse(await readFile(join(dir,'timing.json'))).count,32);
  assert.ok(messages.some(text=>text.startsWith('file://')));
});

test('replay checks a single case and respects CI exit codes', async t => {
  const {run,calls,review} = await harness(t);
  assert.equal(await run('replay','editor-old-new-typed-5','--fail-on-loss'),1);
  assert.equal(calls[0].specs.length,1);
  assert.equal(calls[0].specs[0].seed,5);
  assert.equal(await run('replay','editor-new-new-typed-5','--fail-on-loss'),0);
  assert.equal(review.mock.callCount(),0);
});

test('bench runs isolated serial and parallel arms and checks parity', async t => {
  const {run,dir,calls,messages} = await harness(t);
  assert.equal(await run('bench','--workers','4'),0);
  assert.deepEqual(calls.map(c=>c.concurrency),[1,4]);
  assert.deepEqual(calls[0].specs,calls[1].specs);
  assert.notEqual(calls[0].dir,calls[1].dir);
  assert.equal((await readdir(dir)).length,1);
  assert.match(messages.at(-1),/Identical verdicts/);
});

test('bench rejects divergent outcomes and closes Chrome on error', async t => {
  const {run,runtime,close} = await harness(t);
  const original = runtime.shift;
  runtime.shift = async options => {
    const rows = await original(options);
    if (options.concurrency > 1) rows[0].ok = false;
    return rows;
  };
  await assert.rejects(run('bench'), /verdicts differ/);
  assert.equal(close.mock.callCount(),1);
});
