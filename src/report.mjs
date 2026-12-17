// Keep one reproducible example per observed outcome. Full traces stay in results.json.
import { serializePolicy } from './policy.mjs';
function summarize(results, baseline) {
  const lost = new Map(baseline.filter(r => !r.ok && r.status === 200 && r.message === 'Saved').map(r => [r.id, r.expected]));
  const groups = new Map();
  let failures = 0;
  let errors = 0;
  let falseSuccesses = 0;
  for (const row of results) {
    const {kind, cut, from, to} = row;
    const key = JSON.stringify([kind, cut, from, to]);
    if (!groups.has(key)) groups.set(key, {kind, cut, from, to, count: 0, failures: 0, errors: 0});
    const group = groups.get(key);
    group.count++;
    const incomplete = row.status === 'error' || row.status === 0;
    let slot = 'pass';
    if (incomplete) {
      slot = 'error';
      errors++;
      group.errors++;
    } else if (!row.ok) {
      slot = 'fail';
      failures++;
      group.failures++;
      if (row.status >= 200 && row.status < 300) falseSuccesses++;
    }
    if (!group[slot]) {
      const {id, status, message, durationMs, expected, actual, reason, steps} = row;
      const repaired = slot === 'pass' && lost.has(id) && lost.get(id) === expected;
      group[slot] = {id, status, message, durationMs, expected, actual, reason, steps, repaired};
    }
  }
  return {total: results.length, failures, errors, falseSuccesses, groups: [...groups.values()]};
}

// This function runs inside the standalone HTML file. Use text nodes for all app output.
  function heading(row, value, scope) {
    const th = document.createElement('th');
    th.scope = scope;
    th.textContent = value;
    row.appendChild(th);
  }

