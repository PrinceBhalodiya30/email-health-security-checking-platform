// Shared audit HTTP helper. Audit-only, no application code changes.
const fs = require('node:fs');
const path = require('node:path');

const MAIL_DIR = path.join(__dirname, 'mail');
const SESSION_DIR = path.join(__dirname, 'sessions');
fs.mkdirSync(SESSION_DIR, { recursive: true });

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function parseCookies(setCookies) {
  const jar = {};
  for (const line of setCookies) {
    const [pair] = line.split(';');
    const idx = pair.indexOf('=');
    if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
  }
  return jar;
}

async function requestMagicLink(email, base = 'http://127.0.0.1:3100') {
  const res = await fetch(`${base}/api/auth/magic-link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email }),
  });
  return { status: res.status, body: await res.text() };
}

async function latestMailAfter(afterMs) {
  for (let i = 0; i < 40; i += 1) {
    const files = fs
      .readdirSync(MAIL_DIR)
      .map((name) => {
        const full = path.join(MAIL_DIR, name);
        return { name, full, mtime: fs.statSync(full).mtimeMs };
      })
      .filter((f) => f.mtime >= afterMs)
      .sort((a, b) => b.mtime - a.mtime);
    if (files.length > 0) {
      return JSON.parse(fs.readFileSync(files[0].full, 'utf8'));
    }
    await sleep(500);
  }
  throw new Error('No captured email found');
}

function extractOtp(mail) {
  const raw = mail.raw || '';
  const plain = raw.replace(/=\r\n/g, '').replace(/=3D/g, '=');
  const decoded = plain.replace(/\r\n/g, '\n');
  const m = decoded.match(/one-time code:\s*(\d{6})/i);
  if (m) return m[1];
  const token = decoded.match(/[?&]token=([A-Za-z0-9_-]+)/);
  return token ? { token: token[1] } : null;
}

async function login(email, base = 'http://127.0.0.1:3000') {
  const start = Date.now() - 1000;
  const req = await requestMagicLink(email);
  if (req.status !== 202) {
    throw new Error(`magic-link failed for ${email}: ${req.status} ${req.body}`);
  }
  const mail = await latestMailAfter(start);
  const otp = extractOtp(mail);
  if (!otp) throw new Error('OTP not found in email');

  const body = typeof otp === 'string' ? { email, otp } : { token: otp.token };
  const res = await fetch(`${base}/api/auth/verify`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (res.status !== 200) throw new Error(`verify failed: ${res.status} ${text}`);
  const json = JSON.parse(text);
  const cookies = parseCookies(res.headers.getSetCookie());
  const session = {
    email,
    userId: json.user.id,
    platformRole: json.user.platformRole,
    csrfToken: json.csrfToken,
    cookies,
    base,
  };
  const file = path.join(SESSION_DIR, email.replace(/[^a-z0-9.@]/gi, '_') + '.json');
  fs.writeFileSync(file, JSON.stringify(session, null, 2));
  return session;
}

function cookieHeader(cookies) {
  return Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

async function api(session, method, p, body, opts = {}) {
  const headers = {
    cookie: cookieHeader(session.cookies),
    'x-csrf-token': session.csrfToken,
    'user-agent': 'qa-audit',
  };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${session.base}${p}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { status: res.status, json, text, headers: res.headers };
}

module.exports = {
  sleep,
  login,
  requestMagicLink,
  api,
  latestMailAfter,
  extractOtp,
  cookieHeader,
  SESSION_DIR,
};
