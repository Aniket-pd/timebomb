import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, rm, symlink, writeFile} from 'node:fs/promises';
import {join, relative} from 'node:path';
import {artifactFile, journeyModule, readRunDirectory, runDirectory, runFile, temporaryRun} from '../src/paths.mjs';

async function fixture(t) {
  const root = await temporaryRun('paths-');
  t.after(() => rm(root, {recursive:true, force:true}));
  return root;
}

test('allow nested paths and absolute paths only beneath checkout/runs', async t => {
  const root = await fixture(t);
  const dir = join(root, 'night-123', 'batch-0');
  assert.equal(runDirectory(relative(process.cwd(), dir)), dir);
  assert.equal(runDirectory(dir), dir);
  assert.equal(runFile(dir, 'cases', 'editor.json'), join(dir,'cases','editor.json'));
  assert.equal(artifactFile('morning.html'), join(process.cwd(), 'artifacts','morning.html'));
  for (const raw of ['runs', 'runs-other/demo', '.', 'runs/../runs/demo', '../demo',
    'runs/a\\..\\b', 'runs/demo\n', 'runs/demo\0', ' ', '/tmp/demo', 'test', null]) {
    assert.throws(() => runDirectory(raw));
  }
  assert.throws(() => runFile(dir, '../other.json'));
  assert.throws(() => runFile(dir, '/tmp/report.html'));
  assert.throws(() => artifactFile('../runs/escape'));
  await assert.rejects(temporaryRun('../'));
});

test('reject directory and leaf symlinks including dangling outputs', async t => {
  const root = await fixture(t);
  const other = await fixture(t);
  const folder = join(root, 'batch-0');
  await mkdir(folder);
  await symlink(other,join(folder,'cases'),'dir');
  await symlink(join(other,'absent.json'), join(root,'receipt.json'),'file');
  assert.throws(() => runDirectory(root), /ymbolic/);
  assert.throws(() => runDirectory(join(folder,'cases','nested')), /symbolic/);
  assert.throws(() => runFile(root,'batch-0/cases/1.json'), /symbolic/);
  assert.throws(() => runFile(root,'receipt.json'), /symbolic/);
  assert.equal(readRunDirectory(root), root);
  assert.equal(runFile(root,'safe.json'), join(root,'safe.json'));
  await writeFile(join(root,'safe.json'),'{}');
  assert.throws(() => runFile(root,'safe.json','nested'), /file type/);
});

test('journey modules must be trusted checkout files, outside generated or vendor trees', async t => {
  const root = await fixture(t);
  const file = join(root, 'bad.mjs');
  await writeFile(file, 'throw new Error("never load");');
  assert.equal(journeyModule('examples/journey.mjs'),join(process.cwd(),'examples/journey.mjs'));
  for (const name of [file, 'examples/../examples/journey.mjs', '/tmp/elsewhere.mjs', 'package.json', 'examples/missing.mjs']) {
    assert.throws(() => journeyModule(name));
  }
});
