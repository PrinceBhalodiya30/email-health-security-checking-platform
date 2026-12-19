import { Request } from 'express';
import { runWithRequestContext } from '../../../common/context/request-context';
import { buildAuditContext } from './admin-audit';

const req = (id?: string) =>
  ({ headers: id ? { 'x-request-id': id } : {}, ip: undefined }) as Pick<
    Request,
    'headers' | 'ip'
  >;

describe('buildAuditContext request id', () => {
  it('uses the request-context id when present', () => {
    runWithRequestContext(
      { requestId: 'ctx-1', correlationId: 'ctx-1' },
      () => {
        expect(buildAuditContext(req('header-id')).requestId).toBe('ctx-1');
      },
    );
  });

  it('falls back to a valid header, and rejects an invalid one', () => {
    expect(buildAuditContext(req('ok-id')).requestId).toBe('ok-id');
    expect(buildAuditContext(req('bad id!')).requestId).toBeNull();
  });
});
