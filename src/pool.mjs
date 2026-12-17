export function createPool(browser) {
  let idle = [];
  let contexts = [];
  let closed = false;

  async function createSlot() {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const slot = {
      context,
      page,

    };
    return slot;
  }

  async function acquire() {
    if (closed) throw new Error('Pool has closed');
    let pair = idle.pop();
    if (!pair) {
      pair = await Promise.all([createSlot(),createSlot()]);
      contexts.push(...pair.map(slot => slot.context));
    }
    let released = false;
    return {
      page: pair[0].page,
      verifyPage: pair[1].page,
      release() {
        if (!released && !closed) idle.push(pair);
        released = true;
      }
    };
  }
  async function close() {
    closed = true;
    await Promise.all(contexts.map(ctx => ctx.close()));
    idle = [];
    contexts = [];
  }
  return { acquire, close };
}
