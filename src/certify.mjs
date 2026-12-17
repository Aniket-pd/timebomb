import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { verifyRoles, verifyRun } from '../scripts/morning.mjs';
import { makePlan } from './plan.mjs';
import { runFile, readRunDirectory } from './paths.mjs';
import { validatePatch } from './advisor.mjs';

const plan = makePlan();
const read = async (dir, file) => JSON.parse(await readFile(runFile(dir,file),'utf8'));

function getDigest(rows) {
  const hash = createHash('sha256');
  for (const row of rows) hash.update(JSON.stringify(row)).update('\n');
  return hash.digest('hex');
}

function checkTrial(row, index) {
  const spec = plan[index];
  for (const [key, value] of Object.entries(spec)) assert.equal(row[key], value);
  assert.equal(row.status, 200);
  assert.equal(row.message, 'Saved');
  assert.match(row.expected, /\S/);
  assert.equal(typeof row.actual, 'string');
  assert.equal(row.ok, row.expected === row.actual);
}

async function checkRun(dir, reviewed) {
  const rows = await read(dir,'results.json');
  const summary = await read(dir,'verification.json');
  assert.equal(rows.length, plan.length);
  rows.forEach(checkTrial);
  assert.equal(getDigest(rows), summary.digest, 'Results digest mismatch');
  const proof = await verifyRun(dir, {...summary, count:plan.length, firstSeed:1, lastSeed:1});
  assert.equal(proof.controls, 8);
  assert.equal(summary.failedControls, 0);
  assert.equal(summary.inconclusive, 0);
  const losses = rows.filter(r=>!r.ok).map(r=>r.id);
  assert.equal(losses.length, reviewed ? 6 : 0);
  assert.deepEqual(new Set(proof.failures), new Set(losses));
  const {checkpoint,workflowRunId} = await read(dir,'checkpoint.json');
  assert.match(workflowRunId, /^\S+$/);
  assert.equal(checkpoint.phase,'finished');
  assert.equal(checkpoint.state.input.runId,proof.runId);
  assert.equal(checkpoint.state.nodes.verify.content.digest,summary.digest);
  const frozen = rows.map(({id,expected})=>[id, expected]);
  return {runId:proof.runId, workflowRunId, digest:summary.digest, frozen};
}

export async function inspect(dir, baseline) {
  const before = await checkRun(dir, true);
  const proposal = await read(dir,'proposal.json');
  assert.equal(proposal.accepted, true, 'Tirion withheld this proposal. No candidate will run. See proposal.json and reports/.');
  const policy = validatePatch(JSON.stringify(proposal.patch));
  assert.deepEqual(proposal,{accepted:true,decision:'TEST',failures:6,patch:policy});
  await verifyRoles(dir, proposal);
  assert.deepEqual(await read(dir,'agent-review.json'), {runId:before.runId,digest:before.digest});
  const approved = {...before, policy};
  if (!baseline) return approved;
  assert.deepEqual(approved, baseline, 'Baseline changed during replay');
  const fingerprint = createHash('sha256').update(JSON.stringify([proposal.patch,before.frozen])).digest('hex');
  const candidate = readRunDirectory(join(dir, 'candidate-' + fingerprint.slice(0,12)));
  const after = await checkRun(candidate, false);
  assert.notEqual(after.runId, before.runId);
  assert.notEqual(after.workflowRunId, before.workflowRunId);
  assert.deepEqual(after.frozen, before.frozen, 'Changed assertions');
  assert.deepEqual(await read(candidate,'comparison.json'), {
    policy: proposal.patch, fingerprint, cases:plan.length, before:6, after:0, autoMerged:false,
  });
}
