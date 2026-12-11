// Section 4 v2: roles, isolation, invitations against clean fixture2.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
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
const roles = {
  owner: load('qa-p1-owner@example.com'),
  admin: load('qa-p1-admin@example.com'),
  member: load('qa-p1-member@example.com'),
  viewer: load('qa-p1-viewer@example.com'),
  outsider: load('qa-p1-outsider@example.com'),
};
for (const s of Object.values(roles)) s.base = BASE;

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixture2.json'), 'utf8'));
const C = fixture.workspaceC.id;
const D = fixture.workspaceD.id;
const out = {};

const record = (name, r) => {
  out[name] = { status: r.status, body: r.json ?? r.text?.slice(0, 400) };
  console.log(name, r.status, JSON.stringify(r.json ?? r.text).slice(0, 200));
  return r;
};

async function inviteToken(invitationId) {
  const redis = new Redis({ host: '127.0.0.1', port: 6379 });
  const key = `bull:notifications:workspace-invite-${invitationId}`;
  let token = null;
  if ((await redis.type(key)) === 'hash') {
    const data = await redis.hgetall(key);
    if (data.data) token = new URL(JSON.parse(data.data).inviteUrl).searchParams.get('token');
  }
  await redis.quit();
  return token;
}

function sql(query) {
  const envFile = fs.readFileSync(path.join(__dirname, '..', 'backend', '.env'), 'utf8');
  const line = envFile.split(/\r?\n/).find((l) => l.startsWith('DATABASE_URL='));
  const raw = line.slice('DATABASE_URL='.length).replace(/^"|"$/g, '');
  const u = new URL(raw);
  const psql = 'C:\\Program Files\\PostgreSQL\\18\\bin\\psql.exe';
  return execFileSync(
    psql,
    ['-h', u.hostname, '-p', u.port, '-U', decodeURIComponent(u.username), '-d', u.pathname.slice(1), '-t', '-A', '-c', query],
    { env: { ...process.env, PGPASSWORD: decodeURIComponent(u.password) }, encoding: 'utf8' },
  ).trim();
}

