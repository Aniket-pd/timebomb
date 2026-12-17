import { createPool } from './pool.mjs';
import { chromium } from 'playwright-core';
import { startFixture } from './fixture.mjs';

export async function launchBrowser() {
  const browser = await chromium.launch({
    channel: 'chrome',
    executablePath: process.env.CHROME_PATH
  });
  if (!process.env.TIMEBOMB_COLD) browser.timebombPool = createPool(browser);
  return browser;
}

// Systematic text boundaries, combining marks, non-Latin scripts and HTML-sensitive input.
export function sampleText(seed, kind) {
  if (seed === 1) return kind === 'editor' ? 'Keep this paragraph' : 'Ana';
  const samples = ['Élodie', 'A&B', '✍️', '東京', 'नमस्ते', '👩🏽‍💻', 'مريم', '<draft>', '"quoted"', "O'Neil", 'e\u0301', '🇮🇳'];
  const boundaries = [1,2,3,7,8,15,16,31,32,63,64,127,128,255,256,511,512,1023,1024,2047,2048];
  const size = boundaries[Math.floor(seed / samples.length) % boundaries.length];
  const token = samples[seed % samples.length];
  const gap = kind === 'editor' && seed % 3 === 0 ? '\n' : ' ';
  return token + gap + 'x'.repeat(size) + gap + samples[Math.floor(seed / 252) % samples.length] + ' #' + seed;
}

export async function runTrial(browser, spec, hooks = {}) {
  const start = Date.now();
  const steps = [];
  let status = 0;
  let message;
  let expected = '';
  let actual = '';
  let ok = true;
  let reason = '';
  
  let fixture;
  let context;
  let page, verifyContext, slot;

  try {
    fixture = await startFixture(spec.kind, hooks.policy);
    steps.push(`Started fixture for ${spec.kind}`);

    // Initial switch
    fixture.switchTo(spec.from);
    steps.push(`Switched to ${spec.from}`);

    // Handle 'before' cut
    if (spec.cut === 'before') {
      fixture.switchTo(spec.to);
      steps.push(`Switched to ${spec.to} before navigation`);
    }

    if (browser.timebombPool) {
      slot = await browser.timebombPool.acquire();
      page = slot.page;
    } else {
      context = await browser.newContext();
      context.setDefaultTimeout(8000);
      page = await context.newPage();
    }

    await page.goto(fixture.url);
    steps.push(`Navigated to ${fixture.url}`);

    const isEditor = spec.kind === 'editor';
    const value = sampleText(spec.seed, spec.kind);
    const name = value;

    if (isEditor) {
      await page.fill('#value', value);
      expected = value;
    } else {
      await page.fill('#name', name);
      // Profile must leave checkbox unchanged (initially false)
      expected = `${name}:false`;
    }
    steps.push('Typed inputs');

    // Handle 'typed' cut
    if (spec.cut === 'typed') {
      fixture.switchTo(spec.to);
      steps.push(`Switched to ${spec.to} after typing`);
    }

    // Save
    const [response] = await Promise.all([
      page.waitForResponse(r => r.url() === fixture.url + '/save' && r.request().method() === 'POST'),
      page.click('#save')
    ]);
    const responseCode = response.status();
    await page.waitForSelector('#status', { state: 'visible' });
    const statusText = await page.textContent('#status');
    
    message = statusText;
    if (statusText !== 'Saved') {
      throw new Error(`Expected "Saved", got "${statusText}"`);
    }
    steps.push('UI acknowledged Save');

    // Handle 'saved' cut
    if (spec.cut === 'saved') {
      fixture.switchTo(spec.to);
      steps.push(`Switched to ${spec.to} after save`);
    }

    // Verify
    if (!slot) verifyContext = await browser.newContext();
    const verifyPage = slot?.verifyPage ?? await verifyContext.newPage();
    await verifyPage.goto(fixture.url);
    
    if (isEditor) {
      const val = await verifyPage.inputValue('#value');
      actual = val;
    } else {
      const nameVal = await verifyPage.inputValue('#name');
      const newsletter = await verifyPage.isChecked('#newsletter');
      actual = `${nameVal}:${newsletter}`;
    }
    
    steps.push(actual === expected ? 'Independent read matched' : 'Independent read differed');
    if (actual !== expected) {
      ok = false;
      reason = 'Mismatch in persisted state';
    }
    
    status = responseCode;


    if (!ok && hooks.dir && spec.seed === 1) {
      const filename = spec.id.replace(/[^a-z0-9-]/gi, '_') + '.png';
      await verifyPage.screenshot({path: hooks.dir+'/'+filename});
    }
  } finally {
    slot?.release();
    await Promise.all([verifyContext?.close(),context?.close()]);
    if (fixture) await fixture.close();
  }
  return {
    ...spec,
    durationMs: Date.now() - start,
    status,
    message,
    expected,
    actual,
    ok,
    reason,
    steps
  };
}
