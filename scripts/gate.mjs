import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { temporaryRun } from '../src/paths.mjs';
import { AgentWorkflowRunner, FileOmegaDurableTaskJournalStore, OmegaRuntime, ToolRegistry, tool, inputStep, outputStep, toolStep, defineWorkflow } from '@future-agi/omega-core';
import {checkGate} from '../src/gate.mjs';

const git=process.platform==='win32' ? String.raw`C:\Program Files\Git\cmd\git.exe` : '/usr/bin/git';
const sha=execFileSync(git,['rev-parse','--verify','HEAD'],{encoding:'utf8'}).trim();
const dir=await temporaryRun('gate-');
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
let workflow;
const runner=new AgentWorkflowRunner({
  runtime:new OmegaRuntime({tools}),
  journal:{store:new FileOmegaDurableTaskJournalStore(join(dir,'journal.json')),runId:sha},
  onEvent:event=>{workflow=event.workflowRunId;}
});
const state=await runner.run(wf,{input:{sha,project}});
if(state.status!=='succeeded'||!receipt) throw new Error('No gate result');
const result={...receipt,observedAt:new Date().toISOString(),branch:'main',workflow};
await writeFile(join(dir,'receipt.json'),JSON.stringify(result,null,2));
console.error('Cloud evidence saved in runs/' + dir.split(/[\\/]/).at(-1));
console.log(JSON.stringify(result,null,2));
if(!receipt.passed)process.exitCode=1;
