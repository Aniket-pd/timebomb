import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';
import { performance } from 'node:perf_hooks';
import { mkdirSync } from 'node:fs';

mkdirSync('runs',{recursive:true});
const root=mkdtempSync('runs/compare-');
function measure(mode,workers){
  const dir=join(root,mode);
  const env={...process.env,TIMEBOMB_COLD: mode==='cold'?'1':''};
  const start=performance.now();
  const result=spawnSync(process.execPath,['src/cli.mjs','demo','--workers',String(workers),'--dir',dir],{env,stdio:'inherit'});
  assert.equal(result.status,0);
  const ms=Math.round(performance.now()-start);
  const rows=JSON.parse(readFileSync(join(dir,'results.json'),'utf8'));
  assert.equal(rows.length,32);
  return {ms,checks:rows.map(({id,ok,expected,actual,status,message})=>({id,ok,expected,actual,status,message}))};
}
const a=measure('cold',1);
const b=measure('pooled',3);
assert.deepEqual(a.checks,b.checks);
console.log(JSON.stringify({root,coldSerialMs:a.ms,pooledParallelMs:b.ms,speedup:a.ms/b.ms}));
