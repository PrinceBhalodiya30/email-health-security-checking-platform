// Section 4 live audit: workspaces, roles, invitations, isolation.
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
const roles = {
  owner: load('qa-p1-owner@example.com'),
  admin: load('qa-p1-admin@example.com'),
  member: load('qa-p1-member@example.com'),
  viewer: load('qa-p1-viewer@example.com'),
  outsider: load('qa-p1-outsider@example.com'),
};
for (const s of Object.values(roles)) s.base = BASE;

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixture.json'), 'utf8'));
const A = fixture.workspaceA.id;
const B = fixture.workspaceB.id;

const out = {};
const record = (name, r, extra = {}) => {
  out[name] = { status: r.status, body: r.json ?? r.text?.slice(0, 300), ...extra };
  console.log(name, r.status, JSON.stringify(r.json ?? r.text).slice(0, 220));
  return r;
};

async function inviteTokens() {
  const redis = new Redis({ host: '127.0.0.1', port: 6379 });
  const keys = (await redis.keys('bull:notifications:workspace-invite-*')).filter(
    (k) => !k.includes(':lock') && !k.includes(':repeat'),
  );
  const map = new Map();
  for (const key of keys) {
    if ((await redis.type(key)) !== 'hash') continue;
    const data = await redis.hgetall(key);
    if (!data.data) continue;
    const payload = JSON.parse(data.data);
    map.set(payload.invitationId, new URL(payload.inviteUrl).searchParams.get('token'));
  }
  await redis.quit();
  return map;
}

