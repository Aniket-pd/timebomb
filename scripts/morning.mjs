import fs from 'node:fs/promises';
import path from 'node:path';

import assert from 'node:assert/strict';
import { readRunDirectory, runFile, artifactFile } from '../src/paths.mjs';
import { parseId } from '../src/plan.mjs';

export function checkBatch(events, receipt, findings) {
  const completed = events.filter((e) => e.type === 'case.completed');
  assert.equal(completed.length, receipt.count);
  const seenIds = new Set();
  const controls = new Set();
  const pendingFailures = [];
  let failedControls = 0;
  let keptCount = 0;
  let controlCount = 0;

  for (const e of completed) {
    assert.equal(typeof e.caseId, 'string');
    assert.ok(!seenIds.has(e.caseId), `Duplicate caseId: ${e.caseId}`);
    seenIds.add(e.caseId);
    assert.equal(typeof e.ok, 'boolean');
    if (e.ok) keptCount++;

    const parsed = parseId(e.caseId);
    assert.ok(parsed.seed >= receipt.firstSeed && parsed.seed <= receipt.lastSeed);
    if (parsed.from === parsed.to) {
      controlCount++;
      if (e.ok) controls.add(e.caseId);
      else failedControls++;
    } else if (!e.ok) pendingFailures.push(parsed);
  }

  assert.equal(keptCount, receipt.kept);
  assert.equal(completed.length - keptCount, receipt.failedControls + receipt.inconclusive + receipt.regressions);

  const regressions = addFindings(pendingFailures, controls, findings);
  assert.equal(regressions, receipt.regressions);
  assert.equal(failedControls, receipt.failedControls);
  assert.equal(pendingFailures.length - regressions, receipt.inconclusive);
  return controlCount;
}

export async function summarizeMorning(input) {
  const root = readRunDirectory(input);
  const nightPath = runFile(root, 'night.jsonl');
  const nightContent = await fs.readFile(nightPath, 'utf8');
  // The worker appends one line per finished batch. Leave an incomplete tail for the next snapshot.
  const receipts = nightContent.split('\n').slice(0,-1).map(line => JSON.parse(line));
  const findings = new Map(), sessions = new Set();

  if (receipts.length === 0) throw new Error('No completed batches found');

  const result = {
    from: null,
    through: null,
    activeMs: 0,
    total: 0,
    kept: 0,
    regressions: 0,
    failedControls: 0,
    inconclusive: 0,
    controls: 0,
    batches: 0,
    sessions: 0,
    findings: [],
    reviews: []
  };

  for (const r of receipts) {
    assert.equal(r.batchIndex, result.batches);
    assert.equal(r.firstSeed, 1 + result.batches * 4);
    assert.equal(r.lastSeed, r.firstSeed + 3);
    assert.equal(r.count, 384);
    assert.equal(r.at, new Date(r.at).toISOString());
    assert.equal(r.sessionStart, new Date(r.sessionStart).toISOString());
    assert.ok(r.at >= r.sessionStart && (!result.through || r.at >= result.through));
    assert.ok(Number.isSafeInteger(r.elapsedMs) && r.elapsedMs > 0);
    result.from ??= r.sessionStart;
    result.through = r.at;
    result.activeMs += r.elapsedMs;
    sessions.add(r.sessionStart);
    const dir = path.join(root, 'batch-' + r.batchIndex);
    assert.deepEqual(await read(dir, 'receipt.json'), r);
    const batch = await verifyRun(dir, r, findings);
    result.controls += batch.controls;
    result.total += r.count;
    for (const key of ['kept','failedControls','regressions','inconclusive']) result[key] += r[key];
    result.batches++;
    if (r.reviewRecord.requested) result.reviews.push(await readReview(dir, r, batch));
  }
  result.seeds = receipts.at(-1).lastSeed;
  result.sessions = sessions.size;
  result.findings = [...findings.values()].sort((a,b) => b.count - a.count || a.id.localeCompare(b.id));
  return result;
}

async function read(dir, name) {
  return JSON.parse(await fs.readFile(runFile(dir,name),'utf8'));
}

