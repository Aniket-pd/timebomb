import assert from 'node:assert/strict';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { temporaryRun } from '../src/paths.mjs';
import { join } from 'node:path';
import test from 'node:test';
import { makePlan } from '../src/plan.mjs';
import { checkBatch, renderMorning, summarizeMorning } from '../scripts/morning.mjs';

function completion(id,ok) {
  return {type:'case.completed',caseId:id,ok};
}

test('only the two correct passing controls establish a regression', () => {
  const events = [
    completion('editor-old-new-typed-1',false),
    completion('editor-old-old-typed-1',true),
    completion('editor-new-new-typed-1',false)
  ];
  const findings = new Map();
  const counts = {firstSeed:1,lastSeed:1,count:3,kept:1,failedControls:1,inconclusive:1,regressions:0};
  assert.equal(checkBatch(events,counts,findings),2);
  assert.equal(findings.size,0);
  assert.throws(()=>checkBatch([...events,events[0]],{...counts,count:4},findings), /Duplicate/);
  assert.throws(()=>checkBatch([completion('editor-bogus',false)],{...counts,count:1},findings));
});

const digest = 'a'.repeat(64);
const patch = {editor:'dual',profile:'preserve'};
const proposal = {patch,accepted:true,decision:'TEST',failures:4};
const review = {requested:true,...proposal,remaining:0};
const summary = {count:384,kept:380,regressions:4,inconclusive:0,failedControls:0,digest};
const at = '2026-12-18T00:01:00.000Z';
const receipt = {...summary,sessionStart:'2026-12-18T00:00:00.000Z',at,elapsedMs:60000,batchIndex:0,firstSeed:1,lastSeed:4,reviewRecord:review};

function json(dir,file,value) {
  return writeFile(join(dir,file),JSON.stringify(value));
}

async function evidence(dir, totals) {
  const specs = makePlan({seeds:4,cuts:['before','typed','saved']});
  const events = specs.map(s=>completion(s.id, totals.regressions===0 || !s.id.startsWith('editor-old-new-typed-')));
  const done = {runId:'example',...totals};
  events.push({type:'shift.completed', ...done});
  await json(dir,'done.json',done);
  await json(dir,'verification.json',totals);
  await writeFile(join(dir,'audit.jsonl'),events.map(e=>JSON.stringify(e)).join('\n')+'\n');
}

async function snapshot(t) {
  const root = await temporaryRun('morning-receipts-');
  t.after(()=>rm(root,{recursive:true,force:true}));
  const dir = join(root,'batch-0');
  await mkdir(join(dir,'candidate'),{recursive:true});
  await mkdir(join(dir,'reports'));
  await evidence(dir,summary);
  await evidence(join(dir,'candidate'),{...summary,kept:384,regressions:0,digest:'b'.repeat(64)});
  await json(dir,'receipt.json',receipt);
  await json(dir,'proposal.json',proposal);
  await json(dir,'review.json',review);
  await json(dir,'agent-review.json',{runId:'example',digest});
  await json(dir,'reports/investigator-1.json',{role:'investigator',session:'author',text:JSON.stringify(patch)});
  await json(dir,'reports/judge-2.json',{role:'judge',session:'critic',text:'TEST'});
  await writeFile(join(root,'night.jsonl'), JSON.stringify({...receipt})+'\n{"batchIndex":');
  return {root,dir};
}

test('completed baseline observations remain separate from candidate replay and partial writes', async t => {
  const {root} = await snapshot(t);
  const data = await summarizeMorning(root);
  assert.equal(data.total,384);
  assert.equal(data.controls,96);
  assert.equal(data.regressions,4);
  assert.equal(data.findings.length,1);
  assert.equal(data.findings[0].count,4);
  assert.equal(data.reviews[0].after,0);
  const html = renderMorning(data);
  assert.match(html,/npm run replay -- editor-old-new-typed-1/);
  assert.match(html,/4 → 0 failures/);
  assert.ok(!html.includes('critic'));
  assert.ok(!html.includes('sessionStart'));
});

test('a mismatched candidate or a single shared reviewer session fails closed', async t=>{
  const {root,dir} = await snapshot(t);
  await json(dir,'candidate/verification.json', summary);
  await assert.rejects(summarizeMorning(root));
  await json(dir,'candidate/verification.json',{...summary,kept:384,regressions:0,digest:'b'.repeat(64)});
  await json(dir,'reports/judge-2.json',{role:'judge',session:'author',text:'TEST'});
  await assert.rejects(summarizeMorning(root));
});

test('incomplete review shows no implied approval or candidate results', async t=>{
  const {root,dir} = await snapshot(t);
  const reviewRecord = {requested:true,incomplete:true};
  const row = {...receipt, reviewRecord};
  await json(dir,'review.json',reviewRecord);
  await json(dir,'receipt.json',row);
  await writeFile(join(root,'night.jsonl'),JSON.stringify(row)+'\n');
  const html = renderMorning(await summarizeMorning(root));
  assert.match(html,/Review incomplete/);
  assert.doesNotMatch(html,/4 → 0 failures/);
});
