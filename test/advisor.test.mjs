import test from 'node:test';
import assert from 'node:assert/strict';
import {advise,validatePatch} from '../src/advisor.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('proposal is data only, extra fields are dropped and invalid options fail closed',()=>{
  const valid={editor:'dual',profile:'preserve'};
  assert.deepEqual(validatePatch(JSON.stringify({...valid,extra:'ignored'})),valid);
  assert.throws(()=>validatePatch('{"editor":"unsafe","profile":"reset"}'));
  assert.throws(()=>validatePatch('no answer'));
});
test('deny unknown roles and raw content in aggregate keys',async()=>{
  await assert.rejects(advise({role:'unknown'}),/Unknown role/);
  await assert.rejects(advise({role:'investigator',results:[{kind:'private'}]}),/Unexpected case/);
});
test('unavailable Tirion fails closed rather than creating an approval',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'timebomb-review-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const spec={kind:'editor',from:'old',to:'new',cut:'typed',ok:false};
  await assert.rejects(advise({dir,tirion:join(dir,'absent'),role:'judge',results:[spec,{...spec,ok:true}]}));
});
