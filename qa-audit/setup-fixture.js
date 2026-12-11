const fs = require('node:fs');
const path = require('node:path');
const { api } = require('./lib');

const SESSION_DIR = path.join(__dirname, 'sessions');
const load = (email) =>
  JSON.parse(
    fs.readFileSync(
      path.join(SESSION_DIR, `${email.replace(/[^a-z0-9.@]/gi, '_')}.json`),
      'utf8',
    ),
  );

(async () => {
  const owner = load('qa-p1-owner@example.com');
  const outsider = load('qa-p1-outsider@example.com');
  const base = 'http://127.0.0.1:3100';
  owner.base = base;
  outsider.base = base;

  const list = await api(owner, 'GET', '/api/workspaces');
  console.log('workspaces', list.status, JSON.stringify(list.json));

  const a = await api(owner, 'POST', '/api/workspaces', { name: 'QA Client A' });
  const b = await api(owner, 'POST', '/api/workspaces', { name: 'QA Client B' });
  console.log('create A', a.status, a.json && a.json.id);
  console.log('create B', b.status, b.json && b.json.id);

  const invites = {};
  for (const [email, role] of [
    ['qa-p1-admin@example.com', 'ADMIN'],
    ['qa-p1-member@example.com', 'MEMBER'],
    ['qa-p1-viewer@example.com', 'VIEWER'],
  ]) {
    const r = await api(owner, 'POST', `/api/workspaces/${a.json.id}/invitations`, { email, role });
    invites[email] = r.json;
    console.log('invite', email, r.status, JSON.stringify(r.json));
  }

  const o = await api(outsider, 'POST', '/api/workspaces', { name: 'QA Outsider Co' });
  console.log('outsider workspace', o.status, o.json && o.json.id);

  fs.writeFileSync(
    path.join(__dirname, 'fixture.json'),
    JSON.stringify({ workspaceA: a.json, workspaceB: b.json, outsiderWorkspace: o.json, invites }, null, 2),
  );
})().catch((e) => { console.error(e); process.exit(1); });
