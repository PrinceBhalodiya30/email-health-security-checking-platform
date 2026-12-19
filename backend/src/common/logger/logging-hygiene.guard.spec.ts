import * as fs from 'node:fs';
import * as path from 'node:path';
import { REDACT_PATHS } from './logging.config';

/**
 * Static CI guard for logging hygiene. It runs with `npm test` and on its own
 * via `npm run check:logging`.
 *
 * It cannot prove nothing leaks (the golden redaction spec does the runtime
 * proof); it stops the common ways a leak gets introduced:
 *   - bypassing the structured logger (console.*, direct stdout/stderr writes)
 *   - logging whole request headers / body / cookies
 *   - interpolating secret-named variables into a log call
 *
 * To allow a genuine exception, add it to ALLOWED below WITH a reason.
 */
const SRC = path.resolve(__dirname, '..', '..');

interface Allowed {
  file: string;
  rule: string;
  reason: string;
}
const ALLOWED: Allowed[] = [
  {
    file: 'infrastructure/database/verify-db.ts',
    rule: 'raw-stream-write',
    reason:
      'CLI behind `npm run db:verify` prints plan codes/counts as JSON; its error path is scrubbed with scrubText.',
  },
];

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) sourceFiles(p, out);
    else if (p.endsWith('.ts') && !/\.(spec|e2e-spec)\.ts$/.test(p))
      out.push(p);
  }
  return out;
}

/** Returns the text of each logger call, from the call to its closing paren. */
function loggerCalls(text: string): string[] {
  const calls: string[] = [];
  const start =
    /\b(?:this\.)?(?:logger|log|eventLog|nestLogger)\.(?:log|warn|error|debug|verbose|fatal)\(/g;
  let m: RegExpExecArray | null;
  while ((m = start.exec(text))) {
    let depth = 0;
    let i = m.index + m[0].length - 1;
    for (; i < text.length; i += 1) {
      if (text[i] === '(') depth += 1;
      else if (text[i] === ')') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    calls.push(text.slice(m.index, i + 1));
  }
  return calls;
}

const SECRET_NAMES =
  /\$\{[^}]*\b(rawToken|magicLink|magic_link|accessToken|refreshToken|password|clientSecret|client_secret|apiKey|api_key|tokenHash|authorization|cookie|cookies|inviteUrl|verifyUrl|bearer|privateKey)\b[^}]*\}/i;

const RULES: Array<{
  id: string;
  test: (callOrFile: string) => boolean;
  scope: 'file' | 'call';
  message: string;
}> = [
  {
    id: 'console',
    scope: 'file',
    test: (t) => /\bconsole\.(log|error|warn|info|debug)\s*\(/.test(t),
    message: 'use the Nest Logger (console bypasses redaction)',
  },
  {
    id: 'raw-stream-write',
    scope: 'file',
    test: (t) => /\bprocess\.(stdout|stderr)\.write\s*\(/.test(t),
    message: 'write logs through the Nest Logger',
  },
  {
    id: 'request-headers-body',
    scope: 'call',
    test: (t) => /\b(req|request)\.(headers|body|cookies)\b/.test(t),
    message: 'do not log request headers, body or cookies',
  },
  {
    id: 'stringify-request',
    scope: 'call',
    test: (t) => /JSON\.stringify\(\s*(req|request|headers|cookies)\b/.test(t),
    message: 'do not stringify requests, headers or cookies into logs',
  },
  {
    id: 'secret-interpolation',
    scope: 'call',
    test: (t) => SECRET_NAMES.test(t),
    message: 'secret-named value interpolated into a log call',
  },
];

describe('logging hygiene (static guard)', () => {
  it('no source file violates a logging rule', () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const rel = path.relative(SRC, file).split(path.sep).join('/');
      const text = fs.readFileSync(file, 'utf8');
      const calls = loggerCalls(text);
      for (const rule of RULES) {
        const hit =
          rule.scope === 'file' ? rule.test(text) : calls.some(rule.test);
        if (!hit) continue;
        if (ALLOWED.some((a) => a.file === rel && a.rule === rule.id)) continue;
        offenders.push(`${rel} [${rule.id}] ${rule.message}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('every ALLOWED exception states a reason', () => {
    for (const a of ALLOWED) expect(a.reason.trim().length).toBeGreaterThan(10);
  });

  it('the core redaction paths cannot be removed silently', () => {
    for (const required of [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["stripe-signature"]',
      'res.headers["set-cookie"]',
      'password',
      'token',
      'authorization',
      'cookie',
    ]) {
      expect(REDACT_PATHS).toContain(required);
    }
  });
});
