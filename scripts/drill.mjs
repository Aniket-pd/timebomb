import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { temporaryRun } from '../src/paths.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const dir = await temporaryRun('drill-');
const args = ['src/cli.mjs', 'demo', '--workers', '1', '--dir', dir];
const audit = path.join(dir, 'audit.jsonl');
const log = message => console.log(new Date().toISOString(), message);

async function pullPlug(child) {
  while (child.exitCode === null && child.signalCode === null) {
    await wait(15);
    const text = await readFile(audit, 'utf8').catch(error => {
      if (error.code === 'ENOENT') return '';
      throw error;
    });
    const events = text.split('\n').slice(0,-1).map(JSON.parse);
    const count = events.filter(e => e.type === 'case.completed').length;
    if (count >= 3 && events.at(-1)?.type === 'case.started') {
      log(count + ' complete. Interrupting ' + events.at(-1).caseId);
      assert.ok(child.kill('SIGKILL'), 'Could not interrupt the worker');
      return;
    }
  }
  throw new Error('Worker exited before interruption');
}

async function run(interrupt) {
  const child = spawn(process.execPath, args, { stdio: 'inherit', timeout: 90000, killSignal: 'SIGKILL' });
  const exit = once(child, 'exit');
  try {
    if (interrupt) await pullPlug(child);
    const [code, signal] = await exit;
    return { code, signal };
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  }
}

function verify(events) {
  const completed = new Set();
  for (const event of events) {
    if (event.type === 'case.started' || event.type === 'case.completed') {
      assert.ok(!completed.has(event.caseId), 'Repeated completed ID ' + event.caseId);
    }
    if (event.type === 'case.completed') completed.add(event.caseId);
  }
  assert.equal(completed.size, 32);
  const resumed = events.find(e => e.type === 'shift.resumed');
  const handoff = events.find(e => e.type === 'investigate.handoff');
  assert.ok(resumed?.previousWorkflowRunId, 'Missing resumed workflow');
  assert.notEqual(resumed.workflowRunId, resumed.previousWorkflowRunId);
  assert.ok(handoff?.reused >= 3, 'No completed work reused');
  log('Omega resumed ' + resumed.previousWorkflowRunId);
  log('Reused ' + handoff.reused + ' completed checks. No completed case restarted.');
}

log('Pull-the-plug test in ' + path.relative(process.cwd(),dir));
const first = await run(true);
assert.equal(first.signal, 'SIGKILL');
log('Confirmed SIGKILL. Restarting the same command.');
const second = await run(false);
assert.equal(second.code, 0);
verify((await readFile(audit, 'utf8')).trim().split('\n').map(JSON.parse));
const done = JSON.parse(await readFile(path.join(dir, 'done.json'), 'utf8'));
assert.equal(done.count, 32);
assert.equal(done.failedControls, 0);
assert.equal(done.regressions, 6);
log('32 checks, 0 failed controls, 6 regressions. See ' + path.relative(process.cwd(),audit));
