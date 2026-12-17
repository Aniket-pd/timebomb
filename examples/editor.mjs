import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import { createServer } from 'node:http';

export function createStore() {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE draft (id INTEGER PRIMARY KEY, draft_text TEXT)");
  db.exec("INSERT INTO draft (id, draft_text) VALUES (1, 'Original')");
  return db;
}

export async function startBuild(db, field, fixed) {
  if (!['body', 'content'].includes(field)) throw new Error('Unexpected field');
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'POST' && req.url === '/test/reset') {
      db.prepare("UPDATE draft SET draft_text = 'Original' WHERE id = 1").run();
      res.writeHead(200);
      return res.end();
    }
    if (req.method === 'GET' && req.url === '/editor') {
      const row = db.prepare("SELECT * FROM draft WHERE id = 1").get();
      const val = row.draft_text;
      res.writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8' });
      return res.end(`
        <!doctype html><html lang="en"><title>Draft release · ${field}</title>
        <label for="val">Draft</label>
        <textarea id="val">${val.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</textarea>
        <button id="save" onclick="save()">Save</button>
        <div id="status" role="status"></div>
        <script>
          async function save() {
            const body = JSON.stringify({ ${field}: document.getElementById('val').value });
            const response = await fetch('/draft', { method: 'PATCH', body });
            document.getElementById('status').textContent = response.ok ? 'Saved' : 'Rejected';
          }
        </script>
      `);
    }
    if (req.method === 'PATCH' && req.url === '/draft') {
      try {
        const patch = await readPatch(req);
        const text = fixed ? patch.body ?? patch.content : patch[field];
        // Both releases share one row. Only the accepted request key differs.
        if (text !== undefined) db.prepare('UPDATE draft SET draft_text = ? WHERE id = 1').run(text);
        res.writeHead(200);
      } catch {
        res.writeHead(400);
      }
      return res.end();
    }
    res.writeHead(404);
    res.end();
  });

  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

async function readPatch(req) {
  req.setEncoding('utf8');
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 65_536) throw new Error('Draft too long');
  }
  const patch = JSON.parse(data);
  const keys = Object.keys(patch);
  if (keys.length !== 1 || !['body', 'content'].includes(keys[0]) || typeof patch[keys[0]] !== 'string') {
    throw new Error('Expected a single text field');
  }
  return patch;
}
