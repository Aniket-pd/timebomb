import test from 'node:test';
import assert from 'node:assert/strict';
import { makePlan, parseId } from '../src/plan.mjs';

test('default shift spans every release pair and both journeys', () => {
  const plan = makePlan();
  assert.equal(plan.length, 32);
  assert.equal(new Set(plan.map(spec => spec.id)).size, 32);
  assert.equal(plan[0].id, 'editor-old-old-typed-1');
  assert.equal(plan.at(-1).id, 'profile-new-new-typed-1');
  for (const spec of plan) assert.deepEqual(parseId(spec.id), spec);
});

test('three transition times are independent across seeds', () => {
  const plan = makePlan({ seeds: 2, cuts: ['before','typed','saved'] });
  assert.equal(plan.length, 192);
  assert.deepEqual(plan.at(-1), parseId('profile-new-new-saved-2'));
  assert.equal(parseId('editor-activate-prepare-before-10000').seed, 10000);
});

test('reject malformed or ambiguous replay IDs', () => {
  for (const id of [null, 'missing', 'editor-old-new-typed-1-extra', '../x-old-new-typed-1',
    'editor-x-new-typed-1', 'editor-old-x-typed-1', 'editor-old-new-x-1',
    ...['-1','1.5','1e2','01','1.txt','10001','0','NaN',''].map(n => 'editor-old-new-typed-' + n)]) {
    assert.throws(() => parseId(id), /ID/);
  }
});

test('invalid plan dimensions fail before any work', () => {
  for (const seeds of [-1,0,10001,1.2,'1']) assert.throws(() => makePlan({seeds}), RangeError);
  for (const cuts of [[],['typed','typed'],['x'],null]) assert.throws(() => makePlan({cuts}), RangeError);
});
