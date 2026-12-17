// Adapt these selectors and endpoints to your two local test deployments.
export default {
  path: '/editor',
  async reset({oldURL}) {
    const response = await fetch(oldURL + '/test/reset', {method:'POST', redirect:'error', signal:AbortSignal.timeout(5000)});
    if (!response.ok) throw new Error('Reset the local test record before starting.');
  },
  async edit(page, seed) {
    const draft = 'Draft ' + seed + ' — keep this paragraph.';
    await page.getByRole('textbox').fill(draft);
    return draft;
  },
  async save(page) {
    const pending = page.waitForResponse(r =>
      new URL(r.url()).pathname === '/draft' && r.request().method() === 'PATCH');
    await page.getByRole('button', {name:'Save'}).click();
    const response = await pending;
    const confirmation = page.getByRole('status');
    await confirmation.waitFor({state:'visible'});
    return {status:response.status(), message:await confirmation.innerText()};
  },
  async read(page) {
    return page.getByRole('textbox').inputValue();
  },
};
