import test from 'node:test';
import assert from 'node:assert/strict';
import { startFixture } from '../src/fixture.mjs';

async function setup(t, kind) {
  const instance = await startFixture(kind);
  t.after(() => instance.close());
  return {
    ...instance,
    page: async () => (await fetch(instance.url)).text(),
    save: async fields => {
      const response = await fetch(instance.url + '/save', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(fields),
      });
      return response.status;
    },
  };
}

test('release switches preserve SQLite state without sharing it across fixtures', async t => {
  const first = await setup(t, 'editor');
  const second = await setup(t, 'editor');
  assert.match(first.url, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.notEqual(first.url, second.url);
  assert.equal(await first.save({body: 'First draft'}), 200);
  first.switchTo('new');
  assert.match(await first.page(), />First draft<\/textarea>/);
  assert.match(await second.page(), />Original<\/textarea>/);
  assert.equal(await first.save({body: 'Legacy edit'}), 200);
  assert.match(await first.page(), />First draft<\/textarea>/);
  assert.equal(await first.save({content: 'New edit'}), 200);
  first.switchTo('old');
  assert.match(await first.page(), />New edit<\/textarea>/);
});

test('dual-read editor round trips either wire format including empty strings and escaped text', async t => {
  const editor = await setup(t, 'editor');
  for (const version of ['prepare', 'activate']) {
    editor.switchTo(version);
    assert.equal(await editor.save({body: 'A&B "café" <tag> 📝'}), 200);
    assert.match(await editor.page(), /A&amp;B &quot;café&quot; &lt;tag&gt; 📝/);
    assert.equal(await editor.save({content: ''}), 200);
    assert.match(await editor.page(), /><\/textarea>/);
  }
});

test('the profile reproduces a changed default when the preference is omitted', async t => {
  const profile = await setup(t, 'profile');
  assert.equal(await profile.save({ name: 'Ada' }), 200);
  assert.doesNotMatch(await profile.page(), /<input[^>]+id="newsletter"[^>]+checked/);
  profile.switchTo('new');
  assert.equal(await profile.save({ name: 'Ana' }), 200);
  assert.match(await profile.page(), /<input[^>]+id="newsletter"[^>]+checked/);
  assert.equal(await profile.save({ name: 'Ana', newsletter: false }), 200);
  assert.doesNotMatch(await profile.page(), /<input[^>]+id="newsletter"[^>]+checked/);
});

test('a compatibility release preserves an existing opt-in and explicit opt-out', async t => {
  const profile = await setup(t, 'profile');
  for (const version of ['prepare','activate']) {
    profile.switchTo('new');
    assert.equal(await profile.save({name: 'Ada', newsletter: true}), 200);
    profile.switchTo(version);
    assert.equal(await profile.save({name: 'Ana'}), 200);
    const page = await profile.page();
    assert.match(page, /value="Ana"/);
    assert.match(page, /<input[^>]+id="newsletter"[^>]+checked/);
    assert.equal(await profile.save({name: 'Kay', newsletter: false}), 200);
    assert.doesNotMatch(await profile.page(), /<input[^>]+id="newsletter"[^>]+checked/);
  }
});

test('invalid requests leave the previous draft unchanged', async t => {
  await assert.rejects(startFixture('other'), /Unsupported fixture/);
  const editor = await setup(t, 'editor');
  assert.throws(() => editor.switchTo('beta'), /Invalid release/);
  assert.equal(await editor.save({body: 42}), 400);
  const invalid = await fetch(editor.url + '/save', {method: 'POST', body: '{'});
  assert.equal(invalid.status, 400);
  const missing = await fetch(editor.url + '/wrong', {method: 'POST'});
  assert.equal(missing.status, 404);
  assert.match(await editor.page(), />Original<\/textarea>/);
});
