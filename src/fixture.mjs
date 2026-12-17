import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';

const escape = (str) => String(str).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));

function setupDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE data (value TEXT, newsletter INTEGER)');
  db.prepare("INSERT INTO data (value, newsletter) VALUES ('Original', 0)").run();
  return db;
}

function getTemplate(kind, version, record) {
  const isEditor = kind === 'editor';
  const checked = record.newsletter ? 'checked' : '';
  const inputs = isEditor
    ? `<textarea aria-label="Draft" id="value">${escape(record.value)}</textarea>`
    : `<input type="text" aria-label="Name" id="name" value="${escape(record.value)}"><input type="checkbox" id="newsletter" aria-label="Newsletter" ${checked}>Newsletter`;
  
  return `
    <!doctype html><html lang="en"><meta charset="utf-8">
    <title>Timebomb | Release sandbox</title>
    <style>body{margin:12vh auto;max-width:540px;background:#f7f6ef;color:#132925;font:18px system-ui}input[type=text],textarea{box-sizing:border-box;width:100%;padding:16px;margin:14px 0;font:inherit;border:1px solid #aba;border-radius:6px}button{display:block;background:#143f35;color:white;border:0;border-radius:6px;font:inherit;padding:8px 26px;margin:16px 0}</style>
    <body>TIMEBOMB / ${version}<h1>${isEditor ? "Edit draft" : "Edit profile"}</h1>
    ${inputs}
    <button id="save">Save</button>
    <div id="status"></div>
    <script>
      const version = '${version}';
      document.getElementById('save').onclick = async () => {
        const body = {};
        if ('${kind}' === 'editor') {
          const key = ['old','prepare'].includes(version) ? 'body' : 'content';
          body[key] = document.getElementById('value').value;
        } else {
          body.name = document.getElementById('name').value;
          if (['new', 'activate'].includes(version)) body.newsletter = document.getElementById('newsletter').checked;
        }
        const res = await fetch('/save', { method: 'POST', body: JSON.stringify(body) });
        if (res.ok) document.getElementById('status').innerText = 'Saved';
      };
    </script>
    </body></html>
  `;
}

function validateSchema(kind, version) {
  if (kind === 'editor') {
    if (version === 'old') return z.object({ body: z.string().optional() });
    if (version === 'new') return z.object({ content: z.string().optional() });
    return z.object({ body: z.string().optional(), content: z.string().optional() });
  }

  return z.object({ name: z.string(), newsletter: z.boolean().optional() });
}

function persist(db, kind, version, policy, body) {
  const json = JSON.parse(body);
  const dualRead = kind === 'editor' && policy.editor === 'dual';
  const schema = validateSchema(kind, dualRead ? 'activate' : version);
  const data = schema.parse(json);
  
  if (kind === 'profile') {
    const newsletter = data.newsletter ?? (version === 'new' && policy.profile !== 'preserve' ? true : null);
    db.prepare("UPDATE data SET value = ?, newsletter = COALESCE(?, newsletter)").run(data.name, newsletter === null ? null : Number(newsletter));
  } else {
    db.prepare("UPDATE data SET value = COALESCE(?, value)").run(data.body ?? data.content ?? null);
  }
}

export async function startFixture(kind, policy = {}) {
  if (!['editor','profile'].includes(kind)) throw new Error('Unsupported fixture');
  const db = setupDb();
  let version = 'old';
  
  const server = createServer(async (req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(getTemplate(kind, version, db.prepare('SELECT * FROM data').get()));
    }
    
    if (req.method === 'POST' && req.url === '/save') {
      let body = '';
      req.setEncoding('utf8');
      for await (const chunk of req) body += chunk;
      try {
        persist(db, kind, version, policy, body);
        return res.writeHead(200).end();
      } catch {
        return res.writeHead(400).end();
      }
    }
    res.writeHead(404).end();
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  
  return {
    url: `http://127.0.0.1:${port}`,
    switchTo: (v) => { if (!['old','new','prepare','activate'].includes(v)) throw new Error('Invalid release');
      version = v; },
    close: () => new Promise(resolve => server.close(() => { db.close(); resolve(); }))
  };
}