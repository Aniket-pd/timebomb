import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { renderReport } from '../src/report.mjs';

function example(overrides = {}) {
  return {
    id: 'editor-old-new-typed-1', kind: 'editor', from: 'old', to: 'new',
    cut: 'typed', status: 200, message: 'Saved', durationMs: 305,
    expected: 'Unpublished edit', actual: 'Original text', ok: false,
    steps: ['Submit', 'Reopen'], reason: 'Write discarded', ...overrides
  };
}

test('report is deterministic and bounded for repeated seeds', () => {
  const trials = Array.from({ length: 10000 }, (_, i) =>
    example({ id: 'editor-old-new-typed-' + (i+1), expected: 'Draft ' + (i+1) }));
  const html = renderReport(trials);
  assert.equal(html, renderReport(trials));
  assert.ok(html.length < renderReport([trials[0]]).length + 2048);
});

test('report escapes external text in markup and inline scripts', () => {
  const value = '</script><img src=x onerror="document.title=1"><script>';
  const html = renderReport([example({ actual: value, expected: value, reason: value, steps: [value] })]);
  assert.ok(!html.includes('<img src=x'));
});

test('inspect outcomes, change journey and replay on narrow screens', async t => {
  const browser = await chromium.launch(process.env.CHROME_PATH
    ? { executablePath: process.env.CHROME_PATH }
    : { channel:'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 360, height: 800 } });
  page.setDefaultTimeout(2000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const kept = example({id: 'editor-old-old-typed-1', to: 'old', ok: true, reason: '', actual:'Unpublished edit'});
  const custom = example({id:'custom-old-new-typed-1', kind:'custom', actual:'word'.repeat(150)});
  await page.setContent(renderReport([kept, example(), custom]));
  const body = page.locator('body');
  assert.match(await body.innerText(), /npm run replay -- editor-old-new-typed-1/);
  await page.click('#next');
  assert.equal(await page.inputValue('#journey-filter'), 'custom');
  await page.click('#next');
  assert.equal(await page.inputValue('#journey-filter'), 'editor');
  await page.locator('#matrix button').first().focus();
  await page.keyboard.press('Enter');
  assert.match(await body.innerText(), /npm run replay -- editor-old-old-typed-1/);
  await page.selectOption('#journey-filter','custom');
  assert.equal(await page.locator('#copy').textContent(), 'Copy ID');
  assert.ok(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth));
  const mixed = example({...kept, to:'new', id:'editor-old-new-typed-2'});
  await page.setContent(renderReport([mixed, example()]));
  await page.selectOption('#outcome','pass');
  assert.equal(await page.locator('#actual').textContent(), 'Unpublished edit');
  await page.setContent(renderReport([example({status:'error',message:'Server unavailable'})]));
  assert.match(await page.locator('#summary').innerText(), /1 incomplete/);
  await page.setContent(renderReport([]));
  assert.ok(await page.locator('#console').isHidden());
  assert.deepEqual(errors, []);
});


test('verified candidate selects a repaired pair and reproduces both outcomes', async t => {
  const browser = await chromium.launch({channel:'chrome',executablePath:process.env.CHROME_PATH});
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport:{width:360,height:800} });
  const kept = example({id:'editor-old-old-typed-1',to:'old',ok:true,actual:'Unpublished edit'});
  const repaired = example({ok:true,actual:'Unpublished edit'});
  await page.setContent(renderReport([kept,repaired],{editor:'dual',profile:'preserve'},[kept,example()]));
  const command = 'npm run replay -- ' + repaired.id;
  assert.equal(await page.textContent('#command'), command+'\n'+command+' --policy dual-preserve');
  assert.ok(await page.isVisible('#comparison-note'));
  await page.selectOption('#version','before');
  await page.waitForFunction(() => document.querySelector('#summary').textContent.includes('1 failed'));
  assert.equal(await page.textContent('#command'), command);
  assert.equal(await page.isVisible('#comparison-note'), false);
  await page.selectOption('#version','after');
  await page.waitForFunction(() => document.querySelector('#summary').textContent.includes('0 failed'));
  assert.ok(await page.isVisible('#comparison-note'));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
});
