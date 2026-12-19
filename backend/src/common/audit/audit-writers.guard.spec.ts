import * as fs from 'node:fs';
import * as path from 'node:path';
import { AUDIT_ACTION_PATTERN, AuditAction } from './audit-actions';

const SRC = path.resolve(__dirname, '..', '..');

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) sourceFiles(p, out);
    else if (p.endsWith('.ts') && !p.endsWith('.spec.ts')) out.push(p);
  }
  return out;
}

describe('audit_logs writers', () => {
  it('every audit_logs.create wraps its data in withAuditContext', () => {
    const offenders: string[] = [];
    for (const f of sourceFiles(SRC)) {
      if (f.includes(`${path.sep}common${path.sep}audit${path.sep}`)) continue;
      if (f.includes(`${path.sep}testing${path.sep}`)) continue;
      const text = fs.readFileSync(f, 'utf8');
      const re = /audit_logs\.create\(\s*\{\s*data:\s*([^\n]*)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        if (!m[1].trimStart().startsWith('withAuditContext(')) {
          offenders.push(path.relative(SRC, f));
        }
      }
      if (/audit_logs\.createMany\(/.test(text))
        offenders.push(`${path.relative(SRC, f)} (createMany)`);
    }
    expect(offenders).toEqual([]);
  });

  it('registry values are unique and new actions follow <entity>.<verb>', () => {
    const entries = Object.entries(AuditAction);
    const values = entries.map(([, v]) => v);
    expect(new Set(values).size).toBe(values.length);
    for (const [key, value] of entries) {
      if (key.startsWith('LEGACY_')) continue;
      expect(value).toMatch(AUDIT_ACTION_PATTERN);
    }
  });
});
