import { parseArgs } from 'node:util';
import { mkdir, mkdtemp, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { runDirectory } from './paths.mjs';
import { pathToFileURL } from 'node:url';
import { launchBrowser, runTrial } from './trial.mjs';
import { shift } from './shift.mjs';
import { reviewTeam } from './advisor.mjs';
import { parsePolicy, serializePolicy } from './policy.mjs';
import { renderReport } from './report.mjs';
import { makePlan, parseId } from './plan.mjs';

const help = `Timebomb • Test the deployment between two clicks
  npm run demo                         32 mid-edit transitions
  npm run shift -- --seeds 4           96 transitions per seed
  npm run replay -- editor-old-new-typed-1
  npm run bench -- --workers 3         compare one worker against three

  --policy dual-preserve   Replay a fixture compatibility policy
  --dir runs/<folder>   Save or resume a matching run
  --workers 1–6    Parallel browser trials (default 3)
  --review         Ask two Tirion agents to review the evidence
  --fail-on-loss   Exit 1 for a failed trial (invalid arguments or run error: 2)`;

function count(value, max, flag) {
  const number = Number(value);
  if (String(number) !== value || !Number.isInteger(number) || number < 1 || number > max) {
    throw new Error('--' + flag + ' must be an integer from 1 to ' + max);
  }
  return number;
}

function getPlan(command, id, seeds) {
  if (command === 'replay') return [parseId(id)];
  if (command === 'run') return makePlan({ seeds, cuts: ['before', 'typed', 'saved'] });
  return makePlan();
}

function rejectRepeats(tokens) {
  const seen = new Set();
  for (const { kind, name } of tokens) {
    if (kind !== 'option') continue;
    if (seen.has(name)) throw new Error('Repeated flag --' + name);
    seen.add(name);
  }
}

export function parseCommand(args) {
  const { values, positionals, tokens } = parseArgs({
    args, strict: true, allowPositionals: true, tokens: true,
    options: {
      seeds: { type: 'string' }, dir: { type: 'string' }, workers: { type: 'string' },
      'fail-on-loss': { type: 'boolean' }, review: { type: 'boolean' }, policy: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  rejectRepeats(tokens);
  if (values.help || !args.length) return null;
  const [command, id] = positionals;
  const arity = command === 'replay' ? 2 : 1;
  if (!['run', 'bench', 'demo', 'replay'].includes(command) || positionals.length !== arity) {
    throw new Error('Expected demo, run, bench or replay <id>. See --help.');
  }
  if (values.seeds !== undefined && command !== 'run') throw new Error('--seeds requires run');
  if (values.dir !== undefined && !values.dir.trim()) throw new Error('Empty --dir');
  if (values.review && command === 'bench') throw new Error('Run --review outside bench');
  if (values.policy !== undefined && (command !== 'replay' || values.review)) {
    throw new Error('--policy requires replay without --review');
  }
  const policy = parsePolicy(values.policy);
  const seeds = count(values.seeds ?? '1', 10000, 'seeds');
  const specs = getPlan(command, id, seeds);
  if (policy) specs[0].policy = serializePolicy(policy);
  const concurrency = count(values.workers ?? '3', 6, 'workers');
  const dir = runDirectory(values.dir ?? join('runs', command + '-' + Date.now() + '-' + process.pid));
  return { command, dir, concurrency, review: values.review, failOnLoss: values['fail-on-loss'],
    specs, policy };
}

async function publish(dir, file, contents) {
  const target = join(dir, file);
  await writeFile(target + '.tmp', contents, { mode: 0o600 });
  await rename(target + '.tmp', target);
}

function progress(total, log) {
  let completed = 0;
  return result => {
    completed++;
    if (completed === 1 || completed % 50 === 0) log('Executed ' + completed + '/' + total + ' · ' + result.id);
  };
}

async function measure(options, browser, runtime) {
  const { dir, specs, concurrency, review } = options;
  await mkdir(dir, { recursive: true });
  const agentReview = review ? runtime.reviewTeam(dir, process.env.TIRION_BIN || join(homedir(), '.local/bin/tirion')) : undefined;
  const policy = options.policy;
  const started = performance.now();
  runtime.log('Run directory: ' + dir);
  const results = await runtime.shift({ dir, specs, concurrency, browser,
    onProgress: progress(specs.length, runtime.log), agentReview, runTrial: (b, s, h) => runTrial(b, s, { ...h, policy }) });
  const durationMs = performance.now() - started;
  const meta = { durationMs, concurrency, browser: browser.version(), node: process.version, count: results.length };
  await publish(dir, 'results.json', JSON.stringify(results));
  await publish(dir, 'timing.json', JSON.stringify(meta));
  await publish(dir, 'report.html', renderReport(results, policy));
  const failed = results.filter(result => !result.ok);
  runtime.log(results.length + ' checked · ' + failed.length + ' failed · ' + durationMs.toFixed(0) + ' ms');
  if (failed.length) {
    const p = policy ? ' --policy ' + serializePolicy(policy) : '';
    runtime.log('Replay: npm run replay -- ' + failed[0].id + p);
  }
  runtime.log(pathToFileURL(join(dir, 'report.html')).href);
  return { results, durationMs, failed: failed.length };
}

async function benchmark(options, browser, runtime) {
  await mkdir(options.dir, { recursive: true });
  const root = await mkdtemp(join(options.dir, 'bench-'));
  const first = await measure({ ...options, dir: join(root, 'serial'), concurrency: 1 }, browser, runtime);
  const second = await measure({ ...options, dir: join(root, 'parallel') }, browser, runtime);
  const verdicts = list => list.map(({id, ok, actual, expected, status}) => [id, ok, actual, expected, status]);
  if (JSON.stringify(verdicts(first.results)) !== JSON.stringify(verdicts(second.results))) {
    throw new Error('Benchmark verdicts differ. Check both reports.');
  }
  const ratio = first.durationMs / second.durationMs;
  runtime.log('Identical verdicts · 1 vs ' + options.concurrency + ' workers · ' + ratio.toFixed(2) + '× measured speedup');
  return second;
}

export async function main(args, overrides = {}) {
  const runtime = { launchBrowser, shift, reviewTeam, log: console.log, ...overrides };
  const options = parseCommand(args);
  if (!options) {
    runtime.log(help);
    return 0;
  }
  const browser = await runtime.launchBrowser();
  let closing;
  const stop = () => {
    runtime.log('Interrupted. Resume with the same arguments and --dir ' + options.dir);
    closing = Promise.resolve(browser.close()).catch(error => runtime.log(error.message));
  };
  process.once('SIGINT', stop);
  try {
    const execute = options.command === 'bench' ? benchmark : measure;
    const run = await execute(options, browser, runtime);
    if (closing) return 130;
    return options.failOnLoss && run.failed ? 1 : 0;
  } catch (error) {
    if (closing) return 130;
    throw error;
  } finally {
    process.off('SIGINT', stop);
    await (closing ?? browser.close());
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error('Timebomb: ' + error.message);
    process.exitCode = 2;
  }
}
