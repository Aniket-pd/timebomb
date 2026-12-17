import {
  AgentWorkflowRunner,
  FileOmegaDurableTaskJournalStore,
  OmegaRuntime,
  ToolRegistry,
  tool,
  inputStep,
  outputStep,
  toolStep,
  defineWorkflow,
} from '@future-agi/omega-core';
import fs from 'node:fs/promises';
import path from 'node:path';

import { appendFileSync, readFileSync, existsSync, createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { randomUUID, createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

function hashRows(rows) {
  const digest = createHash('sha256');
  for (const row of rows) digest.update(JSON.stringify(row)).update('\n');
  return digest.digest('hex');
}
const read = file => JSON.parse(readFileSync(file, 'utf8'));

async function saveAtomic(file, value) {
  await fs.writeFile(file + '.tmp', JSON.stringify(value), { mode: 0o600 });
  await fs.rename(file + '.tmp', file);
}

function validatePlan(specs, concurrency) {
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64) {
    throw new RangeError('Invalid concurrency');
  }
  if (!Array.isArray(specs) || specs.length === 0) throw new Error('Empty shift');
  const ids = new Set();
  for (const { id, kind } of specs) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,179}$/.test(id) || !kind) {
      throw new Error('Invalid trial identifier');
    }
    if (ids.has(id.toLowerCase())) throw new Error('Duplicate trial identifier');
    ids.add(id.toLowerCase());
  }
}

async function openManifest({ dir, specs, agentReview }) {
  const manifestPath = path.join(dir, 'manifest.json');
  const plan = { specs, review: Boolean(agentReview) };
  if (existsSync(manifestPath)) {
    const manifest = read(manifestPath);
    if (!manifest.runId || manifest.review !== plan.review || hashRows(specs) !== hashRows(manifest.specs)) {
      throw new Error('Shift manifest mismatch. Choose a new run directory.');
    }
    return manifest.runId;
  }
  const runId = randomUUID();
  await saveAtomic(manifestPath, { runId, ...plan });
  return runId;
}

function check(spec, result) {
  if (result?.id !== spec.id || result.kind !== spec.kind || typeof result.ok !== 'boolean') {
    throw new Error('Invalid case record for ' + spec.id);
  }
  for (const key of ['from', 'to', 'cut', 'seed']) {
    if (key in result && result[key] !== spec[key]) throw new Error('Case mismatch for ' + spec.id);
  }
  if (result.ok && result.expected !== result.actual) throw new Error('Contradictory success: ' + spec.id);
  if (!result.ok && result.status >= 200 && result.status < 300 && result.actual === result.expected) {
    throw new Error('Contradictory mismatch: ' + spec.id);
  }
  return result;
}

const caseFile = (ctx, spec) => path.join(ctx.casesDir, spec.id + '.json');

async function executeCase(ctx, spec) {
  const start = performance.now();
  ctx.log('case.started', { caseId: spec.id });
  try {
    const result = await ctx.runTrial(ctx.browser, spec, { dir: ctx.dir });
    await saveAtomic(caseFile(ctx, spec), check(spec, result));
    ctx.log('case.completed', { caseId: spec.id, ok: result.ok, durationMs: Math.round(performance.now() - start) });
    await ctx.onProgress(result);
  } catch (error) {
    ctx.log('case.failed', { caseId: spec.id });
    throw error;
  }
}

// A SIGKILL can land after the case rename but before the completion log append.
async function recoverCompletions(ctx, files) {
  if (!ctx.previousId || !files.size) return;
  const started = new Set(), completed = new Set();
  const rl = createInterface({ input: createReadStream(path.join(ctx.dir, 'audit.jsonl')) });
  for await (const line of rl) {
    const { type, caseId, runId } = JSON.parse(line);
    if (runId !== ctx.runId) continue;
    if (type === 'case.started') started.add(caseId);
    else if (type === 'case.completed') completed.add(caseId);
  }
  for (const spec of ctx.specs) {
    if (!files.has(spec.id + '.json') || completed.has(spec.id)) continue;
    if (!started.has(spec.id)) throw new Error('Orphaned case file: ' + spec.id);
    const result = check(spec, read(caseFile(ctx, spec)));
    ctx.log('case.completed', { caseId: spec.id, ok: result.ok, recovered: true });
  }
}

async function investigate(ctx) {
  const complete = new Set(await fs.readdir(ctx.casesDir));
  await recoverCompletions(ctx, complete);
  let next = 0, reused = 0, failure;
  async function worker() {
    while (!failure && next < ctx.specs.length) {
      const spec = ctx.specs[next++];
      if (complete.has(spec.id + '.json')) {
        reused++;
        continue;
      }
      return executeCase(ctx, spec).then(worker, error => { failure = error; });
    }
  }
  await Promise.all(Array.from({ length: Math.min(ctx.specs.length, ctx.concurrency) }, worker));
  if (failure) throw failure;
  const summary = { count: ctx.specs.length, reused };
  ctx.log('investigate.handoff', summary);
  return summary;
}

function baselineKey(spec, release) {
  return JSON.stringify([spec.kind, spec.seed, spec.cut, release]);
}

function summarize(specs, results) {
  const controls = new Map();
  specs.forEach((s, i) => {
    if (s.from === s.to) controls.set(baselineKey(s, s.from), results[i].ok);
  });
  const counts = { count: results.length, kept: 0, failedControls: 0, regressions: 0, inconclusive: 0 };
  results.forEach((r, i) => {
    const s = specs[i];
    if (r.ok) counts.kept++;
    else if (s.from === s.to) counts.failedControls++;
    else if (r.status === 'error') counts.inconclusive++;
    else if ([s.from, s.to].every(v => controls.get(baselineKey(s, v)))) counts.regressions++;
    else counts.inconclusive++;
  });
  return { ...counts, digest: hashRows(results) };
}

