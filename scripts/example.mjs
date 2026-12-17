import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { runDirectory, runFile } from '../src/paths.mjs';
import { createStore, startBuild } from '../examples/editor.mjs';

const { values } = parseArgs({
  options: {
    dir: { type: 'string' },
    fixed: { type: 'boolean', default: false },
  },
});

const outDir = runDirectory(values.dir ?? `runs/example-${Date.now()}`);

async function check(s1, s2) {
  console.log(`Local editor releases · ${s1.url} and ${s2.url}`);
  const child = spawn(process.execPath, [
    'scripts/check.mjs',
    '--old', s1.url,
    '--new', s2.url,
    '--journey', 'examples/journey.mjs',
    '--dir', outDir,
  ], { stdio: 'inherit' });
  const stop = () => child.kill('SIGTERM');
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    const [code] = await once(child, 'exit');
    if (code !== (values.fixed ? 0 : 2)) throw new Error('Unexpected check result. Inspect the output above.');
  } finally {
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

async function verify() {
  const rows = JSON.parse(await readFile(runFile(outDir, 'results.json'), 'utf8'));
  const summary = JSON.parse(await readFile(runFile(outDir, 'verification.json'), 'utf8'));
  const lost = values.fixed ? [] : ['old-new-typed-1','new-old-typed-1'];
  if (rows.length !== 12 || new Set(rows.map(r => r.id)).size !== 12 ||
      summary.regressions !== lost.length || summary.kept !== 12 - lost.length) {
    throw new Error('Unexpected result counts. Inspect the report.');
  }
  for (const row of rows) {
    if (row.message !== 'Saved' || row.status !== 200 || row.ok === lost.includes(row.id) ||
        row.ok !== (row.expected === row.actual)) {
      throw new Error('Unexpected outcome for ' + row.id);
    }
  }
  console.log(values.fixed ? 'Both releases accepted both field names. All edits survived.'
    : 'Reproduced two false saves. Run npm run example -- --fixed to verify the repair.');
}

async function main() {
  await mkdir(outDir, {recursive:true});
  if ((await readdir(outDir)).length) throw new Error('Choose a new or empty example directory.');
  const db = createStore();
  const builds = [];
  try {
    builds.push(await startBuild(db, 'body', values.fixed));
    builds.push(await startBuild(db, 'content', values.fixed));
    await check(...builds);
    await verify();
  } finally {
    await Promise.all(builds.map(build => build.close()));
    db.close();
  }
}

try {
  await main();
} catch (error) {
  console.error('Example failed. ' + error.message);
  process.exitCode = 1;
}
