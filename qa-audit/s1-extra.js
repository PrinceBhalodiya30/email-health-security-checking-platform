// Section 1 live extra: claim, recheck, custom DKIM selector, fix plan.
const fs = require('node:fs');
const path = require('node:path');
const { api } = require('./lib');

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
  const owner = load('qa-p1-owner@example.com');
  const outsider = load('qa-p1-outsider@example.com');
  owner.base = 'http://127.0.0.1:3000';
  outsider.base = 'http://127.0.0.1:3000';

  const claim = {};
  for (const domain of ['neverssl.com', 'iana.org', 'github.com']) {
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
    ['github.com', 'DMARC'],
  ]) {
    const r = await api(owner, 'POST', `/api/scans/${scanId(domain)}/recheck-check`, { checkType });
    rechecks.push({ domain, checkType, status: r.status, body: r.json });
    console.log('recheck', domain, checkType, r.status, JSON.stringify(r.json));
  }
  out.rechecks = rechecks;

  // custom DKIM selector
  const dkim = [];
  for (const [domain, selector, label] of [
    ['github.com', 's1', 'valid-selector'],
    ['github.com', 'google', 'not-found-selector'],
    ['github.com', 'INVALID SELECTOR!', 'invalid-input'],
    ['github.com', '', 'empty'],
  ]) {
    const r = await api(owner, 'POST', `/api/scans/${scanId(domain)}/dkim-selector`, { selector });
    dkim.push({ label, selector, status: r.status, body: r.json, text: r.text.slice(0, 500) });
    console.log('dkim', label, r.status, JSON.stringify(r.json || r.text).slice(0, 400));
  }
  out.dkim = dkim;

  // fix plans
  const fix = {};
  for (const domain of ['neverssl.com', 'iana.org']) {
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

  fs.writeFileSync(path.join(__dirname, 's1-extra.json'), JSON.stringify(out, null, 2));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
