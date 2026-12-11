// Section 1 live extra: claim, recheck, custom DKIM selector, fix plan.
const fs = require('node:fs');
const path = require('node:path');
const { api, login } = require('./lib');

const load = (email) =>
  JSON.parse(
    fs.readFileSync(
      path.join(__dirname, 'sessions', `${email.replace(/[^a-z0-9.@]/gi, '_')}.json`),
      'utf8',
    ),
  );

const out = {};

(async () => {
  const scans = JSON.parse(fs.readFileSync(path.join(__dirname, 'public-scans.json'), 'utf8'));
  const owner = await login(`qa-s1-owner-${Date.now()}@example.com`, 'http://127.0.0.1:3100');
  const outsider = await login(`qa-s1-out-${Date.now()}@example.com`, 'http://127.0.0.1:3100');

  const claim = {};
  for (const domain of ['neverssl.com', 'progressiveparts.com']) {
    const s = scans[domain];
    const r = await api(owner, 'POST', `/api/scans/${s.scanId}/claim`, {
      capabilityToken: s.accessToken,
    });
    claim[domain] = { status: r.status, body: r.json };
    console.log('claim', domain, r.status, JSON.stringify(r.json).slice(0, 300));
  }
  out.claim = claim;

  const scanId = (d) => claim[d].body.scanId || scans[d].scanId;

  // recheck: DMARC on neverssl (expected NOT_YET), SPF on neverssl (expected FIXED? SPF is FAIL),
  // and SPF on google (PASS -> FIXED).
  const rechecks = [];
  for (const [domain, checkType] of [
    ['neverssl.com', 'DMARC'],
    ['neverssl.com', 'SPF'],
    ['progressiveparts.com', 'DMARC'],
  ]) {
    const r = await api(owner, 'POST', `/api/scans/${scanId(domain)}/recheck-check`, { checkType });
    rechecks.push({ domain, checkType, status: r.status, body: r.json });
    console.log('recheck', domain, checkType, r.status, JSON.stringify(r.json));
  }
  out.rechecks = rechecks;

  // custom DKIM selector
  const dkim = [];
  for (const [domain, selector, label] of [
    ['progressiveparts.com', 's1', 'valid-selector'],
    ['progressiveparts.com', 'google', 'not-found-selector'],
    ['progressiveparts.com', 'INVALID SELECTOR!', 'invalid-input'],
    ['progressiveparts.com', '', 'empty'],
  ]) {
    const r = await api(owner, 'POST', `/api/scans/${scanId(domain)}/dkim-selector`, { selector });
    dkim.push({ label, selector, status: r.status, body: r.json, text: r.text.slice(0, 500) });
    console.log('dkim', label, r.status, JSON.stringify(r.json || r.text).slice(0, 400));
  }
  out.dkim = dkim;

  // fix plans
  const fix = {};
  for (const domain of ['neverssl.com', 'progressiveparts.com']) {
    const create = await api(owner, 'POST', `/api/fix-plans/from-scan/${scanId(domain)}`);
    console.log('fix create', domain, create.status, JSON.stringify(create.json).slice(0, 200));
    const get = await api(owner, 'GET', `/api/fix-plans/by-scan/${scanId(domain)}`);
    fix[domain] = { create: { status: create.status, body: create.json }, get: { status: get.status, body: get.json } };
    if (get.status === 200) {
      const steps = (get.json.steps || get.json.plan?.steps || []).map((s) => ({
        checkType: s.checkType,
        recordType: s.recordType,
        host: s.host,
        currentValue: s.currentValue,
        recommendedValue: s.recommendedValue,
        copyValue: s.copyValue,
        recordText: s.recordText,
        ttl: s.ttl,
      }));
      console.log('fix steps', domain, JSON.stringify(steps));
    }
  }
  out.fix = fix;

  // isolation: outsider cannot read owner's claimed scan/fix plan
  const iso = {};
  const ownScan = scanId('neverssl.com');
  iso.report = await api(outsider, 'GET', `/api/scans/${ownScan}/report`);
  iso.fixPlan = await api(outsider, 'GET', `/api/fix-plans/by-scan/${ownScan}`);
  iso.recheck = await api(outsider, 'POST', `/api/scans/${ownScan}/recheck-check`, { checkType: 'SPF' });
  console.log('isolation', iso.report.status, iso.fixPlan.status, iso.recheck.status);
  out.isolation = {
    report: { status: iso.report.status, body: iso.report.json },
    fixPlan: { status: iso.fixPlan.status, body: iso.fixPlan.json },
    recheck: { status: iso.recheck.status, body: iso.recheck.json },
  };

  fs.writeFileSync(path.join(__dirname, 's1-final.json'), JSON.stringify(out, null, 2));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
