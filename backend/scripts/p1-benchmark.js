const fs = require('node:fs');
const path = require('node:path');

const API_BASE = process.env.P1_BENCHMARK_API || 'http://127.0.0.1:3000/api';
const DOMAINS_PATH = path.join(__dirname, '..', 'benchmark', 'p1-domains.json');
const OUTPUT_PATH = path.join(__dirname, '..', 'benchmark', `p1-results-${new Date().toISOString().replaceAll(':', '-')}.json`);

async function postScan(domain) {
  const response = await fetch(`${API_BASE}/public/scans`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ domain }),
  });
  const body = await response.json();
  if (!response.ok) {
    throw new Error(`${domain}: scan rejected (${response.status}) ${body.message ?? ''}`);
  }
  return body;
}

async function pollReport(scanId, accessToken) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const response = await fetch(`${API_BASE}/public/scans/${encodeURIComponent(scanId)}/report`, {
      headers: { accept: 'application/json', 'X-Scan-Token': accessToken },
    });
    if (response.status === 409) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      continue;
    }
    if (!response.ok) {
      const body = await response.text();
      throw new Error(`report failed (${response.status}) ${body}`);
    }
    return response.json();
  }
  throw new Error(`report timeout for ${scanId}`);
}

(async () => {
  const domains = JSON.parse(fs.readFileSync(DOMAINS_PATH, 'utf8'));
  if (!Array.isArray(domains) || domains.length < 50) {
    throw new Error('P1 benchmark requires at least 50 domains.');
  }

  const results = [];
  for (const domain of domains) {
    try {
      const queued = await postScan(domain);
      const report = await pollReport(queued.scanId, queued.accessToken);
      results.push({
        domain,
        scanId: queued.scanId,
        status: report.status,
        score: report.scores?.total ?? null,
        grade: report.scores?.grade ?? null,
        limitations: report.summary?.limitations ?? [],
        classification: 'Measured',
        discrepancy: null,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown benchmark error';
      const classification =
        message.includes('(429)')
          ? 'Abuse protection'
          : message.includes('registrable name')
            ? 'Domain coverage limitation'
            : 'External provider unavailable';
      results.push({
        domain,
        status: 'ERROR',
        score: null,
        grade: null,
        limitations: [],
        classification,
        discrepancy: message,
      });
    }
  }

  const measured = results.filter((item) => item.status !== 'ERROR');
  const report = {
    generatedAt: new Date().toISOString(),
    apiBase: API_BASE,
    domainCount: domains.length,
    measuredCount: measured.length,
    errorCount: results.length - measured.length,
    averageScore:
      measured.length === 0
        ? null
        : Math.round(
            measured
              .filter((item) => typeof item.score === 'number')
              .reduce((sum, item) => sum + item.score, 0) /
              measured.filter((item) => typeof item.score === 'number').length,
          ),
    results,
  };
  fs.mkdirSync(path.dirname(OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(OUTPUT_PATH, JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ output: OUTPUT_PATH, domainCount: report.domainCount, measuredCount: report.measuredCount, errorCount: report.errorCount }));
})().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