function init(timer) {
  clearTimeout(timer);
  const get = id => document.getElementById(id);
  const data = JSON.parse(get('report-data').textContent);
  const version = get('version');
  const original = version && window.location.hash === '#before';
  const results = original ? data.baseline : data.candidate;
  if (version) {
    version.value = original ? 'before' : 'after';
    version.onchange = () => { window.location.hash = version.value; };
    window.onhashchange = () => init(timer);
  }
  const {groups, total, failures, errors} = results;
  const matrix = get('matrix');
  const checkedCount = get('checked-count');
  const journey = get('journey-filter');
  const cut = get('cut-filter');
  const outcome = get('outcome');
  const copy = get('copy');
  const names = new Map([
    ['editor', 'Editor'], ['profile', 'Profile'], ['custom', 'Custom'],
    ['before', 'Before opening'], ['typed', 'After typing'], ['saved', 'After saving'],
    ['old', 'Old'], ['new', 'New'], ['prepare', 'Prepare'], ['activate', 'Activate'],
    ['fail', 'Failed'], ['pass', 'Kept'], ['error', 'Error']
  ]);
  const label = value => names.get(value) ?? String(value);
  const number = value => value.toLocaleString('en-US');
  const set = (id, value) => { get(id).textContent = value; };
  const text = value => typeof value === 'string' ? value : JSON.stringify(value) ?? 'Unavailable';
  const counts = (total, failures, errors) =>
    [number(total - failures - errors) + ' kept', number(failures) + ' failed',
      errors ? number(errors) + ' incomplete' : ''].filter(Boolean).join(' · ');
  checkedCount.textContent = number(total) + ' checked';
  if (!total) {
    set('summary', 'No completed trials to show.');
    return;
  }
  get('console').hidden = false;
  const warning = results.falseSuccesses ? ' · ' + number(results.falseSuccesses) + ' failed despite HTTP success' : '';
  set('summary', counts(total, failures, errors) + warning);
  if (total > groups.length) set('coverage', 'One example per outcome and release pair for each journey and deployment point.');
  let current;

  function options(control, values, selected) {
    control.replaceChildren(...[...new Set(values)].map(value => new Option(label(value), value)));
    if (selected && values.includes(selected)) control.value = selected;
  }

  function renderDetails() {
    const r = current[outcome.value];
    const state = outcome.value;
    const title = label(current.from) + ' → ' + label(current.to);
    set('selected', title + ' · ' + label(state));
    get('selected').className = state === 'pass' ? 'kept' : 'lost';
    set('duration', Number.isFinite(r.durationMs) ? number(r.durationMs) + ' ms' : '');
    set('sample', counts(current.count, current.failures, current.errors));
    const code = r.status >= 100 && r.status <= 599 ? 'HTTP ' + r.status + ' · ' : '';
    set('message', code + (r.message || 'No confirmation'));
    set('expected', text(r.expected));
    set('actual', text(r.actual));
    get('actual').className = get('selected').className;
    set('reason', state === 'pass' ? '' : r.reason || '');
    get('steps').replaceChildren(...(r.steps ?? []).map(step => {
      const item = document.createElement('li');
      item.textContent = text(step);
      return item;
    }));
    get('timeline').hidden = !r.steps?.length;
    const replay = current.kind !== 'custom' && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(r.id);
    const suffix = results.policy ? ' --policy ' + results.policy : '';
    const base = 'npm run replay -- ' + r.id;
    const pair = replay && suffix && r.repaired;
    const prefix = pair ? base + '\n' : '';
    get('comparison-note').hidden = !pair;
    set('command', replay ? prefix + base + suffix : r.id);
    clearTimeout(timer);
    copy.textContent = replay ? 'Copy command' : 'Copy ID';
  }

  copy.onclick = async () => {
    const command = get('command');
    const value = command.textContent;
    const original = command.textContent.startsWith('npm run') ? 'Copy command' : 'Copy ID';
    try {
      await navigator.clipboard.writeText(value);
      if (value === command.textContent) copy.textContent = 'Copied';
    } catch {
      if (value !== command.textContent) return;
      const range = document.createRange();
      range.selectNodeContents(command);
      document.getSelection().removeAllRanges();
      document.getSelection().addRange(range);
      copy.textContent = 'Text selected';
    }
    if (value === command.textContent) {
      clearTimeout(timer);
      timer = setTimeout(() => { copy.textContent = original; }, 1800);
    }
  };

  function inspect(group, button) {
    current = group;
    get('next').hidden = !groups.some(item => item !== group && item.failures);
    for (const cell of matrix.querySelectorAll('button')) {
      cell.setAttribute('aria-pressed', String(cell === button));
    }
    const states = ['fail', 'error', 'pass'].filter(key => group[key]);
    options(outcome, states);
    get('outcomes').hidden = states.length < 2;
    renderDetails();
  }

  function addCell(td, group) {
    if (!group) {
      td.textContent = '—';
      td.className = 'missing';
      td.title = 'No trial';
      return;
    }
    const cell = document.createElement('button');
    const failed = group.errors + group.failures;
    const mixed = [group.fail, group.error, group.pass].filter(Boolean).length > 1;
    cell.className = 'cell ' + (failed ? 'lost' : 'kept');
    cell.textContent = '✓ Kept';
    if (mixed) cell.textContent = 'Mixed';
    else if (group.failures) cell.textContent = '× Fail';
    else if (group.errors) cell.textContent = 'Error';
    cell.title = label(group.from) + ' to ' + label(group.to) + ', ' + counts(group.count, group.failures, group.errors);
    cell.setAttribute('aria-label', cell.title);
    cell.onclick = () => inspect(group, cell);
    td.appendChild(cell);
    return cell;
  }

  function renderMatrix(preferred) {
    const matches = groups.filter(r => r.kind === journey.value && r.cut === cut.value);
    const priority = preferred ?? matches.find(r => r.failures) ?? matches.find(r => r.errors) ?? matches.find(r => r.pass?.repaired) ?? matches[0];
    const versions = new Set(matches.flatMap(r => [r.from, r.to]));
    const order = ['old', 'prepare', 'activate', 'new'];
    const labels = [...versions].sort((a,b) => order.indexOf(a) - order.indexOf(b));
    const failed = matches.filter(r => r.failures > 0).length;
    set('group-summary', failed + ' of ' + matches.length + (matches.length === 1 ? ' pair failed' : ' pairs failed'));
    set('matrix-note', 'Rows show the starting release. Columns show the target release.' +
      (matches.length < labels.length ** 2 ? ' A dash means untested.' : ''));
    matrix.replaceChildren();
    const header = matrix.createTHead().insertRow();
    heading(header, 'From ↓', 'col');
    for (const version of labels) heading(header, label(version), 'col');
    const body = matrix.createTBody();
    let selected;
    for (const from of labels) {
      const row = body.insertRow();
      heading(row, label(from), 'row');
      for (const to of labels) {
        const group = matches.find(r => r.from === from && r.to === to);
        const cell = addCell(row.insertCell(), group);
        if (priority === group) selected = cell;
      }
    }
    inspect(priority, selected);
  }

  function chooseJourney(initialCut, preferred) {
    const matching = groups.filter(r => r.kind === journey.value);
    options(cut, matching.map(r => r.cut), initialCut);
    renderMatrix(preferred);
  }

  const first = groups.find(r => r.failures) ?? groups.find(r => r.errors) ?? groups.find(r => r.pass?.repaired) ?? groups[0];
  options(journey, groups.map(r => r.kind), first.kind);
  chooseJourney(first.cut, first);
  journey.onchange = () => chooseJourney(cut.value);
  cut.onchange = () => renderMatrix();
  get('next').onclick = () => {
    const index = groups.indexOf(current) + 1;
    const target = groups.slice(index).find(r => r.failures) ?? first;
    journey.value = target.kind;
    chooseJourney(target.cut, target);
  };
  outcome.onchange = renderDetails;
}

