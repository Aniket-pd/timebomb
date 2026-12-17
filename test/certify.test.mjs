// All receipts in this suite are synthetic, local to one test, and deleted on exit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { makePlan } from '../src/plan.mjs';
import { certify } from '../scripts/certify.mjs';

const sha = '1'.repeat(40);
const policy = {editor:'dual',profile:'preserve'};
const clock = () => Date.parse('2026-01-01T00:00:00Z');
const save = (dir, file, value) => writeFileSync(join(dir,file), JSON.stringify(value));
const read = (dir, file) => JSON.parse(readFileSync(join(dir,file),'utf8'));
const digest = data => createHash('sha256').update(data).digest('hex');

function sample(spec, baseline) {
  const legacy = ['old','prepare'].includes(spec.from);
  const loss = legacy ? spec.to === 'new' : spec.kind === 'editor' && spec.to === 'old';
  const ok = !baseline || !loss;
  return {...spec,ok,status:200,message:'Saved',expected:'unit-test',actual:ok?'unit-test':'lost'};
}

function evidence(dir, baseline, mutate) {
  const runId = baseline ? 'mock-before' : 'mock-after';
  const rows = makePlan().map(spec=>sample(spec,baseline));
  mutate?.(rows);
  const regressions = rows.filter(r=>!r.ok).length;
  const summary = {count:32, kept:32-regressions, regressions, failedControls:0, inconclusive:0,
    digest:digest(rows.map(r=>JSON.stringify(r)+'\n').join(''))};
  save(dir,'verification.json',summary);
  save(dir,'done.json',{...summary,runId});
  save(dir,'results.json',rows);
  const events = rows.map(row=>({type:'case.completed',caseId:row.id,ok:row.ok,runId}));
  events.push({...summary,type:'shift.completed',runId});
  writeFileSync(join(dir,'audit.jsonl'),events.map(e=>JSON.stringify(e)).join('\n'));
  const checkpoint = {phase:'finished',state:{input:{runId},nodes:{verify:{content:summary}}}};
  save(dir,'checkpoint.json',{workflowRunId:'mock-'+runId,checkpoint});
  return {runId,digest:summary.digest};
}

function demo(dir, opts) {
  const receipt = evidence(dir,true,opts.before);
  save(dir,'agent-review.json',receipt);
  save(dir,'proposal.json',{patch:policy,accepted:true,decision:'TEST',failures:6});
  mkdirSync(join(dir,'reports'));
  save(dir,'reports/investigator-unit.json',{role:'investigator',session:'unit-a',text:JSON.stringify(policy)});
  save(dir,'reports/judge-unit.json',{role:'judge',session:'unit-b',text:'TEST',...opts.judge});
  opts.tamper?.(dir);
}

function replay(dir, opts) {
  const frozen = read(dir,'results.json').map(({id,expected})=>[id,expected]);
  const fingerprint = digest(JSON.stringify([policy,frozen]));
  const candidate = join(dir,'candidate-'+fingerprint.slice(0,12));
  mkdirSync(candidate);
  evidence(candidate,false,opts.after);
  save(candidate,'comparison.json',{policy,fingerprint,cases:32,before:6,after:0,autoMerged:false,...opts.comparison});
}

function run(t, opts = {}) {
  let gates = 0;
  const exec = (_binary, args) => {
    const [cmd] = args;
    if (cmd === 'status') return {status:0,stdout:opts.dirty ?? ''};
    if (cmd === 'rev-parse') return {status:0,stdout:gates===2 && opts.changed ? 'b'.repeat(40) : sha};
    if (cmd === 'scripts/gate.mjs') {
      gates++;
      const receipt = {sha,branch:'main',project:process.env.SONAR_PROJECT_KEY || 'Aniket-pd_timebomb',
        workflow:'test-'+gates,observedAt:new Date(clock()).toISOString(),analysisId:'mock',
        passed:true,status:'OK',...(gates===1 ? opts.first : opts.last)};
      return {status:0,stdout:JSON.stringify(receipt)};
    }
    if (cmd === 'src/cli.mjs') {
      assert.deepEqual(args.slice(1,-1),['demo','--review','--dir']);
      demo(args.at(-1),opts);
    } else {
      assert.equal(cmd,'scripts/verify.mjs');
      if (opts.failReplay) return {status:1};
      replay(args.at(-1),opts);
    }
    return {status:0};
  };
  return certify({exec,now:clock, onDirectory:dir=>t.after(()=>rmSync(dir,{recursive:true,force:true}))});
}

test('successful fixture checks persist independent time-stamped gate receipts', async t=>{
  const dir = await run(t);
  assert.equal(read(dir,'before.json').workflow,'test-1');
  assert.equal(read(dir,'after.json').workflow,'test-2');
  assert.equal(Date.parse(read(dir,'after.json').observedAt),clock());
});

test('missing, stale, reused and mismatched gates never certify', async t=>{
  await assert.rejects(run(t,{first:{status:'PENDING',passed:false}}));
  await assert.rejects(run(t,{first:{analysisId:null}}));
  await assert.rejects(run(t,{first:{observedAt:'2020-01-01'}}));
  await assert.rejects(run(t,{last:{workflow:'test-1'}}));
  await assert.rejects(run(t,{last:{project:'wrong'}}));
  await assert.rejects(run(t,{last:{sha:'0'.repeat(40)}}));
  await assert.rejects(run(t,{dirty:' M changed'}),/clean checkout/);
  await assert.rejects(run(t,{changed:true}),/HEAD changed/);
});

test('reject missing or inconsistent Omega evidence and Tirion decisions', async t=>{
  await assert.rejects(run(t,{judge:{text:'REJECT'}}));
  await assert.rejects(run(t,{judge:{text:'REJECT'},tamper:dir=>{
    save(dir,'proposal.json',{patch:policy,accepted:false,decision:'REJECT',failures:6});
  }}), /Tirion withheld/);
  await assert.rejects(run(t,{judge:{session:'unit-a'}}));
  await assert.rejects(run(t,{tamper:dir=>rmSync(join(dir,'checkpoint.json'))}), /ENOENT/);
  await assert.rejects(run(t,{tamper:dir=>save(dir,'agent-review.json',{})}));
  await assert.rejects(run(t,{before:rows=>{rows[0].ok=false;rows[0].actual='lost';}}));
});

test('reject a different assertion, broken replay, or claimed merge',async t=>{
  await assert.rejects(run(t,{after:rows=>{rows[0].actual='different';rows[0].expected='different';}}),/Changed assertions/);
  await assert.rejects(run(t,{after:rows=>{rows[0].ok=false;rows[0].actual='lost';}}));
  await assert.rejects(run(t,{comparison:{autoMerged:true}}));
});

test('an allowed but ineffective proposal reaches replay and fails there', async t => {
  const patch = {editor:'dual',profile:'reset'};
  await assert.rejects(run(t, {failReplay:true, tamper:dir=>{
    save(dir,'proposal.json',{patch,accepted:true,decision:'TEST',failures:6});
    save(dir,'reports/investigator-unit.json',{role:'investigator',session:'unit-a',text:JSON.stringify(patch)});
  }}), /Candidate replay failed/);
});
