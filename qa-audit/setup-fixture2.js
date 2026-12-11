// Create a clean workspace fixture for role tests (Section 4). Audit harness only.
const fs = require('node:fs');
const path = require('node:path');
const Redis = require('../backend/node_modules/ioredis');
const { api } = require('./lib');

const load = (email) =>
  JSON.parse(
    fs.readFileSync(
      path.join(__dirname, 'sessions', `${email.replace(/[^a-z0-9.@]/gi, '_')}.json`),
      'utf8',
    ),
  );

const BASE = 'http://127.0.0.1:3100';

async function tokensFor(ids) {
  const redis = new Redis({ host: '127.0.0.1', port: 6379 });
  const map = new Map();
  for (const id of ids) {
    const key = `bull:notifications:workspace-invite-${id}`;
    if ((await redis.type(key)) !== 'hash') continue;
    const data = await redis.hgetall(key);
    if (!data.data) continue;
    map.set(id, new URL(JSON.parse(data.data).inviteUrl).searchParams.get('token'));
  }
  await redis.quit();
  return map;
}

(async () => {
  const owner = load('qa-p1-owner@example.com');
  owner.base = BASE;

  const c = await api(owner, 'POST', '/api/workspaces', { name: 'QA Role Workspace C' });
  const d = await api(owner, 'POST', '/api/workspaces', { name: 'QA Isolation Workspace D' });
  console.log('workspace C', c.status, c.json && c.json.id);
  console.log('workspace D', d.status, d.json && d.json.id);

  const invites = {};
  for (const [email, role] of [
    ['qa-p1-admin@example.com', 'ADMIN'],
    ['qa-p1-member@example.com', 'MEMBER'],
    ['qa-p1-viewer@example.com', 'VIEWER'],
  ]) {
    const r = await api(owner, 'POST', `/api/workspaces/${c.json.id}/invitations`, { email, role });
    invites[email] = r.json;
    console.log('invite', email, r.status, r.json && r.json.id);
  }

  const tokens = await tokensFor(Object.values(invites).map((i) => i.id));
  const results = {};
  for (const email of Object.keys(invites)) {
    const s = load(email);
    s.base = BASE;
    const token = tokens.get(invites[email].id);
    const r = await api(s, 'POST', '/api/workspaces/invitations/accept', { token });
    results[email] = { status: r.status, body: r.json };
    console.log('accept', email, r.status, JSON.stringify(r.json));
  }

  fs.writeFileSync(
    path.join(__dirname, 'fixture2.json'),
    JSON.stringify({ workspaceC: c.json, workspaceD: d.json, invites, results }, null, 2),
  );
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