(async () => {
  // Read access per role
  for (const [role, session] of Object.entries(roles)) {
    record(`get-C-${role}`, await api(session, 'GET', `/api/workspaces/${C}`));
    record(`members-C-${role}`, await api(session, 'GET', `/api/workspaces/${C}/members`));
    record(`invitations-C-${role}`, await api(session, 'GET', `/api/workspaces/${C}/invitations`));
    record(`overview-C-${role}`, await api(session, 'GET', `/api/workspaces/${C}/overview`));
  }

  // Rename: OWNER only
  for (const role of ['owner', 'admin', 'member', 'viewer']) {
    record(`rename-C-${role}`, await api(roles[role], 'PATCH', `/api/workspaces/${C}`, { name: 'QA Role Workspace C' }));
  }

  // Invitations: OWNER/ADMIN only; ADMIN cannot invite ADMIN
  for (const role of ['owner', 'admin', 'member', 'viewer']) {
    record(
      `invite-C-${role}`,
      await api(roles[role], 'POST', `/api/workspaces/${C}/invitations`, {
        email: `qa-role-invite-${role}-${Date.now()}@example.com`,
        role: 'VIEWER',
      }),
    );
  }
  record(
    'admin-invite-admin',
    await api(roles.admin, 'POST', `/api/workspaces/${C}/invitations`, {
      email: `qa-role-admin-admin-${Date.now()}@example.com`,
      role: 'ADMIN',
    }),
  );

  // Delete: OWNER only (do not delete C)
  for (const role of ['admin', 'member', 'viewer']) {
    record(`delete-C-${role}`, await api(roles[role], 'DELETE', `/api/workspaces/${C}`));
  }

  // Role escalation matrix
  const ownerId = roles.owner.userId;
  const adminId = roles.admin.userId;
  const memberId = roles.member.userId;
  const viewerId = roles.viewer.userId;
  record('admin-demote-owner', await api(roles.admin, 'PATCH', `/api/workspaces/${C}/members/${ownerId}`, { role: 'MEMBER' }));
  record('admin-promote-self', await api(roles.admin, 'PATCH', `/api/workspaces/${C}/members/${adminId}`, { role: 'OWNER' }));
  record('admin-promote-member-admin', await api(roles.admin, 'PATCH', `/api/workspaces/${C}/members/${memberId}`, { role: 'ADMIN' }));
  record('admin-demote-member', await api(roles.admin, 'PATCH', `/api/workspaces/${C}/members/${memberId}`, { role: 'MEMBER' }));
  record('owner-promote-member-admin', await api(roles.owner, 'PATCH', `/api/workspaces/${C}/members/${memberId}`, { role: 'ADMIN' }));
  record('owner-demote-member-back', await api(roles.owner, 'PATCH', `/api/workspaces/${C}/members/${memberId}`, { role: 'MEMBER' }));
  record('owner-demote-self', await api(roles.owner, 'PATCH', `/api/workspaces/${C}/members/${ownerId}`, { role: 'MEMBER' }));
  record('member-change-own-role', await api(roles.member, 'PATCH', `/api/workspaces/${C}/members/${memberId}`, { role: 'OWNER' }));
  record('viewer-change-own-role', await api(roles.viewer, 'PATCH', `/api/workspaces/${C}/members/${viewerId}`, { role: 'ADMIN' }));
  record('admin-remove-owner', await api(roles.admin, 'DELETE', `/api/workspaces/${C}/members/${ownerId}`));
  record('admin-self-remove', await api(roles.admin, 'DELETE', `/api/workspaces/${C}/members/${adminId}`));

  // Domain create per role
  const created = [];
  for (const role of ['owner', 'admin', 'member', 'viewer']) {
    const domain = `qa-role-${role}-${Date.now()}.example.com`;
    const r = await api(roles[role], 'POST', '/api/domains', { domain });
    record(`domain-create-${role}`, r);
    if (r.status === 201) {
      created.push({ role, id: r.json.id, domain });
      record(`domain-get-${role}-by-outsider`, await api(roles.outsider, 'GET', `/api/domains/${r.json.id}`));
    }
  }
  // Member cannot delete owner's domain; admin can delete member's domain; owner cleans up.
  const ownerDomain = created.find((d) => d.role === 'owner');
  const memberDomain = created.find((d) => d.role === 'member');
  if (memberDomain) {
    record('member-delete-own-domain', await api(roles.member, 'DELETE', `/api/domains/${memberDomain.id}`));
  }
  if (ownerDomain) {
    record('member-delete-owner-domain', await api(roles.member, 'DELETE', `/api/domains/${ownerDomain.id}`));
    record('viewer-delete-owner-domain', await api(roles.viewer, 'DELETE', `/api/domains/${ownerDomain.id}`));
    record('admin-delete-owner-domain', await api(roles.admin, 'DELETE', `/api/domains/${ownerDomain.id}`));
    record('owner-delete-owner-domain', await api(roles.owner, 'DELETE', `/api/domains/${ownerDomain.id}`));
  }

  // Workspace activation and scoping
  record('owner-activate-D', await api(roles.owner, 'POST', `/api/workspaces/${D}/activate`));
  record('owner-domains-after-activate-D', await api(roles.owner, 'GET', '/api/domains'));
  record('owner-activate-C', await api(roles.owner, 'POST', `/api/workspaces/${C}/activate`));
  record('owner-domains-after-activate-C', await api(roles.owner, 'GET', '/api/domains'));

  // Outsider isolation on C and D
  for (const [label, id] of [['C', C], ['D', D]]) {
    record(`outsider-get-${label}`, await api(roles.outsider, 'GET', `/api/workspaces/${id}`));
    record(`outsider-members-${label}`, await api(roles.outsider, 'GET', `/api/workspaces/${id}/members`));
    record(`outsider-invite-${label}`, await api(roles.outsider, 'POST', `/api/workspaces/${id}/invitations`, { email: 'qa-x@example.com', role: 'VIEWER' }));
    record(`outsider-activate-${label}`, await api(roles.outsider, 'POST', `/api/workspaces/${id}/activate`));
  }

  // Replay accepted invitation
  const adminInviteToken = await inviteToken(fixture.invites['qa-p1-admin@example.com'].id);
  if (adminInviteToken) {
    record('replay-accepted-invite', await api(roles.admin, 'POST', '/api/workspaces/invitations/accept', { token: adminInviteToken }));
    const p = await fetch(`${BASE}/api/workspaces/invitations/preview?token=${adminInviteToken}`);
    out['preview-accepted'] = { status: p.status, body: await p.json().catch(() => null) };
    console.log('preview-accepted', p.status, JSON.stringify(out['preview-accepted'].body));
  }

  // Expired invitation
  const exp = await api(roles.owner, 'POST', `/api/workspaces/${C}/invitations`, {
    email: 'qa-p1-outsider@example.com',
    role: 'VIEWER',
  });
  record('expire-create', exp);
  const expToken = await inviteToken(exp.json.id);
  out.expireToken = expToken;
  sql(`update workspace_invitations set expires_at = now() - interval '1 day' where id = '${exp.json.id}';`);
  if (expToken) {
    const p = await fetch(`${BASE}/api/workspaces/invitations/preview?token=${expToken}`);
    out['preview-expired'] = { status: p.status, body: await p.json().catch(() => null) };
    console.log('preview-expired', p.status, JSON.stringify(out['preview-expired'].body));
    record('accept-expired', await api(roles.outsider, 'POST', '/api/workspaces/invitations/accept', { token: expToken }));
    out.expiredStatus = sql(`select status from workspace_invitations where id = '${exp.json.id}';`);
    console.log('expiredStatus', out.expiredStatus);
  }

  // Admin removes viewer (allowed), then viewer loses access
  record('admin-remove-viewer', await api(roles.admin, 'DELETE', `/api/workspaces/${C}/members/${viewerId}`));
  record('viewer-get-C-after-removal', await api(roles.viewer, 'GET', `/api/workspaces/${C}`));
  record('viewer-domains-after-removal', await api(roles.viewer, 'GET', '/api/domains'));

  // Verify token hash is not raw token in DB (for a pending invite)
  const pending = await api(roles.owner, 'POST', `/api/workspaces/${C}/invitations`, {
    email: 'qa-p1-outsider@example.com',
    role: 'MEMBER',
  });
  const pendingToken = await inviteToken(pending.json.id);
  if (pendingToken) {
    out.tokenHashRow = sql(
      `select token_hash = '${pendingToken}' as raw_match, length(token_hash) as hash_len, status from workspace_invitations where id = '${pending.json.id}';`,
    );
    console.log('tokenHashRow', out.tokenHashRow);
  }

  fs.writeFileSync(path.join(__dirname, 's4-roles-v2.json'), JSON.stringify(out, null, 2));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
