#!/usr/bin/env node
/**
 * Live Cloudflare verification for feature 4.12. OPT-IN and SAFE BY DEFAULT.
 *
 * It exercises the real production code (the compiled Cloudflare client, the
 * SPF planner and the post-apply verifier) against a Cloudflare zone YOU own
 * and have authorised for testing. It never touches the zone apex: every
 * record lives under a throwaway name `_dp-live-<random>.<zone>`, and its own
 * records are deleted at the end (the application itself never deletes).
 *
 *   npm run build
 *   CF_TEST_TOKEN=...  CF_TEST_ZONE=example.com  CF_LIVE_CONFIRM=yes \
 *     node scripts/cloudflare-live-verify.js
 *
 * The token is read from the environment only and is never printed.
 */
const { randomBytes } = require('node:crypto');
const path = require('node:path');

const token = process.env.CF_TEST_TOKEN;
const zoneName = (process.env.CF_TEST_ZONE || '').toLowerCase();
const base = process.env.CLOUDFLARE_API_BASE || 'https://api.cloudflare.com/client/v4';

if (process.env.CF_LIVE_CONFIRM !== 'yes' || !token || !zoneName) {
  console.error(
    'Refusing to run. Set CF_TEST_TOKEN, CF_TEST_ZONE and CF_LIVE_CONFIRM=yes (an authorised TEST zone only).',
  );
  process.exit(2);
}

const dist = path.join(__dirname, '..', 'dist', 'modules', 'cloudflare');
const { FetchCloudflareApi } = require(path.join(dist, 'infrastructure', 'cloudflare-api.js'));
const logic = require(path.join(dist, 'application', 'cloudflare-fix.logic.js'));

const api = new FetchCloudflareApi(base);
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` - ${detail}` : ''}`);
};

async function rawDelete(zoneId, recordId) {
  const res = await fetch(`${base}/zones/${zoneId}/dns_records/${recordId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  });
  return res.ok;
}

(async () => {
  const created = [];
  let zone;
  try {
    check('token is active', await api.verifyToken(token));
    const zones = await api.listZones(token);
    check('zones are listed', zones.length > 0, `${zones.length} accessible`);
    zone = zones.find((z) => z.name === zoneName);
    check('test zone is accessible with this token', Boolean(zone));
    if (!zone) return;
    const detail = await api.getZone(token, zone.id);
    check('zone is active', detail && (!detail.status || detail.status === 'active'), detail && detail.status);
    const edit = await api.probeDnsEdit(token, zone.id);
    check(
      'edit-permission probe is conclusive and positive',
      edit === true,
      edit === null ? 'inconclusive (null): the app will treat edit as unknown' : String(edit),
    );

    const name = `_dp-live-${randomBytes(4).toString('hex')}.${zoneName}`;
    // 1. a "customer" SPF record plus an unrelated neighbour at the same name
    const spf = await api.createRecord(token, zone.id, { type: 'TXT', name, content: 'v=spf1 include:mailgun.org -all' });
    const neighbour = await api.createRecord(token, zone.id, { type: 'TXT', name, content: 'google-site-verification=dp-live-test' });
    created.push(spf.id, neighbour.id);
    check('sentinel records created', Boolean(spf.id && neighbour.id));

    const snapshot = async () =>
      (await api.listRecords(token, zone.id, 'TXT', name)).filter((r) => r.name === name);
    const before = await snapshot();
    check('both records are readable', before.length === 2);

    // 2. plan with the production planner: must update SPF IN PLACE
    const plan = logic.planSpfInclude(name, before, '_spf.google.com');
    const change = plan.changes[0];
    check('planner updates the existing SPF record in place', change && change.op === 'update' && change.recordId === spf.id);
    check(
      'planner keeps existing terms and inserts the include before -all',
      change && change.after === 'v=spf1 include:mailgun.org include:_spf.google.com -all',
    );

    // 3. apply with the production client (PATCH content only)
    await api.updateRecordContent(token, zone.id, change.recordId, change.after);

    // 4. re-read and verify with the production verifier
    const after = await snapshot();
    const v = logic.verifyApplied(plan.changes, before, after);
    check('verifier confirms the new SPF value', v.verified, v.problems.join('; '));
    check('unrelated TXT record is unchanged', v.unrelatedUnchanged);
    check('SPF record id is preserved', after.some((r) => r.id === spf.id));
    check('exactly one SPF record exists', after.filter((r) => /^v=spf1/i.test(r.content.replace(/^"|"$/g, ''))).length === 1);

    // 5. a second identical plan is a no-op (idempotent)
    const again = logic.planSpfInclude(name, after, '_spf.google.com');
    check('re-planning is a no-op (idempotent)', again.changes[0] && again.changes[0].op === 'noop');

    // 6. duplicate SPF must be refused by the planner
    const dup = await api.createRecord(token, zone.id, { type: 'TXT', name, content: 'v=spf1 include:sendgrid.net ~all' });
    created.push(dup.id);
    const dupPlan = logic.planSpfInclude(name, await snapshot(), '_spf.google.com');
    check('duplicate SPF records are refused, not guessed at', Boolean(dupPlan.blocked));
  } catch (e) {
    check('no unexpected error', false, `${e.name}: ${e.message}`);
  } finally {
    if (zone) {
      for (const id of created) {
        if (id) check(`cleanup: deleted sentinel ${id.slice(0, 6)}…`, await rawDelete(zone.id, id).catch(() => false));
      }
    }
    const failed = results.filter((r) => !r.ok).length;
    console.log(`\n${results.length - failed}/${results.length} checks passed.`);
    process.exit(failed ? 1 : 0);
  }
})();
