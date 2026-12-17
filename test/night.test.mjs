import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {mkdir, rm, readFile, writeFile} from 'node:fs/promises';
import {temporaryRun} from '../src/paths.mjs';
import {loadProgress,reviewedShift} from '../scripts/night.mjs';
import {makePlan} from '../src/plan.mjs';

const execute = promisify(execFile);
async function setup(t){
  const root = await temporaryRun('night-test-');
  await mkdir(join(root,'batch-0'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test('candidate SIGKILL and a second restart preserve both reviewer sessions and all completed cases', {timeout:60000}, async t=>{
  const dir = await setup(t);
  // Only the model endpoint and application workload are fixtures. Omega owns both workflows.
  const tirion = join(dir,'test-reviewer.mjs');
  await writeFile(tirion,`#!${process.execPath}
import fs from 'node:fs';
let input = '';
for await (const chunk of process.stdin) {input += chunk; if(input.includes('Playwright observed')) break;}
const judge = input.includes('Inspect the proposed patch');
const role = judge ? 'judge' : 'investigator';
fs.appendFileSync(${JSON.stringify(join(dir,'calls'))},role+'\\n');
const text = judge ? 'TEST' : JSON.stringify({editor:'dual',profile:'preserve'});
console.log(JSON.stringify({outcome:{status:'completed'},session_id:'test-'+role,final_text:text}));
`,{mode:0o700});

  const folder=join(dir,'batch-0');
  const options={batchDir:folder,tirion,reviewBatch:true,specs:makePlan().slice(0,4)};
  function trial(_,spec,{policy}) {
    const ok=Boolean(policy)||spec.to!=='new';
    return {...spec,ok,expected:'draft',actual:ok?'draft':'empty',status:200,message:'Saved',durationMs:2,steps:[]};
  }
  const script=`
    import {reviewedShift} from './scripts/night.mjs';
    import {readFile} from 'node:fs/promises';
    import {setTimeout as delay} from 'node:timers/promises';
    const options=${JSON.stringify(options)};
    ${trial.toString()}
    let calls=0;
    await reviewedShift({...options,trial:async (browser,spec,hooks)=>{
      if (hooks.policy && ++calls>2) {
        for (let i=0;i<500;i++) {
          const audit=await readFile(hooks.dir+'/audit.jsonl','utf8');
          if(audit.split('case.completed').length===3) process.kill(process.pid,'SIGKILL');
          await delay(10);
        }
        throw new Error('Timed out waiting for two durable completions');
      }
      return trial(browser,spec,hooks);
    }});
  `;
  const child=execute(process.execPath,['--input-type=module','-e',script],{timeout:30000});
  await assert.rejects(child,error=>error.signal==='SIGKILL');
  await reviewedShift({...options,trial});
  const saved = await readFile(join(folder,'review.json'),'utf8');
  assert.deepEqual(JSON.parse(saved),{requested:true,accepted:true,decision:'TEST',
    patch:{editor:'dual',profile:'preserve'},remaining:0,failures:1});
  const resumed=await reviewedShift({...options,trial:assert.fail});
  assert.deepEqual(resumed.reviewRecord,JSON.parse(saved));
  assert.equal(await readFile(join(dir,'calls'),'utf8'),'investigator\njudge\n');
  for (const root of [folder,join(folder,'candidate')]) {
    const audit=(await readFile(join(root,'audit.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
    const ids=audit.filter(event=>event.type==='case.completed').map(event=>event.caseId);
    assert.equal(ids.length,4);
    assert.equal(new Set(ids).size,4);
    assert.ok(audit.some(event=>event.type==='shift.resumed'));
  }
  await writeFile(join(folder,'review.json'),JSON.stringify({...JSON.parse(saved),remaining:2}));
  await assert.rejects(reviewedShift({...options,trial:assert.fail}));
});

test('recover the durable receipt before a missing or torn journal append without double counting',async t=>{
  const root = await setup(t);
  const receipt={batchIndex:0,activeMs:0,elapsedMs:200,count:384,failedControls:0,
    regressions:24,inconclusive:0,reviewRecord:{requested:true}};
  const line=JSON.stringify(receipt)+'\n';
  const journal=join(root,'night.jsonl');
  await writeFile(join(root,'batch-0','receipt.json'),JSON.stringify(receipt));
  const first=await loadProgress(root);
  assert.equal(first.activeMs,200);
  assert.equal(first.lastReview,0);
  assert.equal(first.batchIndex,1);
  assert.equal(await readFile(journal,'utf8'),line);
  await writeFile(journal,line.slice(0,27));
  assert.deepEqual(await loadProgress(root),first);
  assert.deepEqual(await loadProgress(root),first);
  assert.equal(await readFile(journal,'utf8'),line);
  await writeFile(journal,'{"corrupt":true}\n');
  await assert.rejects(loadProgress(root),/disagrees/);
});

test('night CLI acquires a file URL lock inside the validated run directory', async t=>{
  const root=await setup(t);
  const row={batchIndex:0,elapsedMs:200,count:384,failedControls:0,
    regressions:24,inconclusive:0,reviewRecord:{requested:false}};
  await writeFile(join(root,'batch-0','receipt.json'),JSON.stringify(row));
  await execute(process.execPath,['scripts/night.mjs',root],{env:{...process.env,NIGHT_HOURS:'0.00001'}});
  await readFile(join(root,'.night-lock.sqlite'));
  const progress=JSON.parse(await readFile(join(root,'latest.json'),'utf8'));
  assert.equal(progress.batchIndex,1);
});
