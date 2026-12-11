const fs = require('node:fs');
const path = require('node:path');
const Redis = require('../backend/node_modules/ioredis');
const { api } = require('./lib');

const SESSION_DIR = path.join(__dirname, 'sessions');
const load = (email) =>
  JSON.parse(
    fs.readFileSync(
      path.join(SESSION_DIR, `${email.replace(/[^a-z0-9.@]/gi, '_')}.json`),
      'utf8',
    ),
  );

async function inviteTokens() {
  const redis = new Redis({ host: '127.0.0.1', port: 6379 });
  const keys = (await redis.keys('bull:notifications:workspace-invite-*')).filter(
    (k) => !k.includes(':lock') && !k.includes(':repeat'),
  );
  const map = new Map();
  for (const key of keys) {
    const type = await redis.type(key);
    if (type !== 'hash') continue;
    const data = await redis.hgetall(key);
    if (!data.data) continue;
    const payload = JSON.parse(data.data);
    const token = new URL(payload.inviteUrl).searchParams.get('token');
    map.set(payload.invitationId, { token, ...payload });
  }
  await redis.quit();
  return map;
}

(async () => {
  const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixture.json'), 'utf8'));
  const tokens = await inviteTokens();
  const base = 'http://127.0.0.1:3100';
  const results = [];

  async function run(label, email, token, expect) {
    const s = load(email);
    s.base = base;
    const r = await api(s, 'POST', '/api/workspaces/invitations/accept', { token });
    results.push({ label, email, status: r.status, body: r.json, expect });
    console.log(label, r.status, JSON.stringify(r.json));
    return r;
  }

  // wrong-email acceptance attempt: viewer uses admin's token
  const adminInvite = tokens.get(fixture.invites['qa-p1-admin@example.com'].id);
  const memberInvite = tokens.get(fixture.invites['qa-p1-member@example.com'].id);
  const viewerInvite = tokens.get(fixture.invites['qa-p1-viewer@example.com'].id);

  await run('viewer-uses-admin-token', 'qa-p1-viewer@example.com', adminInvite.token, '409');
  await run('admin-accepts', 'qa-p1-admin@example.com', adminInvite.token, '201');
  await run('admin-reuses-token', 'qa-p1-admin@example.com', adminInvite.token, 'refused/one-time');
  await run('member-accepts', 'qa-p1-member@example.com', memberInvite.token, '201');
  await run('viewer-accepts', 'qa-p1-viewer@example.com', viewerInvite.token, '201');
  await run('outsider-uses-member-token', 'qa-p1-outsider@example.com', memberInvite.token, '409');

  // Invite to workspace B for member, then revoke, then attempt acceptance.
  const owner = load('qa-p1-owner@example.com');
  owner.base = base;
  let bInvites = await api(owner, 'GET', `/api/workspaces/${fixture.workspaceB.id}/invitations`);
  let bPending = (bInvites.json || []).find(
    (i) => i.email === 'qa-p1-member@example.com' && i.status === 'PENDING',
  );
  if (!bPending) {
    const created = await api(owner, 'POST', `/api/workspaces/${fixture.workspaceB.id}/invitations`, {
      email: 'qa-p1-member@example.com',
      role: 'MEMBER',
    });
    console.log('B invite', created.status, JSON.stringify(created.json));
    bPending = created.json;
  }
  const found = (await inviteTokens()).get(bPending.id);
  const revoke = await api(owner, 'POST', `/api/workspaces/${fixture.workspaceB.id}/invitations/${bPending.id}/revoke`);
  console.log('revoke', revoke.status, JSON.stringify(revoke.json));
  await run('accept-revoked', 'qa-p1-member@example.com', found.token, '409');

  // Concurrent acceptance on a fresh invitation (workspace B, viewer).
  const cInvite = await api(owner, 'POST', `/api/workspaces/${fixture.workspaceB.id}/invitations`, {
    email: 'qa-p1-viewer@example.com',
    role: 'VIEWER',
  });
  console.log('C invite', cInvite.status, JSON.stringify(cInvite.json));
  const cFound = (await inviteTokens()).get(cInvite.json.id);
  const viewer = load('qa-p1-viewer@example.com');
  viewer.base = base;
  const [r1, r2] = await Promise.all([
    api(viewer, 'POST', '/api/workspaces/invitations/accept', { token: cFound.token }),
    api(viewer, 'POST', '/api/workspaces/invitations/accept', { token: cFound.token }),
  ]);
  console.log('concurrent', r1.status, JSON.stringify(r1.json), '|', r2.status, JSON.stringify(r2.json));

  // Membership verification
  const members = await api(owner, 'GET', `/api/workspaces/${fixture.workspaceA.id}/members`);
  console.log('members', members.status, JSON.stringify(members.json));

  fs.writeFileSync(path.join(__dirname, 'invite-results.json'), JSON.stringify({ results, bInvite: bPending, revoke: revoke.json, concurrent: [r1, r2].map((r) => ({ status: r.status, body: r.json })), members: members.json }, null, 2));
})().catch((e) => { console.error(e); process.exit(1); });
