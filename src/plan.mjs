const kinds = ['editor', 'profile'];
const states = ['old', 'prepare', 'activate', 'new'];
const moments = new Set(['before', 'typed', 'saved']);

function validSeed(seed) {
  return Number.isInteger(seed) && seed >= 1 && seed <= 10_000;
}

const pairs = kinds.flatMap(kind =>
  states.flatMap(from => states.map(to => ({ kind, from, to })))
);

export function makePlan({ seeds = 1, cuts = ['typed'] } = {}) {
  if (!validSeed(seeds)) throw new RangeError('Expected 1–10000 seeds');
  if (!Array.isArray(cuts) || !cuts.length || new Set(cuts).size !== cuts.length ||
      !cuts.every(cut => moments.has(cut))) {
    throw new RangeError('Expected unique cuts from before, typed, saved');
  }
  const specs = [];
  for (let seed = 1; seed <= seeds; seed++) {
    for (const { kind, from, to } of pairs) {
      for (const cut of cuts) {
        const id = [kind, from, to, cut, seed].join('-');
        specs.push({ kind, from, to, cut, seed, id });
      }
    }
  }
  return specs;
}

export function parseId(id) {
  if (typeof id !== 'string') throw new TypeError('Replay requires an ID');
  const parts = id.split('-');
  const [kind, from, to, cut, raw] = parts;
  const seed = Number(raw);
  if (parts.length !== 5 || !kinds.includes(kind) || !states.includes(from) ||
      !states.includes(to) || !moments.has(cut) || !validSeed(seed) || String(seed) !== raw) {
    throw new Error('Invalid replay ID. Example: editor-old-new-typed-1');
  }
  return { kind, from, to, cut, seed, id };
}
