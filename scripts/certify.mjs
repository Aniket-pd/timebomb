import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { temporaryRun, runFile } from '../src/paths.mjs';
import { inspect } from '../src/certify.mjs';

function cleanHead(exec) {
  const git = process.platform === 'win32' ? String.raw`C:\Program Files\Git\cmd\git.exe` : '/usr/bin/git';
  const status = exec(git, ['status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' });
  assert.ok(status.status === 0 && status.stdout === '', 'A clean checkout is required');
  const head = exec(git, ['rev-parse', '--verify', 'HEAD'], { encoding: 'utf8' });
  assert.equal(head.status, 0, 'Could not resolve HEAD');
  const sha = head.stdout.trim();
  assert.match(sha, /^[a-f0-9]{40}$/);
  return sha;
}

async function gate({exec, now, dir, sha, project}, filename) {
  const start = now();
  const res = exec(process.execPath, ['scripts/gate.mjs'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
  const receipt = JSON.parse(res.stdout);
  await writeFile(runFile(dir, filename), JSON.stringify(receipt,null,2), {flag:'wx', mode:0o600});
  assert.equal(res.status, 0, 'Gate command failed');
  assert.equal(receipt.sha, sha);
  assert.equal(receipt.project, project);
  assert.equal(receipt.branch, 'main');
  assert.equal(receipt.status, 'OK');
  assert.equal(receipt.passed, true);
  assert.match(receipt.analysisId, /^\S+$/);
  assert.match(receipt.workflow, /^\S+$/);
  const observed = Date.parse(receipt.observedAt);
  assert.ok(observed >= start && observed <= now(), 'Invalid gate observation time');
  return receipt;
}

export async function certify({exec = spawnSync, now = Date.now, onDirectory = dir => console.error('Fixture evidence directory:', dir)} = {}) {
  const sha = cleanHead(exec);
  const project = process.env.SONAR_PROJECT_KEY || 'Aniket-pd_timebomb';
  const dir = await temporaryRun('certify-');
  onDirectory(dir);
  const context = {exec, now, dir, sha, project};
  const first = await gate(context, 'before.json');
  const demo = exec(process.execPath, ['src/cli.mjs', 'demo', '--review', '--dir', dir], {stdio:'inherit'});
  assert.equal(demo.status, 0, 'Reviewed demo failed');
  const baseline = await inspect(dir);
  const verify = exec(process.execPath, ['scripts/verify.mjs', dir], {stdio:'inherit'});
  assert.equal(verify.status, 0, 'Candidate replay failed');
  await inspect(dir, baseline);
  const last = await gate(context, 'after.json');
  assert.notEqual(last.workflow, first.workflow, 'Reused gate workflow');
  assert.equal(cleanHead(exec), sha, 'HEAD changed during verification');
  return dir;
}

if (import.meta.main) {
  try {
    const dir = await certify();
    console.log('Verified fixture policy only. No merge or deployment. Evidence:', dir);
  } catch (error) {
    console.error('Fixture verification failed.', error.message);
    process.exitCode = 1;
  }
}
