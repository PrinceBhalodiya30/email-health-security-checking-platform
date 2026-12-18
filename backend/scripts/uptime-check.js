#!/usr/bin/env node
/**
 * External uptime check for the frontend, API, database, Redis and the BullMQ worker.
 * Run it from somewhere OTHER than the production host (cron on a separate machine, or
 * the scheduled GitHub Actions workflow) so an outage of the host itself is still seen.
 *
 *   UPTIME_FRONTEND_URL   e.g. https://app.example.com            (required)
 *   UPTIME_API_URL        e.g. https://app.example.com/api        (required)
 *   HEALTH_CHECK_TOKEN    same value as the backend's token       (required)
 *   ALERT_WEBHOOK_URL     incoming webhook for team alerts          (alerts are sent here)
 *
 * Exit code 0 = everything healthy, 1 = at least one failure (alert sent when a webhook
 * is configured). No dependencies; Node 18+.
 */
const TIMEOUT_MS = 10_000;

async function get(url, headers = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const started = Date.now();
  try {
    const res = await fetch(url, { headers, signal: controller.signal, redirect: 'follow' });
    const text = await res.text();
    return { ok: res.ok, status: res.status, ms: Date.now() - started, text };
  } catch (error) {
    return { ok: false, status: 0, ms: Date.now() - started, text: '', error: error.name === 'AbortError' ? 'timeout' : error.message };
  } finally {
    clearTimeout(timer);
  }
}

async function main(env = process.env) {
  const frontend = env.UPTIME_FRONTEND_URL;
  const api = (env.UPTIME_API_URL || '').replace(/\/+$/, '');
  const token = env.HEALTH_CHECK_TOKEN;
  if (!frontend || !api || !token) {
    console.error('UPTIME_FRONTEND_URL, UPTIME_API_URL and HEALTH_CHECK_TOKEN are required');
    return 2;
  }

  const failures = [];
  const fe = await get(frontend);
  if (!fe.ok) failures.push(`Frontend ${frontend} -> ${fe.error || 'HTTP ' + fe.status}`);

  const live = await get(`${api}/health`);
  if (!live.ok) failures.push(`API /health -> ${live.error || 'HTTP ' + live.status}`);

  const deep = await get(`${api}/health/deep`, { 'x-health-token': token });
  if (deep.status === 0 || deep.status === 401 || deep.status === 404) {
    failures.push(`API /health/deep -> ${deep.error || 'HTTP ' + deep.status} (check HEALTH_CHECK_TOKEN)`);
  } else {
    try {
      const body = JSON.parse(deep.text);
      for (const [name, state] of Object.entries(body.checks || {})) {
        if (state !== 'up') failures.push(`${name} is DOWN`);
      }
      if (!deep.ok && failures.length === 0) failures.push(`deep health HTTP ${deep.status}`);
    } catch {
      failures.push(`API /health/deep returned unreadable output (HTTP ${deep.status})`);
    }
  }

  console.log(`frontend ${fe.status} ${fe.ms}ms | api ${live.status} ${live.ms}ms | deep ${deep.status} ${deep.ms}ms`);
  if (failures.length === 0) {
    console.log('all checks passed');
    return 0;
  }
  console.error('FAILURES:\n- ' + failures.join('\n- '));
  if (env.ALERT_WEBHOOK_URL) {
    const text = `[CRITICAL] Uptime check failed\n- ${failures.join('\n- ')}`;
    try {
      const res = await fetch(env.ALERT_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, content: text }),
      });
      console.error(res.ok ? 'alert sent' : `alert webhook HTTP ${res.status}`);
    } catch (error) {
      console.error('alert delivery failed:', error.message);
    }
  } else {
    console.error('ALERT_WEBHOOK_URL not set: failure was NOT delivered to anyone');
  }
  return 1;
}

if (require.main === module) {
  main().then((code) => process.exit(code));
}
module.exports = { main };