export function renderReport(results, policy, baseline = []) {
  const policyStr = serializePolicy(policy);
  const data = {
    candidate: { ...summarize(results, baseline), policy: policyStr },
    baseline: baseline.length ? summarize(baseline, []) : undefined
  };
  const safeData = JSON.stringify(data).replaceAll('<', String.raw`\u003c`);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Timebomb: The tab that stayed open.</title>

<style>
  :root{--paper:#f6f5ee;--ink:#172924;--line:#d7dcd3;--muted:#56655d;--burn:#ad390f;--green:#11533b;--mono:ui-monospace,"SFMono-Regular",Consolas,monospace}
  *{box-sizing:border-box}
  body{margin:0 auto;padding:0 32px 36px;max-width:1220px;background:var(--paper);color:var(--ink);font:15px/1.45 system-ui,sans-serif}
  button,select{cursor:pointer;font:inherit;color:inherit}button:focus-visible,select:focus-visible{outline:3px solid #0567c6;outline-offset:3px}
  header,footer,.row{display:flex;align-items:center;justify-content:space-between;gap:12px}
  header{padding:18px 0;border-bottom:1px solid var(--ink)}
  .logo{display:flex;gap:8px;align-items:center;font:bold 21px/1.1 system-ui;letter-spacing:-.8px}
  .timer-svg{height:32px;width:32px}
  .label,footer{font:12px/1.5 var(--mono);color:var(--muted)}
  .label{text-transform:uppercase;letter-spacing:.065em}
  h1{font:normal clamp(42px,5.6vw,78px)/1.05 Georgia,serif;letter-spacing:-.05em;margin:12px 0;text-wrap:balance}
  #next{margin-left:auto;font-weight:600;font-size:14px;color:var(--burn);padding:7px 0;border:none;background:none}
  #next:hover{text-decoration:underline}
  h2,h3,p{margin:0}
  .intro{padding:28px 0}
  .intro p{color:var(--muted);font-size:17px}
  .lost{color:var(--burn)}.kept{color:var(--green)}
  .console{background:#fffefa;border:1px solid #c8d0c6;border-radius:14px;box-shadow:0 6px 24px #17292408}
  .filters{padding:14px 24px;border-bottom:1px solid var(--line);display:flex;align-items:center;gap:24px}
  #version{max-width:100%;margin-top:8px}
  .filters label{display:flex;align-items:center;gap:9px;font-weight:600;font-size:14px}
  select{padding:8px 10px;border-radius:6px;border:1px solid #c7cfc4;background:#fffefa}
  .split{display:grid;grid-template-columns:1fr 1fr}
  .panel{min-width:0;padding:24px}
  .panel+.panel{border-left:1px solid var(--line)}
  h2{font-size:20px;letter-spacing:-.04em;line-height:1.3}
  .hint{font-size:13px;color:var(--muted);margin-top:6px}
  table{width:100%;table-layout:fixed;border-collapse:separate;border-spacing:5px;margin:14px -5px}
  th{font:600 13px/1.3 system-ui;padding:5px 0}
  th[scope=row]{text-align:left}
  td{padding:0}
  .cell{border:0;border-radius:6px;background:#e4f1e8;width:100%;min-height:49px;font-size:14px;font-weight:600;position:relative;padding:5px 0}
  .cell.lost{background:#ffe6d6}
  .cell:hover{filter:brightness(.96)}
  .cell[aria-pressed=true]{color:white;background:var(--green)}
  .cell.lost[aria-pressed=true]{background:var(--burn)}
  .missing{text-align:center;color:var(--muted)}
  .comparison{display:grid;gap:14px;margin:22px 0 15px}
  .hint{overflow-wrap:anywhere} #reason{margin-bottom:16px} #outcomes:not([hidden]){display:block;margin-top:10px;font-size:14px} #outcomes select{padding:5px}
  th{overflow-wrap:anywhere} .replay code{white-space:pre-wrap}
  .comparison div{display:grid;grid-template-columns:145px 1fr;align-items:baseline;gap:10px}
  .comparison dt{color:var(--muted);font-size:14px}
  .comparison dd{margin:0;font:14px/1.45 var(--mono);white-space:pre-wrap;overflow-wrap:anywhere}
  .replay{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px 10px 16px;color:#f9fff9;background:#152b24;border-radius:8px;font:13px/1.5 var(--mono);overflow-wrap:anywhere}
  .replay button{font:600 13px system-ui;border:1px solid #658279;color:white;border-radius:5px;background:#27493b;padding:7px 10px;white-space:nowrap}
  .replay button:hover{background:#38614f}
  details{margin-top:14px;border-top:1px solid var(--line);padding-top:12px}
  summary{font-size:14px;cursor:pointer;font-weight:600}
  ol{padding-left:24px;font-size:14px;overflow-wrap:anywhere}
  footer{margin-top:14px;flex-wrap:wrap}
  @media(max-width:990px){.split{grid-template-columns:1fr}.panel+.panel{border-left:0;border-top:1px solid var(--line)}body{max-width:750px}}
  @media(max-width:600px){
    body{padding:0 12px 20px}
    .filters{display:grid;grid-template-columns:1fr 1.5fr;gap:8px;padding:14px}
    .filters label{min-width:0;display:grid;gap:4px}
    #next{grid-column:1/-1;padding:2px 0}
    select{min-width:0;padding:8px;font-size:13px}
    .intro{padding:20px 0}
    .intro p{font-size:15px}
    .panel{padding:15px 12px}
    .row{flex-wrap:wrap;gap:6px}
    .label{font-size:11px}
    th,.cell{font-size:11px}
    table{border-spacing:3px;width:calc(100% + 6px);margin:10px -3px}
    .comparison div{grid-template-columns:1fr;gap:2px}
  }
</style>
</head>
<body>
<header>
  <div class="wordmark logo">
    <svg aria-hidden="true" class="timer-svg" viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round">
      <circle cx="16" cy="18" r="11.5"/><path d="M13 2h6M16 2v4M24 9l3-3M25 4l4 4"/>
      <path stroke="#cc4b19" d="M16 11v7l5 3"/><circle cx="16" cy="18" r="1.5" fill="#cc4b19" stroke="none"/>
    </svg>
    Timebomb
  </div>
  <div class="status-badge label" id="checked-count"></div>
</header>
<main>
  <div class="intro">
    <h1>The tab that stayed open.</h1>
    <p id="summary"></p>
${baseline.length ? `    <label>Compare runs <select id="version">
      <option value="before">Before · original behavior</option>
      <option value="after">After · ${policyStr}</option>
    </select></label>` : policyStr && `    <p class="label">Candidate policy · ${policyStr}</p>`}
  </div>
  <div class="console" id="console" hidden>
    <div class="controls filters">
      <label>Journey <select id="journey-filter"></select></label>
      <label>Deploy <select id="cut-filter"></select></label>
      <button id="next">Next failure →</button>
    </div>
    <div class="grid split">
      <section class="panel">
        <div class="row">
          <h2>Release matrix</h2>
          <span id="group-summary" class="label"></span>
        </div>
        <p class="hint" id="instructions">Select a pair to inspect the write and the independent read.</p>
        <table id="matrix" aria-label="Starting release by target release" aria-describedby="instructions">
          <thead><tr><th scope="col">Releases</th></tr></thead>
        </table>
        <p class="hint" id="matrix-note"></p>
      </section>
      <section class="panel" id="details" aria-label="Trial details">
        <div class="row" aria-live="polite">
          <h2 id="selected">Select a release pair</h2>
          <span class="label" id="duration"></span>
        </div>
        <p class="hint" id="sample"></p>
        <label id="outcomes" hidden>Inspect <select id="outcome"></select></label>
        <dl class="comparison">
          <div><dt>What the user saw</dt><dd id="message"></dd></div>
          <div><dt>Expected</dt><dd id="expected"></dd></div>
          <div><dt>What survived</dt><dd id="actual"></dd></div>
        </dl>
        <p id="reason" class="hint"></p>
        <p class="hint" id="comparison-note" hidden>Replay both versions. The first lost the edit. The second preserved it.</p>
        <div class="replay">
          <code id="command"></code>
          <button id="copy" aria-live="polite">Copy</button>
        </div>
        <details id="timeline"><summary>Trial timeline</summary><ol id="steps"></ol></details>
      </section>
    </div>
  </div>
</main>
<footer><span>Timebomb / Deployment checks</span><span id="coverage"></span></footer>
<script type="application/json" id="report-data">${safeData}</script>
<script>${heading.toString()}
(${init.toString()})();</script>
</body>
</html>`;
}

