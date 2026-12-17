import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {readFile, rm} from 'node:fs/promises';
import {temporaryRun} from '../src/paths.mjs';
import {join} from 'node:path';

async function runExample(t, ...flags) {
  const dir = await temporaryRun('example-');
  t.after(() => rm(dir, {recursive:true, force:true}));
  const args = ['scripts/example.mjs', '--dir', dir, ...flags];
  const {stdout} = await promisify(execFile)(process.execPath, args, {timeout:90_000});
  assert.match(stdout, /report\.html/);
  const rows = JSON.parse(await readFile(join(dir,'results.json'), 'utf8'));
  assert.equal(rows.length,12);
  assert.equal(new Set(rows.map(r=>r.id)).size,12);
  const report = await readFile(join(dir,'report.html'),'utf8');
  assert.match(report, /Timebomb/i);
  for (const row of rows) {
    assert.equal(row.kind, 'custom');
    assert.equal(row.message, 'Saved');
    assert.equal(row.status, 200);
    assert.equal(row.expected, 'Draft 1 — keep this paragraph.');
    assert.equal(row.ok, row.expected === row.actual);
  }
  return {rows, args};
}

test('two real HTTP builds expose only the two cross-release false saves and keep the evidence', async t => {
  const {rows, args} = await runExample(t);
  const losses = rows.filter(row => !row.ok).map(row => row.id).sort();
  assert.deepEqual(losses, ['new-old-typed-1', 'old-new-typed-1']);
  await assert.rejects(promisify(execFile)(process.execPath, args), {code:1});
});

test('accepting both draft field names preserves edits through deployment and rollback', async t => {
  const {rows} = await runExample(t, '--fixed');
  assert.ok(rows.every(row => row.ok));
});
