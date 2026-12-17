import path from 'node:path';
import fs from 'node:fs';

if (typeof import.meta.main !== 'boolean') {
  throw new Error('Timebomb requires Node 24.2 or newer. Check node --version.');
}

const CHECKOUT_ROOT = path.resolve(import.meta.dirname, '..');
const RUNS_DIR = path.join(CHECKOUT_ROOT, 'runs');
const forbidden = new Set(['.git', 'node_modules', 'artifacts', 'runs']);

function validate(raw) {
  if (typeof raw !== 'string' || !raw.trim() || /[\\<>:"|?*]/.test(raw) ||
      raw.split('/').includes('..') || /\p{Cc}/u.test(raw)) {
    throw new Error('Unsafe path. Use a checkout-relative path without traversal.');
  }
}

// Check every component, including dangling links. The final target may not exist yet.
function checked(target, root, directory) {
  const relative = path.relative(root, target);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep) ||
      path.isAbsolute(relative) || !target.startsWith(root + path.sep)) {
    throw new Error('Path is outside the permitted directory');
  }
  let cursor = CHECKOUT_ROOT;
  for (const segment of path.relative(CHECKOUT_ROOT, target).split(path.sep)) {
    cursor = path.join(cursor, segment);
    const info = fs.lstatSync(cursor, { throwIfNoEntry: false });
    if (!info) break;
    const expectsDir = directory || cursor !== target;
    if (info.isSymbolicLink() || !(expectsDir ? info.isDirectory() : info.isFile())) {
      throw new Error('Unexpected file type or symbolic link');
    }
  }
  return target;
}

// Readers validate only each referenced file to avoid walking unrelated snapshots.
export function readRunDirectory(raw) {
  validate(raw);
  return checked(path.resolve(CHECKOUT_ROOT, raw), RUNS_DIR, true);
}

export function runDirectory(raw) {
  const target = readRunDirectory(raw);
  // The workflow can write nested checkpoints, temporary files and screenshots.
  // Reject a preexisting link before giving that tree to any writer.
  if (fs.existsSync(target)) {
    const entries = fs.readdirSync(target, {recursive: true, withFileTypes: true});
    if (entries.some(entry => entry.isSymbolicLink())) throw new Error('Symbolic links in a run directory');
  }
  return target;
}

export function runFile(dir, ...parts) {
  const root = readRunDirectory(dir);
  for (const part of parts) {
    validate(part);
    if (path.isAbsolute(part)) throw new Error('Expected a relative run file');
  }
  return checked(path.resolve(root, ...parts), root, false);
}

export function journeyModule(raw) {
  validate(raw);
  const target = checked(path.resolve(CHECKOUT_ROOT, raw), CHECKOUT_ROOT, false);
  const segments = path.relative(CHECKOUT_ROOT, target).toLowerCase().split(path.sep);
  if (!raw.endsWith('.mjs') || segments.some(name => forbidden.has(name)) ||
      !fs.lstatSync(target, {throwIfNoEntry:false})?.isFile()) {
    throw new Error('Use a trusted .mjs module inside the checkout');
  }
  return target;
}

export async function temporaryRun(prefix) {
  if (typeof prefix !== 'string' || !/^[a-zA-Z0-9-]+$/.test(prefix)) throw new Error('Invalid prefix');
  const start = checked(path.join(RUNS_DIR, prefix), RUNS_DIR, true);
  await fs.promises.mkdir(RUNS_DIR, {recursive:true});
  return fs.promises.mkdtemp(start);
}

export function artifactFile(name) {
  validate(name);
  const root = path.join(CHECKOUT_ROOT, 'artifacts');
  return checked(path.resolve(root, name), root, false);
}
