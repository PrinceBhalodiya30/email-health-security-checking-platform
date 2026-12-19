import { runWithRequestContext } from '../context/request-context';
import {
  deriveActorType,
  sanitizeAuditJson,
  withAuditContext,
} from './with-audit-context';

type Row = Record<string, unknown>;

describe('withAuditContext', () => {
  const base = { action: 'x.y', entity_type: 'e', entity_id: '1' };

  it('adds only actor_type outside a request context', () => {
    expect(withAuditContext(base)).toEqual({ ...base, actor_type: 'SYSTEM' });
  });

  describe('actor_type', () => {
    const ctx = { requestId: 'r', correlationId: 'r' };
    it('is USER when an actor user id is set, else SYSTEM', () => {
      expect(deriveActorType('u1')).toBe('USER');
      expect(deriveActorType(null)).toBe('SYSTEM');
    });
    it('is WORKER inside a job context', () => {
      runWithRequestContext({ ...ctx, jobId: 'j1' }, () => {
        expect(deriveActorType('u1')).toBe('WORKER');
      });
    });
    it('is WEBHOOK for inbound provider calls and wins over a job id', () => {
      runWithRequestContext({ ...ctx, webhook: true, jobId: 'j' }, () => {
        expect(deriveActorType(null)).toBe('WEBHOOK');
      });
    });
    it('keeps an explicit actor_type', () => {
      const out = withAuditContext({ ...base, actor_type: 'WORKER' }) as Row;
      expect(out.actor_type).toBe('WORKER');
    });
  });

  it('fills request_id from the context', () => {
    runWithRequestContext({ requestId: 'r-1', correlationId: 'r-1' }, () => {
      expect((withAuditContext(base) as Row).request_id).toBe('r-1');
    });
  });

  it('keeps an explicit request_id', () => {
    runWithRequestContext({ requestId: 'r-1', correlationId: 'r-1' }, () => {
      expect(
        (withAuditContext({ ...base, request_id: 'explicit' }) as Row)
          .request_id,
      ).toBe('explicit');
    });
  });

  it('redacts secret-looking keys in before/after, recursively', () => {
    const out = withAuditContext({
      ...base,
      after: {
        plan: 'PROTECT',
        accessToken: 'abc',
        nested: [{ password: 'p', ok: 1 }],
        token_ciphertext: 'zzz',
        tokenCount: 3,
      },
    });
    expect(out.after).toEqual({
      plan: 'PROTECT',
      accessToken: '[REDACTED]',
      nested: [{ password: '[REDACTED]', ok: 1 }],
      token_ciphertext: '[REDACTED]',
      tokenCount: 3,
    });
  });

  it('replaces oversized blobs with a marker', () => {
    const big = { blob: 'x'.repeat(20_000) };
    const out = sanitizeAuditJson<Record<string, unknown>>(big);
    expect(out.truncated).toBe(true);
    expect(typeof out.originalChars).toBe('number');
  });

  it('does not mutate its input', () => {
    const after: Record<string, string> = { secret: 's' };
    withAuditContext({ ...base, after });
    expect(after.secret).toBe('s');
  });
});
