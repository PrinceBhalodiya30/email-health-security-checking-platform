// Live API checks against API on :3100 (Redis DB 7, local SMTP sink). Uses real auth cookies.
const fs = require('node:fs');
const path = require('node:path');
const { login, api, sleep } = require('./lib');
const BASE = 'http://127.0.0.1:3100';
const stamp = Date.now();
const out = (k, v) => console.log(k.padEnd(44), typeof v === 'string' ? v : JSON.stringify(v));

function inviteTokenFor(email, after) {
  const dir = path.join(__dirname, 'mail');
  const files = fs.readdirSync(dir).map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs })).filter((f) => f.t >= after).sort((a, b) => b.t - a.t);
  for (const f of files) {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, f.n), 'utf8')).raw || '';
    const dec = raw.replace(/=\r\n/g, '').replace(/=3D/g, '=');
    if (dec.includes(email) && /token=/.test(dec)) return dec.match(/token=([A-Za-z0-9_-]+)/)[1];
  }
  return null;
}

(async () => {
  const owner = await login(`qa-final-owner-${stamp}@example.com`, BASE);
  const invitee = await login(`qa-final-invitee-${stamp}@example.com`, BASE);

  // ---- 4.3 invitation concurrency & privilege ----
  const ws = await api(owner, 'POST', '/api/workspaces', { name: `QA Final ${stamp}` });
  out('workspace create', ws.status);
  const wsId = ws.json.id || ws.json.workspaceId;
  const t0 = Date.now() - 500;
  const inv = await api(owner, 'POST', `/api/workspaces/${wsId}/invitations`, { email: invitee.email, role: 'VIEWER' });
  out('invite create (VIEWER)', inv.status);
  const dup = await api(owner, 'POST', `/api/workspaces/${wsId}/invitations`, { email: invitee.email, role: 'VIEWER' });
  out('duplicate invite handling', dup.status + ' ' + (dup.json && (dup.json.message || dup.json.status)));
  const ownerRoleInvite = await api(owner, 'POST', `/api/workspaces/${wsId}/invitations`, { email: `qa-x-${stamp}@example.com`, role: 'OWNER' });
  out('invite with role OWNER rejected?', ownerRoleInvite.status);
  let token = null;
  for (let i = 0; i < 20 && !token; i++) { await sleep(500); token = inviteTokenFor(invitee.email, t0); }
  out('invitation email captured in sink', !!token);
  const [a, b] = await Promise.all([
    api(invitee, 'POST', '/api/workspaces/invitations/accept', { token }),
    api(invitee, 'POST', '/api/workspaces/invitations/accept', { token }),
  ]);
  out('concurrent accept #1', `${a.status} ${JSON.stringify(a.json)}`);
  out('concurrent accept #2', `${b.status} ${JSON.stringify(b.json)}`);
  const c = await api(invitee, 'POST', '/api/workspaces/invitations/accept', { token });
  out('sequential reuse', `${c.status} ${JSON.stringify(c.json)}`);
  const members = await api(owner, 'GET', `/api/workspaces/${wsId}/members`);
  out('membership rows for invitee', JSON.stringify((members.json.items || members.json || []).filter((m) => (m.email || '').includes('invitee')).map((m) => m.role)));
  const v = await api(invitee, 'POST', '/api/domains', { domain: `qa-viewer-${stamp}.example.com` });
  out('VIEWER create domain (backend)', v.status);
  // outsider token (different user) cannot accept
  const intruder = await login(`qa-final-intruder-${stamp}@example.com`, BASE);
  const inv2 = await api(owner, 'POST', `/api/workspaces/${wsId}/invitations`, { email: `qa-final-other-${stamp}@example.com`, role: 'ADMIN' });
  const t2 = inviteTokenFor(`qa-final-other-${stamp}@example.com`, t0);
  if (t2) out('wrong-email accept', (await api(intruder, 'POST', '/api/workspaces/invitations/accept', { token: t2 })).status);

  // ---- 2.1 domain limit 25/26 (fresh personal workspace) ----
  const lim = await login(`qa-final-limit-${stamp}@example.com`, BASE);
  const created = [];
  let status26 = null;
  for (let i = 1; i <= 26; i++) {
    const r = await api(lim, 'POST', '/api/domains', { domain: `qa-limit-${i}-${stamp}.example.com` });
    if (i <= 25) { if (r.status === 201) created.push(r.json.id); else out(`domain ${i}`, `${r.status} ${r.text.slice(0, 120)}`); }
    else status26 = `${r.status} ${r.text.slice(0, 160)}`;
  }
  out('25 domains created', created.length);
  out('26th domain', status26);
  const list = await api(lim, 'GET', '/api/domains?limit=100');
  out('list total', list.json.total);
  const dash = await api(lim, 'GET', '/api/domains/summary');
  out('dashboard summary', dash.status + ' ' + JSON.stringify(dash.json).slice(0, 300));
  const other = await api(owner, 'GET', '/api/domains?limit=100');
  out('other user sees limit-user domains?', (other.json.items || []).some((d) => d.name.includes('qa-limit')));
  for (const id of created) await api(lim, 'DELETE', `/api/domains/${id}`);
})().catch((e) => { console.error(e); process.exit(1); });
