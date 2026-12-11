import { Job, UnrecoverableError, Queue } from 'bullmq';
import { PUBLIC_SCAN_JOBS } from '../../infrastructure/queue/queue.constants';
import {
  CleanupExpiredScansPayload,
  RunPublicScanPayload,
} from '../../infrastructure/queue/queue.types';
import { PublicScanRecord } from '../../modules/public-scans/domain/public-scan.entity';
import { PublicScanRepositoryPort } from '../../modules/public-scans/domain/public-scan.repository.port';
import { ScanOrchestratorService } from '../../modules/scanner/application/scan-orchestrator.service';
import { PublicScanProcessor } from './public-scan.processor';

function makeRunJob(
  data: Partial<RunPublicScanPayload>,
  attemptsMade = 0,
  attempts = 3,
): Job<RunPublicScanPayload> {
  return {
    id: 'job-scan-1',
    name: PUBLIC_SCAN_JOBS.RUN_PUBLIC_SCAN,
    data: data as RunPublicScanPayload,
    attemptsMade,
    opts: { attempts },
  } as unknown as Job<RunPublicScanPayload>;
}

describe('PublicScanProcessor', () => {
  function makeRepo(overrides: Partial<PublicScanRepositoryPort> = {}) {
    const markPartialOrchestrationComplete = jest.fn().mockResolvedValue(true);
    const recoverStaleScans = jest.fn().mockResolvedValue(1);
    const deleteExpiredAnonymousScans = jest.fn().mockResolvedValue(3);
    const markFailed = jest.fn().mockResolvedValue(undefined);
    const repo: PublicScanRepositoryPort = {
      createAnonymousScan: jest.fn(),
      findById: jest.fn(),
      findWithReportById: jest.fn(),
      countActiveAnonymousScansByIpHash: jest.fn(),
      markFailed,
      markRunning: jest.fn().mockResolvedValue(new Date()),
      markPartialOrchestrationComplete,
      recoverStaleScans,
      findQueuedScansOlderThan: jest.fn().mockResolvedValue([]),
      deleteExpiredAnonymousScans,
      ...overrides,
    };
    return {
      repo,
      markPartialOrchestrationComplete,
      recoverStaleScans,
      deleteExpiredAnonymousScans,
      markFailed,
    };
  }

  function makeOrchestrator(committed = true) {
    const runScan = jest.fn().mockResolvedValue({
      committed,
      checksCount: 12,
      findingsCount: 1,
      scores: {
        rulesVersion: 'v1.0.0',
        calculatedAt: new Date(),
        scoreTotal: 85,
        scoreDelivery: 90,
        scoreSecurity: 80,
        grade: 'B',
        finalScanStatus: 'PARTIAL',
        assessedCount: 10,
        totalChecksCount: 12,
        notAssessedCount: 2,
        errorCount: 0,
        limitations: [],
        perCheckScores: [],
      },
    });
    return {
      orchestrator: { runScan } as unknown as ScanOrchestratorService,
      runScan,
    };
  }

  it('skips missing scan records safely', async () => {
    const { repo } = makeRepo({ findById: jest.fn().mockResolvedValue(null) });
    const processor = new PublicScanProcessor(
      repo,
      makeOrchestrator(false).orchestrator,
    );

    const res = await processor.process(
      makeRunJob({
        scanId: 'missing-1',
        normalizedDomain: 'example.com',
        correlationId: 'corr-1',
        idempotencyKey: 'public-scan:missing-1',
        requestedAt: new Date().toISOString(),
      }),
    );

    expect(res.outcome).toBe('skipped_missing');
  });

  it('skips already processed scans idempotently', async () => {
    const scan: PublicScanRecord = {
      id: 'scan-1',
      organisationId: null,
      userId: null,
      normalizedDomain: 'example.com',
      status: 'PARTIAL',
      scoreTotal: null,
      scoreDelivery: null,
      scoreSecurity: null,
      grade: null,
      rulesVersion: null,
      failureReason: null,
      accessTokenHash: null,
      accessRevokedAt: null,
      correlationId: 'corr-1',
      startedAt: new Date(),
      completedAt: new Date(),
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    };
    const { repo, markPartialOrchestrationComplete } = makeRepo({
      findById: jest.fn().mockResolvedValue(scan),
      markRunning: jest.fn().mockResolvedValue(null),
    });
    const processor = new PublicScanProcessor(
      repo,
      makeOrchestrator(false).orchestrator,
    );

    const res = await processor.process(
      makeRunJob({
        scanId: 'scan-1',
        normalizedDomain: 'example.com',
        correlationId: 'corr-1',
        idempotencyKey: 'public-scan:scan-1',
        requestedAt: new Date().toISOString(),
      }),
    );

    expect(res.outcome).toBe('skipped_idempotent');
    expect(markPartialOrchestrationComplete).not.toHaveBeenCalled();
  });

  it('orchestrates queued scan to RUNNING then PARTIAL with fencing lease', async () => {
    const lease = new Date('2026-11-30T12:00:00.000Z');
    const scan: PublicScanRecord = {
      id: 'scan-2',
      organisationId: null,
      userId: null,
      normalizedDomain: 'example.com',
      status: 'QUEUED',
      scoreTotal: null,
      scoreDelivery: null,
      scoreSecurity: null,
      grade: null,
      rulesVersion: null,
      failureReason: null,
      accessTokenHash: null,
      accessRevokedAt: null,
      correlationId: 'corr-2',
      startedAt: null,
      completedAt: null,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    };
    const { orchestrator, runScan } = makeOrchestrator();
    const { repo } = makeRepo({
      findById: jest.fn().mockResolvedValue(scan),
      markRunning: jest.fn().mockResolvedValue(lease),
    });
    const processor = new PublicScanProcessor(repo, orchestrator);

    const res = await processor.process(
      makeRunJob({
        scanId: 'scan-2',
        normalizedDomain: 'example.com',
        correlationId: 'corr-2',
        idempotencyKey: 'public-scan:scan-2',
        requestedAt: new Date().toISOString(),
      }),
    );

    expect(res.outcome).toBe('partial_completed');
    expect(runScan).toHaveBeenCalledWith({
      scanId: 'scan-2',
      domain: 'example.com',
      domainId: null,
      expectedStartedAt: lease,
    });
  });

  it('resumes a crashed RUNNING scan on BullMQ retry (attemptsMade > 0)', async () => {
    const lease = new Date('2026-11-30T12:05:00.000Z');
    const runningScan: PublicScanRecord = {
      id: 'scan-retry-1',
      organisationId: null,
      userId: null,
      normalizedDomain: 'example.com',
      status: 'RUNNING',
      scoreTotal: null,
      scoreDelivery: null,
      scoreSecurity: null,
      grade: null,
      rulesVersion: null,
      failureReason: null,
      accessTokenHash: null,
      accessRevokedAt: null,
      correlationId: 'corr-retry',
      startedAt: new Date(),
      completedAt: null,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    };
    const markRunning = jest.fn().mockResolvedValue(lease);
    const { orchestrator, runScan } = makeOrchestrator();
    const { repo } = makeRepo({
      findById: jest.fn().mockResolvedValue(runningScan),
      markRunning,
    });
    const processor = new PublicScanProcessor(repo, orchestrator);

    const res = await processor.process(
      makeRunJob(
        {
          scanId: 'scan-retry-1',
          normalizedDomain: 'example.com',
          correlationId: 'corr-retry',
          idempotencyKey: 'public-scan:scan-retry-1',
          requestedAt: new Date().toISOString(),
        },
        1,
      ),
    );

    expect(markRunning).toHaveBeenCalledWith('scan-retry-1', true);
    expect(res.outcome).toBe('partial_completed');
    expect(runScan).toHaveBeenCalledWith({
      scanId: 'scan-retry-1',
      domain: 'example.com',
      domainId: null,
      expectedStartedAt: lease,
    });
  });

  it('fences out stale worker commit when lease timestamp was superseded', async () => {
    const scan: PublicScanRecord = {
      id: 'scan-fenced',
      organisationId: null,
      userId: null,
      normalizedDomain: 'example.com',
      status: 'QUEUED',
      scoreTotal: null,
      scoreDelivery: null,
      scoreSecurity: null,
      grade: null,
      rulesVersion: null,
      failureReason: null,
      accessTokenHash: null,
      accessRevokedAt: null,
      correlationId: 'corr-fenced',
      startedAt: null,
      completedAt: null,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
    };
    const { repo } = makeRepo({
      findById: jest.fn().mockResolvedValue(scan),
      markRunning: jest.fn().mockResolvedValue(new Date()),
      markPartialOrchestrationComplete: jest.fn().mockResolvedValue(false),
    });
    const processor = new PublicScanProcessor(
      repo,
      makeOrchestrator(false).orchestrator,
    );

    const res = await processor.process(
      makeRunJob({
        scanId: 'scan-fenced',
        normalizedDomain: 'example.com',
        correlationId: 'corr-fenced',
        idempotencyKey: 'public-scan:scan-fenced',
        requestedAt: new Date().toISOString(),
      }),
    );

    expect(res.outcome).toBe('fenced_stale_worker');
  });

  it('marks scan FAILED immediately on retry exhaustion or UnrecoverableError', async () => {
    const { repo, markFailed } = makeRepo();
    const processor = new PublicScanProcessor(
      repo,
      makeOrchestrator(false).orchestrator,
    );

    // Non-terminal transient failure (attempt 1 of 3) -> should NOT mark FAILED
    await processor.onFailed(
      makeRunJob(
        {
          scanId: 'scan-transient',
          normalizedDomain: 'example.com',
          correlationId: 'corr-t',
          idempotencyKey: 'public-scan:scan-transient',
          requestedAt: new Date().toISOString(),
        },
        1,
        3,
      ),
      new Error('Transient DNS timeout'),
    );
    expect(markFailed).not.toHaveBeenCalled();

    // Terminal retry exhaustion (attempt 3 of 3) -> MUST mark FAILED
    await processor.onFailed(
      makeRunJob(
        {
          scanId: 'scan-exhausted',
          normalizedDomain: 'example.com',
          correlationId: 'corr-e',
          idempotencyKey: 'public-scan:scan-exhausted',
          requestedAt: new Date().toISOString(),
        },
        3,
        3,
      ),
      new Error('Still failing'),
    );
    expect(markFailed).toHaveBeenCalledWith(
      'scan-exhausted',
      'Scan processing failed after maximum retry attempts',
    );
  });

  it('executes expired anonymous scan cleanup and stale scan recovery idempotently', async () => {
    const { repo, recoverStaleScans, deleteExpiredAnonymousScans } = makeRepo();
    const processor = new PublicScanProcessor(
      repo,
      makeOrchestrator(false).orchestrator,
    );
    const cleanupJob = {
      id: 'cleanup-1',
      name: PUBLIC_SCAN_JOBS.CLEANUP_EXPIRED_SCANS,
      data: {
        correlationId: 'corr-clean',
        idempotencyKey: 'cleanup',
        requestedAt: new Date().toISOString(),
        batchSize: 100,
      },
      attemptsMade: 0,
    } as unknown as Job<CleanupExpiredScansPayload>;

    const res = await processor.process(cleanupJob);
    expect(res).toEqual({ outcome: 'cleaned', deletedCount: 3 });
    expect(recoverStaleScans).toHaveBeenCalledWith(15, 100);
    expect(deleteExpiredAnonymousScans).toHaveBeenCalledWith(100);
  });

  it('rejects invalid payloads with UnrecoverableError', async () => {
    const { repo } = makeRepo();
    const processor = new PublicScanProcessor(
      repo,
      makeOrchestrator(false).orchestrator,
    );
    await expect(
      processor.process(makeRunJob({ correlationId: 'c1' })),
    ).rejects.toThrow(UnrecoverableError);
  });

  describe('queued scan recovery', () => {
    function recoverJob(): Job<CleanupExpiredScansPayload> {
      return {
        id: 'recover-1',
        name: PUBLIC_SCAN_JOBS.RECOVER_QUEUED_SCANS,
        data: {
          correlationId: 'corr-rec',
          idempotencyKey: 'recover',
          requestedAt: new Date().toISOString(),
          batchSize: 50,
        },
        attemptsMade: 0,
      } as unknown as Job<CleanupExpiredScansPayload>;
    }
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000);

    function setup(
      scans: Array<{ id: string; createdAt: Date }>,
      states: Record<string, string>,
    ) {
      const markFailed = jest.fn().mockResolvedValue(undefined);
      const { repo } = makeRepo({
        markFailed,
        findQueuedScansOlderThan: jest.fn().mockResolvedValue(
          scans.map((s) => ({
            ...s,
            normalizedDomain: 'example.com',
            correlationId: 'corr',
          })),
        ),
      });
      const add = jest.fn().mockResolvedValue(undefined);
      const getJob = jest.fn().mockImplementation((jobId: string) => {
        const state = states[jobId];
        return Promise.resolve(
          state ? { getState: () => Promise.resolve(state) } : undefined,
        );
      });
      const queue = { add, getJob } as unknown as Queue;
      const processor = new PublicScanProcessor(
        repo,
        makeOrchestrator(false).orchestrator,
        queue,
      );
      return { processor, add, markFailed };
    }

    it('marks a QUEUED scan FAILED when its job already failed terminally', async () => {
      const { processor, add, markFailed } = setup(
        [{ id: 's1', createdAt: minutesAgo(5) }],
        { 'public-scan-s1': 'failed' },
      );
      await processor.process(recoverJob());
      expect(markFailed).toHaveBeenCalledWith(
        's1',
        'Scan processing failed after maximum retry attempts',
      );
      expect(add).not.toHaveBeenCalled();
    });

    it('re-enqueues a recent QUEUED scan whose job is missing, using the same job id', async () => {
      const { processor, add, markFailed } = setup(
        [{ id: 's2', createdAt: minutesAgo(5) }],
        {},
      );
      await processor.process(recoverJob());
      expect(add).toHaveBeenCalledWith(
        PUBLIC_SCAN_JOBS.RUN_PUBLIC_SCAN,
        expect.objectContaining({
          scanId: 's2',
          idempotencyKey: 'public-scan-s2',
        }),
        { jobId: 'public-scan-s2' },
      );
      expect(markFailed).not.toHaveBeenCalled();
    });

    it('fails an old QUEUED scan whose job is missing instead of retrying forever', async () => {
      const { processor, add, markFailed } = setup(
        [{ id: 's3', createdAt: minutesAgo(30) }],
        {},
      );
      await processor.process(recoverJob());
      expect(markFailed).toHaveBeenCalledTimes(1);
      expect(add).not.toHaveBeenCalled();
    });

    it('leaves scans with a waiting or active job alone', async () => {
      const { processor, add, markFailed } = setup(
        [
          { id: 's4', createdAt: minutesAgo(5) },
          { id: 's5', createdAt: minutesAgo(5) },
        ],
        { 'public-scan-s4': 'waiting', 'public-scan-s5': 'active' },
      );
      await processor.process(recoverJob());
      expect(add).not.toHaveBeenCalled();
      expect(markFailed).not.toHaveBeenCalled();
    });
  });
});
