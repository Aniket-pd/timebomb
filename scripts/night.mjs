import { runDirectory,runFile } from '../src/paths.mjs';
import { shift } from '../src/shift.mjs';
import { runTrial, launchBrowser } from '../src/trial.mjs';
import { makePlan } from '../src/plan.mjs';
import { renderReport } from '../src/report.mjs';
import { reviewTeam,validatePatch } from '../src/advisor.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {homedir} from 'node:os';
import {performance} from 'node:perf_hooks';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

const batchSize = 4;
const reviewInterval = 7_200_000;

async function save(file,data){
  await fs.writeFile(file+'.tmp', data);
  await fs.rename(file+'.tmp', file);
}
async function readOptional(file) {
  try { return await fs.readFile(file,'utf8'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function recoverReview(batchDir, requested, summary) {
  if (!requested) return { requested: false };
  const read = async name => JSON.parse(await fs.readFile(runFile(batchDir,name), 'utf8'));
  const review = await read('review.json');
  const agentReview = await read('agent-review.json');
  const done = await read('done.json');
  assert.equal(review.requested,true);
  assert.equal(agentReview.runId,done.runId);
  assert.equal(agentReview.digest,done.digest);
  assert.equal(summary.digest,done.digest);
  assert.equal(summary.count,done.count);
  assert.equal(summary.kept,done.kept);
  if (review.incomplete === true) return review;
  const proposal = await read('proposal.json');
  const failures = summary.count - summary.kept;
  const patch = validatePatch(JSON.stringify(proposal.patch));
  assert.equal(typeof proposal.accepted,'boolean');
  const decision = proposal.accepted ? 'TEST' : 'REJECT';
  const record = {patch,accepted:proposal.accepted,decision,failures};
  assert.deepEqual(proposal,record);
  const expected = {requested:true,...record};
  if (proposal.accepted) {
    const candidate = await read('candidate/done.json');
    assert.equal(candidate.count,summary.count);
    expected.remaining = candidate.count - candidate.kept;
  }
  assert.deepEqual(review,expected);
  return expected;
}

async function batch(rootDir,batchIndex,reviewBatch){
  if(!Number.isInteger(batchIndex) || batchIndex < 0) throw new Error('Invalid batch number');
  const batchDir=runDirectory(path.join(rootDir,'batch-'+batchIndex));
  const offset=batchIndex*batchSize;
  const specs=makePlan({seeds:batchSize,cuts:['typed','before','saved']});
  for(const s of specs){
    s.seed+=offset;
    s.id=s.id.replace(/-\d+$/, '-'+s.seed);
  }
  const browser=await launchBrowser();
  try {
    const {results,summary,reviewRecord}=await reviewedShift({batchDir,reviewBatch,specs,browser});
    await save(runFile(rootDir,'latest.html'),renderReport(results));
    if(reviewBatch) await save(path.join(batchDir,'results.json'),JSON.stringify(results));
    return {batchIndex,reviewRecord,firstSeed:offset+1,lastSeed:offset+batchSize,...summary};
  } finally { await browser.close(); }
}

// A resumed Omega workflow can skip the entire review node. Always use its disk receipt.
export async function reviewedShift({batchDir,reviewBatch,specs,browser,trial=runTrial,
  tirion=process.env.TIRION_BIN || path.join(homedir(),'.local/bin/tirion')}) {
  const agentReview = reviewBatch ? async rows=>{
    const reviewRecord={requested:true};
    try {
      const proposal=await reviewTeam(batchDir,tirion)(rows);
      Object.assign(reviewRecord,proposal);
      if(proposal.accepted){
        const candidate=await shift({dir:path.join(batchDir,'candidate'),specs,browser,concurrency:2,
          runTrial:(b,s,h)=>trial(b,s,{...h,policy:proposal.patch})});
        if(!candidate.every((r,i)=>r.id===rows[i].id&&r.expected===rows[i].expected)){
          throw new Error('Changed assertion');
        }
        reviewRecord.remaining=candidate.filter(r=>!r.ok).length;
        await save(path.join(batchDir,'candidate.html'),renderReport(candidate, proposal.patch, rows));
      }
    } catch {
      reviewRecord.incomplete=true;
      console.warn('Advisory review incomplete. No repair approved. Retaining browser evidence.');
    }
    await save(path.join(batchDir,'review.json'),JSON.stringify(reviewRecord));
  } : undefined;
  const results=await shift({dir:batchDir,specs,concurrency:2,runTrial:trial,browser,agentReview});
  const summary=JSON.parse(await fs.readFile(path.join(batchDir,'verification.json'),'utf8'));
  const reviewRecord = await recoverReview(batchDir,reviewBatch,summary);
  return {results,summary,reviewRecord};
}

function advance(state,row) {
  assert.equal(row.batchIndex,state.batchIndex);
  assert.ok(Number.isSafeInteger(row.elapsedMs) && row.elapsedMs>0);
  for (const key of ['count','regressions','failedControls','inconclusive']) {
    assert.ok(Number.isSafeInteger(row[key]) && row[key]>=0);
  }
  if (row.reviewRecord.requested) state.lastReview=Math.floor(state.activeMs/reviewInterval);
  state.activeMs+=row.elapsedMs;
  state.cases+=row.count;
  state.regressions+=row.regressions;
  state.failedControls+=row.failedControls;
  state.inconclusive+=row.inconclusive;
  state.batchIndex++;
}

// A receipt is committed first. Only reconstruct a missing journal suffix, never rewrite a disagreement.
export async function loadProgress(rootDir) {
  const state = {
    batchIndex: 0,
    activeMs: 0,
    cases: 0,
    regressions: 0,
    failedControls: 0,
    inconclusive: 0
  };

  const nightPath = runFile(rootDir,'night.jsonl');
  const nightContent = await readOptional(nightPath) ?? '';
  const lines = [];
  for (let batch=0; batch*batchSize<10000; batch++) {
    const receiptPath = runFile(rootDir,'batch-'+batch,'receipt.json');
    const data = await readOptional(receiptPath);
    if (data === undefined) break;
    const receipt = JSON.parse(data);
    advance(state, receipt);
    lines.push(JSON.stringify(receipt)+'\n');
  }

  const latestPath = runFile(rootDir,'latest.json');
  const latestData = await readOptional(latestPath);
  const canonical = lines.join('');
  if (!canonical.startsWith(nightContent)) throw new Error('Night audit disagrees with receipts');
  if (latestData && JSON.parse(latestData).batchIndex > state.batchIndex) throw new Error('Missing batch receipt');
  if (canonical !== nightContent) await save(nightPath, canonical);
  if (state.batchIndex && latestData !== JSON.stringify(state)) await save(latestPath, JSON.stringify(state));
  return state;
}
async function run(rootDir, hours, review){
  const auditPath = runFile(rootDir, 'night.jsonl');
  const control = runFile(rootDir,'latest.json');
  const state=await loadProgress(rootDir);
  const sessionStart=new Date().toISOString();
  const maxActive=hours*3600000;
  while(state.activeMs<maxActive && state.batchIndex*batchSize<10000){
    const start=performance.now();
    const reviewSlot=Math.floor(state.activeMs / reviewInterval);
    const row=await batch(rootDir,state.batchIndex,review && state.lastReview!==reviewSlot);
    const elapsedMs=Math.round(performance.now()-start);
    const event={sessionStart,at:new Date().toISOString(),elapsedMs,...row};
    advance(state,event);
    await save(path.join(rootDir,'batch-'+row.batchIndex,'receipt.json'),JSON.stringify(event));
    await save(control,JSON.stringify(state));
    await fs.appendFile(auditPath,JSON.stringify(event)+'\n');
    console.log(JSON.stringify(event));
    const space=await fs.statfs(rootDir);
    if(space.bavail*space.bsize<4e9)throw new Error('Low disk space. Paused after checkpoint.');
  }
  console.log('Finished',state);
}
if (import.meta.main) {
  if (!process.argv[2]) throw new Error('Directory under runs/ required');
  const rootDir = runDirectory(process.argv[2]);
  const hours = Number(process.env.NIGHT_HOURS ?? 6.05);
  if (!(hours>0 && hours<=8)) throw new Error('Choose 0 < NIGHT_HOURS <= 8');
  await fs.mkdir(rootDir,{recursive:true});
  const lock = pathToFileURL(runFile(rootDir,'.night-lock.sqlite'));
  const lease = new DatabaseSync(lock);
  try { lease.exec('BEGIN IMMEDIATE'); await run(rootDir,hours,process.argv.includes('--review')); }
  finally { lease.close(); }
}
