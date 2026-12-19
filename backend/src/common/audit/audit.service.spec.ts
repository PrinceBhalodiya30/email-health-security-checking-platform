import { AuditAction } from './audit-actions';
import { AuditService } from './audit.service';
import { runWithRequestContext } from '../context/request-context';

describe('AuditService', () => {
  const create = jest.fn().mockResolvedValue(undefined);
  const txCreate = jest.fn().mockResolvedValue(undefined);
  const service = new AuditService({ audit_logs: { create } } as never);

  beforeEach(() => jest.clearAllMocks());

  it('writes a row with the context request id and null system actor', async () => {
    await runWithRequestContext(
      { requestId: 'req-9', correlationId: 'req-9' },
      () =>
        service.record({
          action: AuditAction.DONE_FOR_YOU_PAYMENT_MISMATCH,
          entityType: 'order',
          entityId: 'o1',
          after: { expected: 1, secret: 'nope' },
        }),
    );
    expect(create).toHaveBeenCalledWith({
      data: {
        actor_user_id: null,
        actor_ip_hash: null,
        actor_type: 'SYSTEM',
        action: 'done_for_you.payment_mismatch',
        entity_type: 'order',
        entity_id: 'o1',
        after: { expected: 1, secret: '[REDACTED]' },
        request_id: 'req-9',
      },
    });
  });

  it('uses the supplied transaction client instead of the base client', async () => {
    await service.record(
      {
        action: AuditAction.SCAN_CLAIMED,
        entityType: 'scan',
        actorUserId: 'u1',
      },
      { audit_logs: { create: txCreate } } as never,
    );
    expect(txCreate).toHaveBeenCalledTimes(1);
    expect(create).not.toHaveBeenCalled();
  });
});
