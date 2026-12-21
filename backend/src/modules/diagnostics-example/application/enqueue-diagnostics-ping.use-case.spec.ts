import { InvalidDiagnosticsMessageError } from '../domain/diagnostics.errors';
import {
  DiagnosticsQueuePort,
  EnqueuedJobReceipt,
} from '../domain/diagnostics-queue.port';
import { EnqueueDiagnosticsPingUseCase } from './enqueue-diagnostics-ping.use-case';

describe('EnqueueDiagnosticsPingUseCase', () => {
  let enqueuePingMock: jest.Mock<
    Promise<EnqueuedJobReceipt>,
    Parameters<DiagnosticsQueuePort['enqueuePing']>
  >;
  let useCase: EnqueueDiagnosticsPingUseCase;

  beforeEach(() => {
    enqueuePingMock = jest.fn((request) =>
      Promise.resolve({
        jobId: request.idempotencyKey,
        queueName: 'diagnostics',
        correlationId: request.correlationId,
        idempotencyKey: request.idempotencyKey,
      }),
    );

    useCase = new EnqueueDiagnosticsPingUseCase({
      enqueuePing: enqueuePingMock,
      getPingStatus: jest.fn().mockResolvedValue(null),
    });
  });

  it('enqueues a valid ping request with generated correlationId and idempotencyKey', async () => {
    const receipt = await useCase.execute({ message: '  hello worker  ' });

    expect(enqueuePingMock).toHaveBeenCalledTimes(1);
    const passedRequest = enqueuePingMock.mock.calls[0][0];
    expect(passedRequest.message).toBe('hello worker');
    expect(passedRequest.correlationId).toBeTruthy();
    expect(passedRequest.idempotencyKey).toMatch(/^ping-/);
    expect(receipt.queueName).toBe('diagnostics');
  });

  it('throws InvalidDiagnosticsMessageError for blank messages', async () => {
    await expect(useCase.execute({ message: '   ' })).rejects.toThrow(
      InvalidDiagnosticsMessageError,
    );
    expect(enqueuePingMock).not.toHaveBeenCalled();
  });
});