export async function verifyRun(dir, receipt, findings) {
  const [done, verification, audit] = await Promise.all([
    read(dir,'done.json'), read(dir,'verification.json'), fs.readFile(runFile(dir,'audit.jsonl'),'utf8')
  ]);
  const records = audit.trimEnd().split('\n').map(line => JSON.parse(line));
  const last = records.at(-1);
  assert.equal(last.type, 'shift.completed');
  assert.ok(done.runId);
  assert.equal(last.runId, done.runId);
  assert.match(done.digest, /^[0-9a-f]{64}$/);
  for (const key of ['count','kept','failedControls','regressions','inconclusive','digest']) {
    assert.equal(done[key],verification[key]);
    assert.equal(last[key],verification[key]);
    if (findings) assert.equal(receipt[key],verification[key]);
  }
  assert.equal(receipt.count, verification.count);
  const combined = {...receipt, ...verification};
  const controls = checkBatch(records, combined, findings ?? new Map());
  const failures = records.filter(e=>e.type==='case.completed' && !e.ok).map(e=>e.caseId);
  return {controls, failures, runId:done.runId};
}

export async function verifyRoles(dir, proposal) {
  const folder = readRunDirectory(path.join(dir,'reports'));
  const names = await fs.readdir(folder);
  const load = async role => {
    const matches = names.filter(f=>f.startsWith(role+'-') && f.endsWith('.json'));
    assert.equal(matches.length,1);
    const report = await read(folder,matches[0]);
    assert.equal(role, report.role);
    assert.ok(report.session);
    return report;
  };
  const [author, judge] = await Promise.all([load('investigator'),load('judge')]);
  assert.notEqual(author.session, judge.session);
  const raw = author.text.trim().replace(/^```(?:json)?\s*/i,'').replace(/```$/,'').trim();
  assert.deepEqual(JSON.parse(raw),proposal.patch);
  assert.equal(judge.text.trim().toUpperCase()==='TEST',proposal.accepted);
}

async function readReview(dir,r,batch) {
  const review = r.reviewRecord;
  assert.deepEqual(await read(dir,'review.json'), review);
  const receipt = await read(dir,'agent-review.json');
  assert.equal(receipt.runId,batch.runId);
  assert.equal(receipt.digest,r.digest);
  const row = {batchIndex:r.batchIndex,at:r.at,count:r.count,before:batch.failures.length};
  if (review.incomplete) return {...row,decision:'INCOMPLETE'};
  const proposal = await read(dir,'proposal.json');
  assert.equal(proposal.failures,row.before);
  assert.equal(proposal.decision,proposal.accepted?'TEST':'REJECT');
  assert.equal(proposal.decision,review.decision);
  assert.equal(proposal.accepted,review.accepted);
  assert.deepEqual(proposal.patch,review.patch);
  const {editor,profile} = proposal.patch;
  assert.ok(['dual','single'].includes(editor) && ['preserve','reset'].includes(profile));
  await verifyRoles(dir,proposal);
  if (!proposal.accepted) return {...row,decision:'REJECT',editor,profile};
  const {failures} = await verifyRun(path.join(dir,'candidate'),r);
  assert.equal(failures.length,review.remaining);
  const previous = new Set(batch.failures);
  const added = failures.filter(id=>!previous.has(id)).length;
  return {...row,decision:'TEST',editor,profile,after:failures.length,added};
}
const number = n => Number(n).toLocaleString('en-US');
const stamp = utc => new Date(utc).toISOString().replace('T',' ').slice(0,19) + ' UTC';
function duration(ms) {
  const s = Math.floor(ms/1000);
  return Math.floor(s/3600)+'h '+Math.floor(s/60)%60+'m '+s%60+'s';
}

function advice(d) {
  if (d.failedControls || d.inconclusive) return 'Check the controls before assigning blame.';
  if (!d.regressions) return 'No regressions in the completed batches.';
  const types = new Set(d.findings.map(f=>f.kind));
  if (types.size === 2) return 'Hold for review. Drafts and profiles changed.';
  return types.has('editor') ? 'Hold the rollout. The draft changed.' : 'Hold the rollout. A profile changed.';
}

function reviewHtml(r) {
  const head = `<div class="tag">Batch #${number(r.batchIndex)} · ${stamp(r.at)}</div>`;
  if (r.decision === 'INCOMPLETE') return head + '<p>Review incomplete. No verified candidate outcome.</p>';
  const patch = (r.editor==='dual'?'Accept both draft fields':'Accept one draft field')
    + (r.profile==='preserve'?' and preserve omitted preferences.':' and reset omitted preferences.');
  if (r.decision === 'REJECT') return head + '<p>The investigator proposed a change. The judge withheld testing.</p>';
  return `${head}<strong class="outcome">${number(r.before)} → ${number(r.after)} failures</strong>
  <p>${patch} The Tirion judge voted <b>TEST</b>. Omega reran the same ${number(r.count)} trials with this policy. ${r.added === 0 ? 'No new failures.' : number(r.added)+' new failures.'}</p>`;
}

