import {test} from 'node:test';
import assert from 'node:assert/strict';
import {checkGate} from '../src/gate.mjs';

const sha='a'.repeat(40);
const project='example';
function response(analysis,status){
  return async url=>{
    const data=url.includes('project_analyses')?{analyses:analysis?[analysis]:[]}:{projectStatus:{status}};
    return Response.json(data);
  };
}
test('Cloud gate needs an exact revision, analysis id and OK',async()=>{
  for(const [revision,key,status,expected] of [
    [sha,'abc','OK',true],[sha,'abc','ERROR',false],
    [sha,null,'OK',false],['b'.repeat(40),'abc','OK',false],
    ['','abc','NONE',false]
  ]){
    const request=response({revision,key},status);
    assert.equal((await checkGate({project,sha,request})).passed,expected);
  }
});
test('empty, unreachable and unauthorized projects stay pending',async()=>{
  for (const request of [response(null),async()=>new Response(null,{status:403}),async()=>{throw new Error('offline')}]){
    const gate=await checkGate({project,sha,request});
    assert.equal(gate.status,'PENDING');
    assert.equal(gate.passed,false);
  }
});
