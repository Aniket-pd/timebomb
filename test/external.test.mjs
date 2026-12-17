import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validateTarget} from '../src/external.mjs';
import journey from '../examples/journey.mjs';

test('only exact, distinct loopback HTTP origins and same-origin journey paths', () => {
  const good = {oldURL:'http://127.0.0.1:4101', newURL:'http://127.0.0.1:4102', journey};
  for (const oldURL of [good.newURL, 'http://127.0.0.1.example:4101', 'http://127.1:4101',
    'http://user@127.0.0.1:4101', 'https://127.0.0.1:4101', 'http://127.0.0.1:0']) {
    assert.throws(() => validateTarget({...good, oldURL}));
  }
  for (const path of ['https://example.test', '//example.test', '/\\example.test']) {
    assert.throws(() => validateTarget({...good, journey:{...journey, path}}));
  }
});

async function host(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return 'http://127.0.0.1:' + server.address().port;
}

test('two independent HTTP builds, shared data, blocked unrelated requests, resumable Omega run', async t => {
  let draft = '', resets = 0, escapes = 0;
  const unrelated = await host(t, (_, res) => {escapes++; res.end();});
  const build = field => host(t, async (req, res) => {
    if (req.url === '/test/reset' && req.method === 'POST') {
      draft = 'Empty';
      resets++;
      return res.end();
    }
    if (req.url === '/draft' && req.method === 'PATCH') {
      let data = '';
      for await (const part of req) data += part;
      draft = JSON.parse(data)[field] ?? draft;
      return res.end();
    }
    if (req.url === '/editor') {
      res.writeHead(200, {'Content-Type':'text/html;charset=UTF-8'});
      return res.end(`<input><button>Save</button><output></output>
        <img src="${unrelated}/probe"><img src="/redirect">
        <script>
          const input = document.querySelector('input');
          input.value = ${JSON.stringify(draft)};
          document.querySelector('button').onclick = async () => {
            await fetch('/draft',{method:'PATCH',body:JSON.stringify({${field}:input.value})});
            document.querySelector('output').textContent='Saved';
          };
        </script>`);
    }
    if (req.url === '/redirect') res.writeHead(302, {Location:unrelated});
    else res.writeHead(404);
    res.end();
  });
  const dir = await mkdtemp(join(tmpdir(), 'timebomb-check-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const args = ['scripts/check.mjs', '--old', await build('body'), '--new', await build('content'),
    '--journey', 'examples/journey.mjs', '--dir', dir];
  for (let i = 0; i < 2; i++) {
    const result = await promisify(execFile)(process.execPath,args,{timeout:60000}).catch(e => e);
    assert.equal(result.code, 2, result.stderr + result.stdout);
    assert.match(result.stdout, /2 regressions, 0 failed controls, 0 inconclusive/);
    assert.equal(resets, 12);
    assert.equal(escapes, 0);
  }
  const rows = JSON.parse(await readFile(join(dir,'results.json'),'utf8'));
  assert.equal(rows.length,12);
  assert.deepEqual(rows.filter(r => !r.ok).map(r => r.id), ['old-new-typed-1','new-old-typed-1']);
  assert.ok(rows.every(r => r.status === 200 && r.message === 'Saved'));
  assert.match(await readFile(join(dir,'report.html'),'utf8'), /old-new-typed-1/);
});
