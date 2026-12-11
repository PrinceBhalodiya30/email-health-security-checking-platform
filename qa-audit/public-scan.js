// Section 1 public scan live audit. Read-only against app; creates scans via public API.
const BASE = 'http://127.0.0.1:3100';

async function req(method, p, body, headers = {}) {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      'user-agent': 'qa-audit',
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function poll(scanId, token) {
  for (let i = 0; i < 120; i += 1) {
    const s = await req('GET', `/api/public/scans/${scanId}`, undefined, {
      'x-scan-token': token,
    });
    if (s.status !== 200) return { error: s };
    if (!['QUEUED', 'RUNNING'].includes(s.json.status)) return s.json;
    await sleep(2000);
  }
  return { error: { status: 0, text: 'timeout' } };
}

(async () => {
  const targets = process.argv.slice(2);
  const domains = targets.length
    ? targets
    : ['google.com', 'github.com', 'iana.org', 'neverssl.com'];
  const created = {};
  for (const domain of domains) {
    const r = await req('POST', '/api/public/scans', { domain });
    console.log(
      `create ${domain} -> ${r.status} ${JSON.stringify(r.json).slice(0, 300)}`,
    );
    if (r.status === 202) created[domain] = r.json;
  }

  for (const [domain, c] of Object.entries(created)) {
    const final = await poll(c.scanId, c.accessToken);
    if (final.error) {
      console.log(`poll ${domain} FAILED`, final.error.status, final.error.text);
      continue;
    }
    console.log(
      `status ${domain} -> ${final.status} progress=${final.progress ?? ''}`,
    );
    // wrong token
    const bad = await req('GET', `/api/public/scans/${c.scanId}/report`, undefined, {
      'x-scan-token': 'wrong-token',
    });
    const noToken = await req('GET', `/api/public/scans/${c.scanId}/report`);
    const report = await req(
      'GET',
      `/api/public/scans/${c.scanId}/report`,
      undefined,
      { 'x-scan-token': c.accessToken },
    );
    console.log(
      `report ${domain} -> ${report.status}; wrongToken=${bad.status}; noToken=${noToken.status}`,
    );
    if (report.status === 200) {
      const j = report.json;
      const checks = (j.checks || []).map((ch) => ({
        type: ch.checkType,
        status: ch.status,
        score: ch.score,
        max: ch.maxScore,
        reason: ch.scoreReason,
      }));
      console.log(
        JSON.stringify(
          {
            domain: j.domain,
            status: j.status,
            scores: j.scores,
            grade: j.grade,
            checks,
            findings: (j.findings || []).length,
            detectedPlatforms: j.detectedPlatforms,
            senderRules: j.senderRules,
          },
          null,
          1,
        ).slice(0, 6000),
      );
    }
    created[domain].finalStatus = final.status;
    created[domain].reportStatus = report.status;
  }

  console.log('CREATED_JSON=' + JSON.stringify(created));
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