function caseHtml(f) {
  const {kind,from,to,cut,id} = parseId(f.id);
  const moment = {typed:'Mid-edit',before:'Before opening',saved:'After save'}[cut];
  return `<tr data-kind="${kind}"><td>${kind==='editor'?'Editor':'Profile'}</td><td>${from} → ${to}</td><td>${moment}</td>
  <td class="numeric">${number(f.count)}</td><td><code>npm run replay -- ${id}</code> <button type="button" data-copy aria-label="Copy replay command for ${id}">Copy</button></td></tr>`;
}

export function renderMorning(data) {
  const prior = data.reviews.slice(0,-1);
  const history = prior.length ? `<details><summary>Earlier reviews (${prior.length})</summary>${prior.map(reviewHtml).join('')}</details>` : '';
  const latest = data.reviews.at(-1);
  const measured = data.reviews.findLast(r => r.decision === 'TEST');
  const lastCheck = measured && measured !== latest
    ? `<p>Last tested candidate, batch #${number(measured.batchIndex)} · ${number(measured.before)} → ${number(measured.after)} failures in ${number(measured.count)} trials at ${stamp(measured.at)}.</p>` : '';
  const review = latest ? reviewHtml(latest)+lastCheck+history : '<p>No review requested yet.</p>';
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>TIMEBOMB Morning Brief</title>
<style>
  *{box-sizing:border-box}
  :root{--bg:#f9f7ef;--ink:#172f29;--accent:#a53012;--ok:#285944;--rule:#b5bdaf}
  body{background:var(--bg);color:var(--ink);font:16px/1.5 system-ui;margin:0 auto;padding:28px clamp(16px,4vw,60px);max-width:1210px}
  .masthead,.title,nav,footer{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
  .masthead{border-bottom:2px solid var(--ink);padding-bottom:13px}
  h1,.tag,code,footer{font:13px/1.55 ui-monospace,monospace}
  h1{margin:0;font-size:17px;letter-spacing:.05em;font-weight:bold;display:flex;align-items:center;gap:8px}
  .tag{color:#49625a}h2,h3,.outcome{font:normal 32px/1.1 Georgia,serif;letter-spacing:-.035em}
  h2{font-size:clamp(36px,4.8vw,64px);max-width:14em;margin:8px 0 18px}
  h3{margin:0;font-size:28px}p{margin:8px 0}
  .lead{display:grid;grid-template-columns:1.55fr 1fr;gap:30px;padding:30px 0;align-items:center}
  .count{font-weight:650;color:var(--accent)}.paper{padding:22px;background:#e4ede1;border-left:4px solid var(--ok)}
  .paper h3{font:700 15px system-ui;margin:0 0 10px}.paper p{font-size:15px;margin-bottom:0}.outcome{display:block;color:var(--ok);margin:6px 0}
  details{padding-top:12px}summary{cursor:pointer;color:var(--ok);font-weight:650}
  .title,footer{border-top:1px solid var(--ink);padding-top:18px}nav{gap:5px}
  button{font:600 13px system-ui;background:transparent;color:inherit;border:1px solid var(--rule);border-radius:5px;padding:6px 10px;cursor:pointer}
  button[aria-pressed=true],button:hover{background:var(--ink);color:var(--bg)}
  table{width:100%;border-collapse:collapse;margin:18px 0 10px;font-size:15px}
  td,th{padding:10px 6px;border-bottom:1px solid var(--rule);text-align:left}
  th{font:12px ui-monospace,monospace;text-transform:uppercase;letter-spacing:.06em;color:#425d54}
  .numeric{text-align:right;padding-right:20px;font-variant-numeric:tabular-nums}
  td:last-child{text-align:right}th:last-child{text-align:right}
  code{margin-right:6px;overflow-wrap:anywhere;user-select:all}
  footer{margin-top:26px;font-size:12px;align-items:start}footer span{flex:1;min-width:min(280px,100%)}
  @media(max-width:920px){.lead{grid-template-columns:1fr;gap:16px}thead{display:none}table,tbody{display:block}tr:not([hidden]){display:grid;grid-template-columns:1fr 1.4fr;gap:4px;border-bottom:1px solid var(--rule);padding:12px 0}td,td:last-child{text-align:left;border:none;padding:0}td:last-child{grid-column:1/-1}.numeric{text-align:left;padding:0}.numeric:after{content:" failures"}}
  @media print{button,nav{display:none}tr[hidden]{display:table-row}body{padding:0}tr{break-inside:avoid}}
</style>
</head>
<body>
<header class="masthead"><h1><svg width="23" height="25" viewBox="0 0 24 26" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="15" r="9.5"/><path d="M8 2h8m-4 0v4M19 8l3-3"/><path stroke="#a53012" d="M12 15l4-5"/></svg>TIMEBOMB</h1><span class="tag">Morning report · Through ${stamp(data.through)}</span></header>
<main>
  <section class="lead">
    <div><span class="tag">${number(data.batches)} batches × 384 trials · ${number(data.seeds)} seeds · ${duration(data.activeMs)} active</span>
    <h2>${advice(data)}</h2>
    <p><strong class="count">${number(data.regressions)} regression observations</strong> across ${number(data.total)} baseline trials. ${number(data.kept)} preserved the expected result.</p>
    <p>${number(data.controls-data.failedControls)} of ${number(data.controls)} same-release controls passed. ${number(data.inconclusive)} cross-release failures were inconclusive.</p></div>
    <aside class="paper"><h3>Tirion investigator → Judge → Recheck</h3>
    ${review}
    <p>${data.reviews.length ? 'Results apply to each reviewed batch only. A test vote does not approve a merge.' : ''}</p></aside>
  </section>
  <section>
    <div class="title"><h3>${number(data.findings.length)} distinct failing transitions</h3>
    <nav aria-label="Filter journeys"><button data-filter="all" aria-pressed="true">All</button><button data-filter="editor" aria-pressed="false">Editor</button><button data-filter="profile" aria-pressed="false">Profile</button></nav></div>
    <p>Each row groups repeat observations across seeds. Replay one observed failure from the project root.</p>
    <table>
      <thead><tr><th>Journey</th><th>Tab → server</th><th>Deploy</th><th class="numeric">Failures</th><th>Reproduce</th></tr></thead>
      <tbody>${data.findings.map(caseHtml).join('')}</tbody>
    </table>
    <div id="notice" class="tag" role="status"></div>
  </section>
  <footer><span>Started ${stamp(data.from)}<br>${number(data.sessions)} worker session${data.sessions===1?'':'s'} · ${number(data.reviews.length)} review attempt${data.reviews.length===1?'':'s'}<br>Active time sums completed batch durations, including review.</span>
    <span>Two synthetic fixtures × four tab builds × four server builds × three switch points per seed. A regression requires both matching controls to pass. This snapshot does not verify production behavior, uninterrupted uptime or a SonarQube gate.</span>
  </footer>
</main>
<script>
const notice=document.getElementById('notice');
const filters=document.querySelectorAll('[data-filter]');
for(const button of filters) button.onclick=()=>{
  for(const item of filters) item.setAttribute('aria-pressed',String(button===item));
  for(const row of document.querySelectorAll('[data-kind]')) row.hidden=button.dataset.filter!=='all' && button.dataset.filter!==row.dataset.kind;
  notice.textContent=document.querySelector('tr[data-kind]:not([hidden])')?'':'No regressions for this filter.';
};
for(const button of document.querySelectorAll('[data-copy]')) button.onclick=async()=>{
  const code=button.previousElementSibling;
  try{await navigator.clipboard.writeText(code.textContent);notice.textContent='Copied '+code.textContent}
  catch{window.getSelection().selectAllChildren(code);notice.textContent='Command selected. Use your system copy shortcut.'}
};
</script>
</body>
</html>`;
}

if (import.meta.main) {
  const root = process.argv[2] || 'runs/night-20261218';
  const summary = await summarizeMorning(root);
  const output = artifactFile('morning.html');
  const scratch = artifactFile('morning.html.tmp');
  await fs.mkdir(path.dirname(output), {recursive:true});
  await fs.writeFile(scratch, renderMorning(summary));
  await fs.rename(scratch, output);
  console.log(output, summary.batches, 'completed batches through', summary.through);
}


function addFindings(pendingFailures, controls, findings) {
  let regressions = 0;
  for (const pf of pendingFailures) {
    const hasPassingControl = release =>
      controls.has([pf.kind, release, release, pf.cut, pf.seed].join('-'));
    if (hasPassingControl(pf.from) && hasPassingControl(pf.to)) {
      regressions++;
      const key = `${pf.kind}-${pf.from}-${pf.to}-${pf.cut}`;
      if (!findings.has(key)) {
        findings.set(key, { ...pf, count: 1 });
      } else {
        findings.get(key).count++;
      }
    }
  }

  return regressions;
}
