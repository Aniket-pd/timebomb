const releases = new Set(['old', 'new']);
const cuts = new Set(['before', 'typed', 'saved']);

function localOrigin(value) {
  if (typeof value !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(value)) {
    throw new Error('Use a bare http://127.0.0.1:PORT origin for each test build.');
  }
  return new URL(value).origin;
}

export function validateTarget({oldURL, newURL, journey}) {
  const old = localOrigin(oldURL);
  const candidate = localOrigin(newURL);
  if (old === candidate) throw new Error('Use different old and new server ports.');
  const path = journey?.path ?? '/';
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') ||
      path.includes('\\') || new URL(path, old).origin !== old) {
    throw new Error('journey.path must be an absolute path within the local app.');
  }
  for (const key of ['reset', 'edit', 'save', 'read']) {
    if (typeof journey[key] !== 'function') throw new Error('Expected a journey.' + key + ' hook.');
  }
  return {old, new: candidate, href: new URL(path, old).href};
}

// Keep a single browser origin across releases. Only change the port at the
// forwarding boundary. Never follow a redirect on behalf of the test app.
async function forward(route, targets, version) {
  const address = new URL(route.request().url());
  if (address.origin !== targets.old || address.protocol !== 'http:' ||
      address.username || address.password) return route.abort('blockedbyclient');
  address.port = new URL(targets[version]).port;
  let response;
  try {
    response = await route.fetch({url: address.href, maxRedirects: 0, timeout: 10000});
    if (response.status() >= 300 && response.status() < 400 && response.status() !== 304) {
      return await route.abort('blockedbyclient');
    }
    await route.fulfill({response});
  } catch {
    await route.abort('failed').catch(() => {});
  } finally {
    await response?.dispose();
  }
}

async function withPage(browser, targets, version, callback) {
  const context = await browser.newContext({serviceWorkers: 'block', acceptDownloads: false});
  try {
    context.setDefaultTimeout(10000);
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', route => forward(route, targets, version()));
    const page = await context.newPage();
    const response = await page.goto(targets.href, {waitUntil: 'domcontentloaded'});
    if (!response?.ok()) throw new Error('Unable to load local journey on ' + version());
    return await callback(page);
  } finally {
    await context.close();
  }
}

function assertText(value, hook) {
  if (typeof value !== 'string') throw new TypeError('journey.' + hook + ' must return a string.');
  return value;
}

export async function checkJourney(browser, {oldURL, newURL, journey, from, to, cut, seed = 1}) {
  const targets = validateTarget({oldURL, newURL, journey});
  if (!releases.has(from) || !releases.has(to) || !cuts.has(cut) ||
      !Number.isSafeInteger(seed) || seed < 1) throw new Error('Invalid journey specification.');
  const startTime = Date.now();
  const steps = [];
  let activeVersion = from;
  const deploy = phase => {
    if (cut !== phase) return;
    activeVersion = to;
    steps.push('Switched to ' + to + ' at ' + phase);
  };
  await journey.reset({oldURL: targets.old, newURL: targets.new, seed});
  steps.push('Reset shared test data');
  deploy('before');
  const result = await withPage(browser, targets, () => activeVersion, async page => {
    steps.push('Opened ' + activeVersion);
    const expected = assertText(await journey.edit(page, seed), 'edit');
    steps.push('Edited');
    deploy('typed');
    const {status, message} = await journey.save(page);
    if (!Number.isInteger(status) || status < 100 || status > 599 || typeof message !== 'string') {
      throw new TypeError('journey.save must return an HTTP status and a message string.');
    }
    steps.push('Save returned HTTP ' + status);
    deploy('saved');
    return {expected, status, message};
  });
  const actual = assertText(await withPage(browser, targets, () => activeVersion,
    page => journey.read(page)), 'read');
  steps.push('Read from ' + activeVersion + ' in a fresh browser context');
  const accepted = result.status >= 200 && result.status < 300;
  const ok = accepted && actual === result.expected;
  let reason = ok ? '' : 'The fresh read differs from the expected value.';
  if (!accepted) reason = 'The server did not accept the write.';
  return {
    kind: 'custom', id: `${from}-${to}-${cut}-${seed}`, from, to, cut, seed,
    ...result, actual, ok, reason, durationMs: Date.now() - startTime, steps,
  };
}
