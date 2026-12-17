import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchBrowser, runTrial, sampleText } from '../src/trial.mjs';
import { parseId } from '../src/plan.mjs';
import { createPool } from '../src/pool.mjs';

let browser;
before(async () => { browser = await launchBrowser(); });
after(async () => { await browser?.close(); });

async function check(id, ok, hooks) {
  const result = await runTrial(browser, parseId(id), hooks);
  assert.equal(result.id, id);
  assert.equal(result.status, 200);
  assert.equal(result.message, 'Saved');
  assert.equal(result.ok, ok, id);
  assert.equal(result.expected === result.actual, ok);
  assert.ok(result.durationMs > 0);
  return result;
}

test('deploying or rolling back mid-edit loses the paragraph despite acknowledgement', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'timebomb-screens-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const result = await check('editor-old-new-typed-1', false, {dir});
  assert.equal(result.expected, 'Keep this paragraph');
  assert.equal(result.actual, 'Original');
  assert.match(result.reason, /mismatch/i);
  const screenshot = await readFile(join(dir, result.id + '.png'));
  assert.equal(screenshot.toString('hex',0,8), '89504e470d0a1a0a');
  const rollback = await check('editor-new-old-typed-2', false, {dir});
  assert.equal(rollback.actual, 'Original');
  assert.equal((await readdir(dir)).length,1);
});

test('controls save correctly on both releases and outside the vulnerable cut', async () => {
  const cases = ['editor-old-old-typed-1', 'editor-new-new-typed-1',
    'editor-old-new-before-1', 'editor-old-new-saved-1'];
  const records = await Promise.all(cases.map(id=>check(id,true)));
  for (const row of records) assert.equal(row.actual,'Keep this paragraph');
});

test('the profile detects a persisted preference change independently of the name', async () => {
  const changed = await check('profile-old-new-typed-1',false);
  assert.equal(changed.expected, 'Ana:false');
  assert.equal(changed.actual, 'Ana:true');
  const same = await check('profile-new-new-typed-1',true);
  assert.equal(same.actual, 'Ana:false');
});

test('forward and reverse compatibility preserve escaped and multiline browser input', async () => {
  const ids = ['editor-old-activate-typed-7','editor-new-prepare-typed-240',
    'profile-prepare-activate-typed-8','profile-activate-prepare-typed-9'];
  const results = await Promise.all(ids.map(id=>check(id,true)));
  assert.match(results[0].actual, /<draft>/);
  assert.match(results[1].actual, /\n/);
  assert.ok(results[1].actual.length >= 2048);
  assert.match(results[2].actual, /"quoted"/);
  assert.match(results[3].actual, /O'Neil/);
  assert.equal(results[0].actual, sampleText(7,'editor'));
});

test('an unpooled run closes both browser contexts including the independent reader', async () => {
  const count = browser.contexts().length;
  const unpooled = {newContext: browser.newContext.bind(browser)};
  const result = await runTrial(unpooled, parseId('profile-new-old-typed-3'));
  assert.equal(result.actual,result.expected);
  assert.equal(browser.contexts().length,count);
});

test('pooled tabs stay separate, return exactly once and are closed at shutdown', async t => {
  const pool = createPool(browser);
  t.after(() => pool.close());
  const first = await pool.acquire();
  assert.notEqual(first.page.context(),first.verifyPage.context());
  first.release();
  first.release();
  const [second, concurrent] = await Promise.all([pool.acquire(), pool.acquire()]);
  assert.equal(second.page, first.page);
  assert.notEqual(second.page, concurrent.page);
  second.release();
  await pool.close();
  concurrent.release();
  assert.ok(first.page.isClosed());
  assert.ok(first.verifyPage.isClosed());
  assert.ok(concurrent.verifyPage.isClosed());
  await assert.rejects(pool.acquire(),/closed/);
});

test('an invalid release surfaces an infrastructure error instead of a false loss', async () => {
  const spec = parseId('editor-old-new-typed-1');
  await assert.rejects(runTrial(browser, {...spec, from: 'unknown'}), /Invalid release/);
});
