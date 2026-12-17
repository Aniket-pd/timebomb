import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { shift } from '../src/shift.mjs';

const specs = ['old', 'new', 'prepare'].map(to => ({
  id: 'editor-old-' + to + '-typed-1', kind: 'editor', from: 'old', to, cut: 'typed', seed: 1
}));

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'timebomb-shift-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function read(dir, file) {
  return JSON.parse(await readFile(join(dir, file), 'utf8'));
}

// Exercise Omega and the durable case store with actual file I/O, independently of Chrome.
async function roundtrip(_, spec, { dir }) {
  const path = join(dir, spec.id + '.txt');
  await writeFile(path, spec.id);
  const actual = await readFile(path, 'utf8');
  return { ...spec, expected: spec.id, actual, ok: actual === spec.id };
}

test('SIGKILL mid-investigation resumes the real Omega workflow without repeating completed work', {timeout: 30000}, async t => {
  const dir = await folder(t);
  const moduleURL = new URL('../src/shift.mjs', import.meta.url);
  const code = `
    import { shift } from ${JSON.stringify(moduleURL.href)};
    import { readFile, writeFile } from 'node:fs/promises';
    import { join } from 'node:path';
    ${roundtrip.toString()}
    const specs = ${JSON.stringify(specs)};
    await shift({dir:process.argv[1], specs, concurrency:1, runTrial:async (...args) => {
      if (args[1].id === specs[1].id) process.kill(process.pid, 'SIGKILL');
      return roundtrip(...args);
    }});
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code, dir], {stdio:'inherit'});
  const [, signal] = await once(child, 'exit');
  assert.equal(signal, 'SIGKILL');
  const before = await read(dir, 'checkpoint.json');
  assert.deepEqual(before.checkpoint.nextNodeIds, ['investigate']);
  const observed = [];
  const results = await shift({dir, specs, concurrency:1, runTrial: async (...args) => {
    observed.push(args[1].id);
    return roundtrip(...args);
  }});
  assert.deepEqual(observed, specs.slice(1).map(x => x.id));
  assert.deepEqual(results.map(x => x.id), specs.map(x => x.id));
  const after = await read(dir, 'checkpoint.json');
  assert.equal(after.checkpoint.phase, 'finished');
  assert.notEqual(before.workflowRunId, after.workflowRunId);
  const audit = (await readFile(join(dir, 'audit.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(new Set(audit.map(e => e.runId)).size, 1);
  assert.equal(audit.filter(e => e.type === 'case.completed').length, specs.length);
  assert.ok(audit.some(e => e.type === 'shift.resumed'));
  assert.deepEqual(await shift({dir, specs, runTrial:assert.fail}), results);
});

test('work is bounded, ordered, verified and reviewed once', async t => {
  const dir = await folder(t);
  let active = 0, peak = 0, reviews = 0;
  const options = {dir, specs, concurrency:2, runTrial: async (...args) => {
    peak = Math.max(peak, ++active);
    const result = await roundtrip(...args);
    active--;
    if (result.to === 'new') return { ...result, ok:false, actual:'original' };
    return result;
  }, agentReview: async results => {
    reviews++;
    assert.deepEqual(results.map(x => x.ok), [true, false, true]);
  }};
  const results = await shift(options);
  assert.equal(peak, 2);
  assert.deepEqual(results.map(r => r.id), specs.map(s => s.id));
  assert.deepEqual(await shift(options), results);
  assert.equal(reviews, 1);
  await assert.rejects(shift({...options, specs:specs.slice(1)}), /manifest/i);
  await writeFile(join(dir, 'cases', specs[0].id + '.json'), '{}');
  await assert.rejects(shift(options), /invalid|mismatch|corrupt/i);
});

test('contradictory evidence fails closed, with no success marker', async t => {
  const dir = await folder(t);
  await assert.rejects(shift({dir, specs, runTrial: async (_, spec) =>
    ({ ...spec, ok:true, expected:'a', actual:'b' })
  }));
  await assert.rejects(read(dir, 'done.json'), {code:'ENOENT'});
});

test('unsafe IDs, repeated IDs and zero concurrency are rejected', async t => {
  const dir = await folder(t);
  for (const override of [{specs:[{...specs[0], id:'../escape'}]}, {specs:[specs[1],specs[1]]}, {concurrency:0}]) {
    await assert.rejects(shift({dir, specs, runTrial:roundtrip, ...override}));
  }
});

test('a failed review resumes at verification, without repeating trials or leaking callback data', async t => {
  const dir = await folder(t);
  const review = async () => { throw new Error('review temporarily offline'); };
  const single = [{ ...specs[0], kind:'custom', id:'custom-1' }];
  const options = {dir, specs:single, runTrial:roundtrip, agentReview:review};
  await assert.rejects(shift(options), /workflow failed/);
  await assert.rejects(read(dir,'done.json'), {code:'ENOENT'});
  const results = await shift({...options, runTrial:assert.fail, agentReview:async rows => {
    assert.equal(rows[0].kind, 'custom');
  }});
  assert.equal(results.length, 1);
  const audit = await readFile(join(dir, 'audit.jsonl'), 'utf8');
  assert.ok(!audit.includes('review temporarily offline'));
  assert.equal((await read(dir, 'agent-review.json')).digest, (await read(dir, 'done.json')).digest);
});

test('only one process can own a live shift directory', async t => {
  const dir = await folder(t);
  const options = {dir, specs, runTrial:roundtrip, concurrency:1};
  await shift({...options, agentReview:async () => {
    await assert.rejects(shift(options), /locked/);
  }});
});

test('a killed worker between rename and audit recovers evidence exactly once', {timeout:60000}, async t=>{
  const dir = await folder(t);
  const target = join(dir,'cases',specs[0].id+'.json');
  // Intercept the rename in a disposable child only, immediately after the actual disk write.
  const script = `
    import fs from 'node:fs/promises';
    import {shift} from ${JSON.stringify(new URL('../src/shift.mjs',import.meta.url).href)};
    const rename = fs.rename;
    fs.rename = async (from,to)=>{
      await rename(from,to);
      if (to === process.argv[2]) process.kill(process.pid,'SIGKILL');
    };
    await shift({dir:process.argv[1], specs:${JSON.stringify(specs)}, concurrency:1,
      runTrial:async (_,spec)=>({...spec,ok:false,expected:'draft',actual:'empty'})});
  `;
  const child=spawn(process.execPath,['--input-type=module','-e',script,dir,target],{stdio:'inherit'});
  const [,signal]=await once(child,'exit');
  assert.equal(signal,'SIGKILL');
  const audit=async()=> (await readFile(join(dir,'audit.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal((await read(dir,'cases/'+specs[0].id+'.json')).ok,false);
  assert.equal((await audit()).filter(e=>e.type==='case.completed').length,0);
  const resumedAt=Date.now();
  await shift({dir,specs,runTrial:async(...args)=>{
    assert.notEqual(args[1].id,specs[0].id);
    return roundtrip(...args);
  }});
  await shift({dir,specs,runTrial:assert.fail});
  const events=await audit();
  const completed=events.filter(e=>e.type==='case.completed');
  assert.equal(completed.length,specs.length);
  const recovered=completed.filter(e=>e.recovered);
  assert.equal(recovered.length,1);
  const [entry]=recovered;
  assert.equal(entry.caseId,specs[0].id);
  assert.equal(entry.ok,false);
  assert.equal('durationMs' in entry,false);
  assert.ok(Date.parse(entry.timestamp)>=resumedAt);
  assert.equal(entry.workflowRunId,events.find(e=>e.type==='shift.resumed').workflowRunId);
});
