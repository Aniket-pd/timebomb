import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { LocalSandbox, createShellSubagentProfile, CommandSubagentRunner } from '@future-agi/omega-core';

const labels = new Set(['custom','profile','editor','before','typed','saved','old','new','prepare','activate']);
function summarize(results) {
  const counts = new Map();
  for (const r of results) {
    const keys = [r.kind,r.from,r.to,r.cut];
    if (!keys.every(key => labels.has(key))) throw new Error('Unexpected case label');
    const key = keys.join('/') + (r.ok ? '/kept' : '/lost');
    counts.set(key, 1 + (counts.get(key) || 0));
  }
  return Object.fromEntries([...counts.entries()].sort(([a],[b]) => a.localeCompare(b)));
}

export async function advise({ dir, results, tirion, role, hypothesis = '' }) {
  if (!['investigator','judge'].includes(role)) throw new Error('Unknown role');
  const assignment = role === 'investigator'
    ? 'Choose a candidate JSON compatibility patch. Options: editor=dual or single, profile=preserve or reset. Respond only with JSON containing those two keys, no code fences.'
    : 'Inspect the proposed patch against both requirements. TEST means it can address both failures and should be tested in disposable local fixtures. REJECT means it cannot address both or changes user consent. This decision never authorizes merge or deployment. Return exactly TEST or REJECT.';
  const prompt = [
    'No tools. Local release test. Old editor sends body, new editor sends content. Dual accepts both. Old profile omits the newsletter field. Reset changes opt-in and preserve leaves the preference untouched.',
    'Success requires two invariants. Every editor tab must retain its typed text after either upgrade or rollback. A name-only profile edit must leave the stored newsletter opt-out unchanged. Reject any proposal that breaks either invariant.',
    'Playwright observed counts BEFORE the patch, grouped by tab release and server release:',
    JSON.stringify(summarize(results)),
    hypothesis ? 'Proposed changes for ALL server versions (not yet tested): '+hypothesis : '',
    assignment
  ].join('\n');
  const hash = createHash('sha256').update(prompt).digest('hex').slice(0, 16);
  const reportDir = path.resolve(dir, 'reports');
  await mkdir(reportDir,{recursive:true});
  const reportPath = path.join(reportDir, role + '-' + hash + '.json');
  try {return JSON.parse(await readFile(reportPath,'utf8')).text}
  catch(error){ if(error.code !== 'ENOENT') throw error }
  const env = {PATH:process.env.PATH, HOME:process.env.HOME};
  if(process.env.GEMINI_API_KEY) env.GEMINI_API_KEY = process.env.GEMINI_API_KEY;
  const profile = createShellSubagentProfile({
    id: role, command: tirion,
    args: ['--mode','ask','--prompt','-','--format','result-json','--deny-tool','*','--max-model-requests','1',
      ...(process.env.TIMEBOMB_MODEL ? ['--build-base-model',process.env.TIMEBOMB_MODEL] : [])],
    env,timeoutMs:240000
  });
  const r = await new CommandSubagentRunner().run({
    task: prompt, profile,
    sandbox: new LocalSandbox({ mode:'local', root: reportDir, inheritEnv:false }),
    traceValueFree:true, parent:{agentId:'timebomb'}
  });
  if(r.status!=='succeeded') throw new Error('Tirion '+role+' failed. Check tirion auth status and model availability.');
  const output=JSON.parse(r.stdout);
  if(output.outcome.status!=='completed'||!output.final_text?.trim()) throw new Error('No complete Tirion review');
  await writeFile(reportPath+'.tmp',JSON.stringify({role,session:output.session_id,at:new Date().toISOString(),text:output.final_text},null,2));
  await rename(reportPath+'.tmp',reportPath);
  return output.final_text;
}

export function validatePatch(text){
  const parsed=JSON.parse(text.trim().replace(/^```(?:json)?/i,'').replace(/```$/,''));
  if(!['single','dual'].includes(parsed.editor) || !['preserve','reset'].includes(parsed.profile)) {
    throw new Error('Invalid compatibility proposal');
  }
  return {editor:parsed.editor,profile:parsed.profile};
}

export function reviewTeam(dir,tirion){
  return async results=>{
    const options = {dir,results,tirion};
    const patch=validatePatch(await advise({...options,role:'investigator'}));
    const decision=await advise({...options,role:'judge',hypothesis:JSON.stringify(patch)});
    const accepted=decision.trim().toUpperCase()==='TEST';
    const record={patch,accepted,decision:accepted?'TEST':'REJECT',failures:results.filter(r=>!r.ok).length};
    await writeFile(path.join(dir,'proposal.json'),JSON.stringify(record,null,2));
    console.log('Compatibility candidate',record);
    return record;
  };
}