function loadEvidence(ctx) {
  const results = ctx.specs.map(spec => check(spec, read(caseFile(ctx, spec))));
  return { results, summary: summarize(ctx.specs, results) };
}

async function verify(ctx) {
  const { results, summary } = loadEvidence(ctx);
  await saveAtomic(path.join(ctx.dir, 'verification.json'), summary);
  ctx.log('verify.completed', summary);
  const receipt = path.join(ctx.dir, 'agent-review.json');
  if (ctx.agentReview && (!existsSync(receipt) || read(receipt).digest !== summary.digest)) {
    ctx.log('review.started');
    await ctx.agentReview(results);
    await saveAtomic(receipt, { runId: ctx.runId, digest: summary.digest });
    ctx.log('review.completed');
  }
  ctx.evidence = { results, summary };
  return summary;
}

function createRunner(ctx) {
  const tools = new ToolRegistry();
  tools.register(tool({
    name: 'investigate', description: 'Run isolated browser trials and hand off persisted evidence',
    inputSchema: {}, annotations: { idempotent: true }, execute: () => investigate(ctx)
  }));
  tools.register(tool({
    name: 'verify', description: 'Validate stored observations against same-release controls',
    inputSchema: {}, annotations: { idempotent: true }, execute: () => verify(ctx)
  }));
  return new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools }),
    journal: { store: new FileOmegaDurableTaskJournalStore(path.join(ctx.dir, 'journal.json')), runId: ctx.runId },
    onEvent: async e => {
      ctx.workflowRunId = e.workflowRunId;
      if (e.kind === 'workflow.started') {
        const type = ctx.previousId ? 'shift.resumed' : 'shift.started';
        ctx.log(type, { count: ctx.specs.length, previousWorkflowRunId: ctx.previousId });
      }
      if (e.kind === 'workflow.checkpointed') {
        await saveAtomic(ctx.checkpointPath, { workflowRunId: e.workflowRunId, checkpoint: e.checkpoint });
        ctx.log(e.kind, { phase: e.checkpoint.phase, superstep: e.checkpoint.superstep });
      }
    }
  });
}

async function runGraph(ctx, checkpoint) {
  if (checkpoint?.phase === 'finished') return checkpoint.state.nodes.verify?.content;
  const runner = createRunner(ctx);
  const input = { runId: ctx.runId, count: ctx.specs.length };
  const state = await (checkpoint
    ? runner.resume(wf, { input: checkpoint.state.input }, { checkpoint })
    : runner.run(wf, { input }));
  if (state.status !== 'succeeded') {
    ctx.log('shift.failed', { status: state.status });
    throw new Error('Omega workflow ' + state.status + ': ' + (state.output?.error ?? 'unknown'));
  }
  return state.output;
}

async function runShift(ctx) {
  ctx.runId = await openManifest(ctx);
  ctx.checkpointPath = path.join(ctx.dir, 'checkpoint.json');
  const donePath = path.join(ctx.dir, 'done.json');
  const saved = existsSync(ctx.checkpointPath) ? read(ctx.checkpointPath) : undefined;
  const checkpoint = saved?.checkpoint;
  if (saved && checkpoint?.state?.input?.runId !== ctx.runId) throw new Error('Invalid checkpoint');
  ctx.previousId = saved?.workflowRunId;
  ctx.log = (type, fields = {}) => {
    const entry = { timestamp: new Date().toISOString(), runId: ctx.runId, workflowRunId: ctx.workflowRunId, type, ...fields };
    appendFileSync(path.join(ctx.dir, 'audit.jsonl'), JSON.stringify(entry) + '\n', {mode: 0o600});
  };
  if (existsSync(donePath)) {
    const done = read(donePath);
    const { results, summary } = loadEvidence(ctx);
    if (checkpoint?.phase !== 'finished' || done.runId !== ctx.runId || done.digest !== summary.digest) throw new Error('Completed evidence mismatch');
    return results;
  }

  const output = await runGraph(ctx, checkpoint);
  const { results, summary } = ctx.evidence ?? loadEvidence(ctx);
  if (output?.digest !== summary.digest) throw new Error('Omega evidence mismatch');
  ctx.log('shift.completed', summary);
  await saveAtomic(donePath, { runId: ctx.runId, ...summary, completedAt: new Date().toISOString() });
  return results;
}

const wf = defineWorkflow({
  id: 'timebomb',
  name: 'Timebomb',
  steps: [
    inputStep(),
    toolStep('investigate', 'investigate'),
    toolStep('verify', 'verify'),
    outputStep('final', { inputFrom: 'nodes.verify.content' })
  ]
}).workflow;

/**
 * Executes a series of trials using OmegaWorkflow and manages atomic persistence.
 */
export async function shift({
  dir,
  specs,
  concurrency = 3,
  runTrial,
  browser,
  onProgress = () => {},
  agentReview,
}) {
  validatePlan(specs, concurrency);
  const casesDir = path.join(dir, 'cases');
  await fs.mkdir(casesDir, { recursive: true });

  // The OS releases this exclusive lease even on SIGKILL. Never steal an active run.
  const lease = new DatabaseSync(path.join(dir, '.lease.sqlite'));
  try {
    lease.exec('BEGIN EXCLUSIVE');
    return await runShift({ dir, specs, concurrency, runTrial, browser, onProgress, agentReview, casesDir });
  } finally {
    lease.close();
  }
}
