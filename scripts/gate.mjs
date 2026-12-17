import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { AgentWorkflowRunner, OmegaRuntime, ToolRegistry, tool, inputStep, outputStep, toolStep, defineWorkflow } from '@future-agi/omega-core';
import {checkGate} from '../src/gate.mjs';

const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
const sha=git('rev-parse','HEAD');
const project=process.env.SONAR_PROJECT_KEY || 'Aniket-pd_timebomb';
const tools=new ToolRegistry();
let receipt;
tools.register(tool({
  name:'sonar',description:'Verify the main branch analysis for this revision',
  inputSchema:{},annotations:{idempotent:true},execute:async ()=>{
    receipt=await checkGate({project,sha});
    return {status:receipt.status,sha,passed:receipt.passed};
  }
}));
const wf=defineWorkflow({id:'release-check',name:'Release check',steps:[
  inputStep(),toolStep('gate','sonar'),outputStep('report',{inputFrom:'nodes.gate.content'})
]}).workflow;
const runner=new AgentWorkflowRunner({runtime:new OmegaRuntime({tools})});
const state=await runner.run(wf,{input:{sha,project}});
if(state.status!=='succeeded'||!receipt) throw new Error('No gate result');
const result={...receipt,observedAt:new Date().toISOString(),branch:'main',workflow:state.workflowRunId};
await mkdir('runs/gates',{recursive:true});
await writeFile('runs/gates/'+sha+'.json',JSON.stringify(result,null,2));
console.log(JSON.stringify(result,null,2));
if(!receipt.passed)process.exitCode=1;
