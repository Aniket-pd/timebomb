import {parseArgs} from 'node:util';
import {runDirectory,runFile,journeyModule} from '../src/paths.mjs';
import {pathToFileURL} from 'node:url';
import {readFile, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {chromium} from 'playwright-core';
import {checkJourney, validateTarget} from '../src/external.mjs';
import {renderReport} from '../src/report.mjs';
import {shift} from '../src/shift.mjs';

const usage = `Run an existing app through Timebomb's local deployment checks.

  node scripts/check.mjs --old http://127.0.0.1:4101 --new http://127.0.0.1:4102 --journey examples/journey.mjs

  --seeds N    12 sequential trials per seed (default 1)
  --dir PATH   Under runs/. Reuse only for resuming identical builds and hooks

Use a trusted .mjs file inside this checkout and a disposable shared database. Each case resets it.
See docs/adapter.md for the hooks. Exit codes: 0 passed, 1 incomplete, 2 failed.`;

function makeCases(seeds, target) {
  const cases = [];
  for (let seed = 1; seed <= seeds; seed++) {
    for (const cut of ['typed', 'before', 'saved']) {
      for (const [from, to] of [['old','old'], ['new','new'], ['old','new'], ['new','old']]) {
        cases.push({kind:'custom', id:`${from}-${to}-${cut}-${seed}`, from, to, cut, seed, target});
      }
    }
  }
  return cases;
}

async function main() {
  const string = {type:'string'};
  const {values} = parseArgs({options:{
    old:string, new:string, journey:string, dir:string, seeds:string, help:{type:'boolean', short:'h'}
  }});
  if (values.help || process.argv.length === 2) return console.log(usage);
  if (!values.journey || !values.old || !values.new) throw new Error(usage);
  if (!/^[1-9]\d{0,3}$/.test(values.seeds ?? '1')) throw new Error('Use 1–9999 seeds.');
  const dir = runDirectory(values.dir ?? 'runs/custom-' + Date.now());
  const source = journeyModule(values.journey);
  const {default: journey} = await import(pathToFileURL(source).href);
  const options = {journey, oldURL:values.old, newURL:values.new};
  const targets = validateTarget(options);
  const target = createHash('sha256').update(JSON.stringify(targets)).update(await readFile(source)).digest('hex');
  const specs = makeCases(Number(values.seeds ?? 1), target);
  const browser = await chromium.launch({channel:'chrome', executablePath:process.env.CHROME_PATH});
  try {
    console.log('Running ' + specs.length + ' local checks in ' + dir);
    const results = await shift({
      dir, specs, concurrency:1, browser,
      runTrial:(instance, spec) => checkJourney(instance, {...spec, ...options}),
    });
    const report = runFile(dir, 'report.html');
    await writeFile(runFile(dir, 'results.json'), JSON.stringify(results), {mode:0o600});
    await writeFile(report, renderReport(results), {mode:0o600});
    const {regressions, failedControls, inconclusive} = JSON.parse(await readFile(runFile(dir, 'verification.json'), 'utf8'));
    console.log(`${regressions} regressions, ${failedControls} failed controls, ${inconclusive} inconclusive`);
    console.log(pathToFileURL(report).href);
    if (results.some(r => !r.ok)) process.exitCode = 2;
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
