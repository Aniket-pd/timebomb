// Rerun a proposal in an isolated fixture. The model cannot edit the assertions.
import {readFile,writeFile} from 'node:fs/promises';
import {runDirectory,runFile} from '../src/paths.mjs';
import {createHash} from 'node:crypto';
import {strict as assert} from 'node:assert';
import {validatePatch} from '../src/advisor.mjs';
import {launchBrowser,runTrial} from '../src/trial.mjs';
import {parseId} from '../src/plan.mjs';
import {shift} from '../src/shift.mjs';
import {renderReport} from '../src/report.mjs';

if(!process.argv[2]) throw Error('Usage: npm run verify -- <reviewed run directory>');
const source=runDirectory(process.argv[2]);
const read=async name=>JSON.parse(await readFile(runFile(source,name),'utf8'));
const {accepted,patch}=await read('proposal.json');
assert.equal(accepted,true,'Judge withheld the candidate');
const policy=validatePatch(JSON.stringify(patch));
const before=await read('results.json');
const specs=before.map(row=>parseId(row.id));
const assertions=results=>results.map(({id,expected})=>[id,expected]);
const frozen=assertions(before);
assert.ok(before.some(row=>!row.ok),'No failing trial to reproduce');
const fingerprint=createHash('sha256').update(JSON.stringify([policy,frozen])).digest('hex');
const dir=runDirectory(source+'/candidate-'+fingerprint.slice(0,12));
const browser=await launchBrowser();
try{
  const after=await shift({dir,browser,specs,concurrency:3,runTrial:(b,s,hooks)=>runTrial(b,s,{...hooks,policy})});
  assert.deepEqual(assertions(after),frozen);
  const bad=after.filter(row=>!row.ok||row.status!==200||row.message!=='Saved');
  const proof={policy,fingerprint,cases:after.length,before:before.filter(r=>!r.ok).length,after:bad.length,autoMerged:false};
  await writeFile(runFile(dir,'results.json'),JSON.stringify(after));
  await writeFile(runFile(dir,'report.html'),renderReport(after, policy, before));
  await writeFile(runFile(dir,'comparison.json'),JSON.stringify(proof,null,2));
  console.log(dir,proof);
  if(bad.length)process.exitCode=1;
}finally{await browser.close()}
