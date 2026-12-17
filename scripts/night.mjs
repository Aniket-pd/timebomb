import { runDirectory,runFile } from '../src/paths.mjs';
import { shift } from '../src/shift.mjs';
import { runTrial, launchBrowser } from '../src/trial.mjs';
import { makePlan } from '../src/plan.mjs';
import { renderReport } from '../src/report.mjs';
import { reviewTeam } from '../src/advisor.mjs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {homedir} from 'node:os';
import {performance} from 'node:perf_hooks';
import {DatabaseSync} from 'node:sqlite';

if (!process.argv[2]) throw new Error('Directory under runs/ required');
const rootDir = runDirectory(process.argv[2]);
const hours = Number(process.env.NIGHT_HOURS ?? 6.05);
if (!(hours>0 && hours<=8)) throw new Error('Choose 0 < NIGHT_HOURS <= 8');
const batchSize = 4;
const auditPath = runFile(rootDir, 'night.jsonl');
const review = process.argv.includes('--review');
const tirion = process.env.TIRION_BIN || path.join(homedir(),'.local/bin/tirion');
const control = runFile(rootDir,'latest.json');

async function save(file,data){
  await fs.writeFile(file+'.tmp', data);
  await fs.rename(file+'.tmp', file);
}
async function batch(batchIndex,reviewBatch){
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
    const reviewRecord={requested:reviewBatch};
    const agentReview = reviewBatch ? async rows=>{
      try {
        const proposal=await reviewTeam(batchDir,tirion)(rows);
        Object.assign(reviewRecord,proposal);
        if(proposal.accepted){
          const candidate=await shift({dir:path.join(batchDir,'candidate'),specs,browser,concurrency:2,
            runTrial:(b,s,h)=>runTrial(b,s,{...h,policy:proposal.patch})});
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
    const results=await shift({dir:batchDir,specs,concurrency:2,runTrial,browser,agentReview});
    const summary=JSON.parse(await fs.readFile(path.join(batchDir,'verification.json'),'utf8'));
    await save(runFile(rootDir,'latest.html'),renderReport(results));
    if(reviewBatch) await save(path.join(batchDir,'results.json'),JSON.stringify(results));
    return {batchIndex,reviewRecord,firstSeed:offset+1,lastSeed:offset+batchSize,...summary};
  } finally { await browser.close(); }
}
async function loadProgress(){
  try {return JSON.parse(await fs.readFile(control,'utf8'))}
  catch(e){if(e.code!=='ENOENT') throw e;return {batchIndex:0,activeMs:0,cases:0,regressions:0,failedControls:0,inconclusive:0}}
}
async function run(){
  const state=await loadProgress();
  const sessionStart=new Date().toISOString();
  const maxActive=hours*3600000;
  while(state.activeMs<maxActive && state.batchIndex*batchSize<10000){
    const start=performance.now();
    const reviewSlot=Math.floor(state.activeMs / 7200000);
    const row=await batch(state.batchIndex,review && state.lastReview!==reviewSlot);
    if (review) state.lastReview=reviewSlot;
    const elapsedMs=Math.round(performance.now()-start);
    state.activeMs+=elapsedMs;
    state.cases+=row.count;
    state.regressions+=row.regressions;
    state.failedControls+=row.failedControls;
    state.inconclusive+=row.inconclusive;
    state.batchIndex++;
    const event={sessionStart,at:new Date().toISOString(),elapsedMs,...row};
    await save(path.join(rootDir,'batch-'+row.batchIndex,'receipt.json'),JSON.stringify(event));
    await save(control,JSON.stringify(state));
    await fs.appendFile(auditPath,JSON.stringify(event)+'\n');
    console.log(JSON.stringify(event));
    const space=await fs.statfs(rootDir);
    if(space.bavail*space.bsize<4e9)throw new Error('Low disk space. Paused after checkpoint.');
  }
  console.log('Finished',state);
}
await fs.mkdir(rootDir,{recursive:true});
const lease=new DatabaseSync(runFile(rootDir,'.night-lock.sqlite'));
try{lease.exec('BEGIN IMMEDIATE');await run()}finally{lease.close()}