(async () => {
  // Read access per role
  for (const [role, session] of Object.entries(roles)) {
    record(`ws-${role}-get-A`, await api(session, 'GET', `/api/workspaces/${A}`));
    record(`ws-${role}-members-A`, await api(session, 'GET', `/api/workspaces/${A}/members`));
    record(`ws-${role}-invitations-A`, await api(session, 'GET', `/api/workspaces/${A}/invitations`));
    record(`ws-${role}-overview-A`, await api(session, 'GET', `/api/workspaces/${A}/overview`));
  }

  // Mutations per role (non-destructive)
  for (const [role, session] of Object.entries(roles)) {
    if (role === 'outsider') continue;
    record(`rename-A-${role}`, await api(session, 'PATCH', `/api/workspaces/${A}`, { name: 'QA Client A' }));
    record(
      `invite-A-${role}`,
      await api(session, 'POST', `/api/workspaces/${A}/invitations`, {
        email: `qa-invite-${role}@example.com`,
        role: 'VIEWER',
      }),
    );
    record(`delete-A-${role}`, await api(session, 'DELETE', `/api/workspaces/${A}`));
  }

  // Owner-only workspace create (all users can create own)
  const temp = await api(roles.owner, 'POST', '/api/workspaces', { name: 'QA Temp Delete' });
  record('temp-create', temp);
  if (temp.status === 201) {
    record('temp-delete-admin', await api(roles.admin, 'DELETE', `/api/workspaces/${temp.json.id}`));
    record('temp-delete-owner', await api(roles.owner, 'DELETE', `/api/workspaces/${temp.json.id}`));
    record('temp-get-after-delete', await api(roles.owner, 'GET', `/api/workspaces/${temp.json.id}`));
    record('temp-activate-after-delete', await api(roles.owner, 'POST', `/api/workspaces/${temp.json.id}/activate`));
  }

  // Role escalation matrix
  const ownerId = roles.owner.userId;
  const adminId = roles.admin.userId;
  const memberId = roles.member.userId;
  const viewerId = roles.viewer.userId;
  record('admin-demote-owner', await api(roles.admin, 'PATCH', `/api/workspaces/${A}/members/${ownerId}`, { role: 'MEMBER' }));
  record('admin-promote-self', await api(roles.admin, 'PATCH', `/api/workspaces/${A}/members/${adminId}`, { role: 'OWNER' }));
  record('admin-promote-member-admin', await api(roles.admin, 'PATCH', `/api/workspaces/${A}/members/${memberId}`, { role: 'ADMIN' }));
  record('admin-demote-member', await api(roles.admin, 'PATCH', `/api/workspaces/${A}/members/${memberId}`, { role: 'MEMBER' }));
  record('owner-promote-member-admin', await api(roles.owner, 'PATCH', `/api/workspaces/${A}/members/${memberId}`, { role: 'ADMIN' }));
  record('owner-demote-member-back', await api(roles.owner, 'PATCH', `/api/workspaces/${A}/members/${memberId}`, { role: 'MEMBER' }));
  record('owner-demote-self', await api(roles.owner, 'PATCH', `/api/workspaces/${A}/members/${ownerId}`, { role: 'MEMBER' }));
  record('member-change-own-role', await api(roles.member, 'PATCH', `/api/workspaces/${A}/members/${memberId}`, { role: 'OWNER' }));
  record('viewer-change-own-role', await api(roles.viewer, 'PATCH', `/api/workspaces/${A}/members/${viewerId}`, { role: 'ADMIN' }));

  // Domain create per role in A, then cleanup
  const createdDomains = [];
  for (const [role, session] of Object.entries(roles)) {
    if (role === 'outsider') continue;
    const name = `qa-role-${role}-${Date.now()}.example.com`;
    const r = await api(session, 'POST', '/api/domains', { name });
    record(`domain-create-${role}`, r);
    if (r.status === 201) {
      createdDomains.push({ role, id: r.json.id });
      // cross-workspace access from outsider must be 404
      record(`domain-get-${role}-by-outsider`, await api(roles.outsider, 'GET', `/api/domains/${r.json.id}`));
    }
  }
  for (const d of createdDomains) {
    record(`domain-delete-${d.role}`, await api(roles.owner, 'DELETE', `/api/domains/${d.id}`));
  }

  // Workspace B isolation
  record('outsider-get-B', await api(roles.outsider, 'GET', `/api/workspaces/${B}`));
  record('outsider-members-B', await api(roles.outsider, 'GET', `/api/workspaces/${B}/members`));
  record('outsider-overview-B', await api(roles.outsider, 'GET', `/api/workspaces/${B}/overview`));
  record('outsider-invite-B', await api(roles.outsider, 'POST', `/api/workspaces/${B}/invitations`, { email: 'qa-x@example.com', role: 'VIEWER' }));
  record('outsider-activate-B', await api(roles.outsider, 'POST', `/api/workspaces/${B}/activate`));
  record('outsider-rename-B', await api(roles.outsider, 'PATCH', `/api/workspaces/${B}`, { name: 'Hijacked' }));
  record('outsider-delete-B', await api(roles.outsider, 'DELETE', `/api/workspaces/${B}`));

  // Viewer cannot read domains of B (not member)
  record('viewer-members-B', await api(roles.viewer, 'GET', `/api/workspaces/${B}/members`));

  // Invitation replay (accepted token)
  const tokens = await inviteTokens();
  const acceptedInvite = fixture.invites['qa-p1-admin@example.com'].id;
  if (tokens.get(acceptedInvite)) {
    record(
      'replay-accepted-invite',
      await api(roles.admin, 'POST', '/api/workspaces/invitations/accept', {
        token: tokens.get(acceptedInvite),
      }),
    );
  }

  // Preview invitation (public)
  const previewToken = tokens.get(acceptedInvite);
  if (previewToken) {
    const r = await fetch(`${BASE}/api/workspaces/invitations/preview?token=${previewToken}`);
    out['preview-accepted-invite'] = { status: r.status, body: await r.json().catch(() => null) };
    console.log('preview-accepted-invite', r.status, JSON.stringify(out['preview-accepted-invite'].body));
    const bad = await fetch(`${BASE}/api/workspaces/invitations/preview?token=deadbeef`);
    out['preview-invalid-token'] = { status: bad.status, body: await bad.json().catch(() => null) };
    console.log('preview-invalid-token', bad.status);
  }

  // Expired invitation: create, fetch token, expire via SQL is done outside; here create and save.
  const expired = await api(roles.owner, 'POST', `/api/workspaces/${A}/invitations`, {
    email: 'qa-p1-outsider@example.com',
    role: 'VIEWER',
  });
  record('expire-invite-create', expired);
  const t2 = await inviteTokens();
  out.expiredInvite = {
    id: expired.json?.id,
    token: t2.get(expired.json?.id),
  };

  // Remove member at the end (tests ADMIN remove capability)
  record('admin-remove-member', await api(roles.admin, 'DELETE', `/api/workspaces/${A}/members/${memberId}`));
  record('admin-self-remove', await api(roles.admin, 'DELETE', `/api/workspaces/${A}/members/${adminId}`));
  record('admin-remove-owner', await api(roles.admin, 'DELETE', `/api/workspaces/${A}/members/${ownerId}`));

  // Restore active workspace for owner (A) and re-add member membership via new invitation later if needed
  fs.writeFileSync(path.join(__dirname, 's4-roles.json'), JSON.stringify(out, null, 2));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
