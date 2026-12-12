import { Queue } from 'bullmq';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { RunMonitoringDomainPayload } from '../../../infrastructure/queue/queue.types';
import { DomainVerificationService } from '../../domains/application/domain-verification.service';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { ScanOrchestratorService } from '../../scanner/application/scan-orchestrator.service';
import { CheckerResult } from '../../scanner/domain/scanner.types';
import { MonitoringChangeDetectorService } from './monitoring-change-detector.service';
import { MonitoringService } from './monitoring.service';

type Priv = {
  createExpiryThresholdAlerts: (...a: unknown[]) => Promise<string[]>;
  createScoreChangeAlerts: (...a: unknown[]) => Promise<string[]>;
  createDeduplicatedAlerts: (...a: unknown[]) => Promise<string[]>;
  createNewLookalikeAlerts: (...a: unknown[]) => Promise<string[]>;
};

function build(existing: unknown = null) {
  const create = jest
    .fn()
    .mockImplementation(() =>
      Promise.resolve({ id: `alert-${Math.random()}` }),
    );
  const update = jest.fn().mockResolvedValue({});
  const findUnique = jest.fn().mockResolvedValue(existing);
  const service = new MonitoringService(
    { alerts: { findUnique, create, update } } as unknown as PrismaService,
    {} as DomainVerificationService,
    new MonitoringChangeDetectorService(),
    {} as ScanOrchestratorService,
    {} as NotificationsService,
    {} as Queue<RunMonitoringDomainPayload>,
  );
  return { service: service as unknown as Priv, create, update, findUnique };
}

function expiryResult(
  checkType: 'DOMAIN_EXPIRY' | 'TLS_CERTIFICATE',
  daysRemaining: number,
): CheckerResult {
  return {
    checkType,
    category: 'SECURITY',
    logicalStatus: 'WARNING',
    severity: 'LOW',
    observedValue: null,
    expectedCondition: 't',
    evidence: { expiresAt: '2027-01-20', daysRemaining },
    source: 't',
    observedAt: new Date(),
    explanation: 't',
    recommendationCode: null,
    errorReason: null,
    checkerVersion: '1',
    dnsRecords: [],
  } as unknown as CheckerResult;
}

const args = ['mon-1', 'dom-1', 'user-1', 'a.com', 'scan-1'] as const;

describe('Monitoring alert generation', () => {
  describe('expiry thresholds (30/14/7/1)', () => {
    it.each([
      [45, 0],
      [30, 1],
      [20, 1],
      [14, 1],
      [5, 1],
      [1, 1],
      [-3, 1],
    ])('%i days remaining raises %i alert(s)', async (days, expected) => {
      const { service, create } = build();
      const ids = await service.createExpiryThresholdAlerts(...args, [
        expiryResult('DOMAIN_EXPIRY', days),
      ]);
      expect(ids).toHaveLength(expected);
      expect(create).toHaveBeenCalledTimes(expected);
    });

    it('raises only the tightest crossed threshold', async () => {
      const { service, create } = build();
      await service.createExpiryThresholdAlerts(...args, [
        expiryResult('DOMAIN_EXPIRY', 5),
      ]);
      const data = (create.mock.calls[0] as [{ data: { title: string } }])[0]
        .data;
      expect(data.title).toContain('expires in 7 days or less');
    });

    it('covers domain and TLS certificate expiry independently', async () => {
      const { service, create } = build();
      await service.createExpiryThresholdAlerts(...args, [
        expiryResult('DOMAIN_EXPIRY', 13),
        expiryResult('TLS_CERTIFICATE', 6),
      ]);
      expect(create).toHaveBeenCalledTimes(2);
    });

    it('never re-raises an expiry alert for a threshold already alerted, even after cooldown', async () => {
      const { service, create, update } = build({
        id: 'old',
        dedupe_key: 'k',
        cooldown_until: new Date(Date.now() - 3_600_000),
      });
      const ids = await service.createExpiryThresholdAlerts(...args, [
        expiryResult('DOMAIN_EXPIRY', 20),
      ]);
      expect(ids).toEqual([]);
      expect(create).not.toHaveBeenCalled();
      expect(update).not.toHaveBeenCalled();
    });
  });

  describe('score change alerts', () => {
    it('ignores a drop smaller than 5 points', async () => {
      const { service, create } = build();
      expect(await service.createScoreChangeAlerts(...args, 80, 76)).toEqual(
        [],
      );
      expect(create).not.toHaveBeenCalled();
    });

    it('alerts on a drop of exactly 5 points as SCORE_DROPPED', async () => {
      const { service, create } = build();
      await service.createScoreChangeAlerts(...args, 80, 75);
      expect(
        (create.mock.calls[0] as [{ data: { type: string } }])[0].data.type,
      ).toBe('SCORE_DROPPED');
    });

    it('records a positive change of 5+ points as RECOVERED', async () => {
      const { service, create } = build();
      await service.createScoreChangeAlerts(...args, 60, 72);
      expect(
        (create.mock.calls[0] as [{ data: { type: string } }])[0].data.type,
      ).toBe('RECOVERED');
    });

    it('suppresses a duplicate inside the cooldown window (job retry)', async () => {
      const { service, create } = build({
        id: 'a',
        dedupe_key: 'k',
        cooldown_until: new Date(Date.now() + 3_600_000),
      });
      expect(await service.createScoreChangeAlerts(...args, 80, 60)).toEqual(
        [],
      );
      expect(create).not.toHaveBeenCalled();
    });

    it('re-issues as a NEW alert after cooldown so it is notified again', async () => {
      const { service, create, update } = build({
        id: 'a',
        dedupe_key: 'k',
        cooldown_until: new Date(Date.now() - 1000),
      });
      const ids = await service.createScoreChangeAlerts(...args, 80, 60);
      expect(ids).toHaveLength(1);
      expect(update).toHaveBeenCalledWith({
        where: { id: 'a' },
        data: { dedupe_key: expect.stringMatching(/^k#reissued-/) as string },
      });
      expect(create).toHaveBeenCalledTimes(1);
    });
  });

  it('alerts when the blocklist hits change while the domain is still listed', async () => {
    const { service, create } = build();
    await service.createDeduplicatedAlerts(...args, [
      {
        checkType: 'BLOCKLISTS',
        previousStatus: 'FAIL',
        newStatus: 'FAIL',
        previousValue: '1 of 10 checks listed',
        newValue: '2 of 10 checks listed',
        kind: 'MODIFIED',
        classification: 'CONFIRMED_CHANGE',
      },
    ]);
    expect(create).toHaveBeenCalledTimes(1);
  });

  describe('lookalike domain alerts', () => {
    const sig = (i: number, hasMx = false) => ({
      candidate: `look-${i}.com`,
      kind: 'TYPO',
      registeredAt: null,
      registrar: null,
      hasMx,
      hasA: true,
    });

    it('raises ONE digest alert however many new lookalikes appear in a scan', async () => {
      const { service, create } = build();
      const many = Array.from({ length: 16 }, (_, i) => sig(i, i === 3));
      const ids = await service.createNewLookalikeAlerts(...args, many);
      expect(ids).toHaveLength(1);
      expect(create).toHaveBeenCalledTimes(1);
      const data = (
        create.mock.calls[0] as [
          { data: { title: string; severity: string; body: string } },
        ]
      )[0].data;
      expect(data.title).toContain('16 new lookalike domains detected');
      expect(data.severity).toBe('HIGH'); // one candidate has active MX
      expect(data.body).toContain('and 6 more');
    });

    it('names the candidate when exactly one is new, MEDIUM without MX', async () => {
      const { service, create } = build();
      await service.createNewLookalikeAlerts(...args, [sig(1)]);
      const data = (
        create.mock.calls[0] as [{ data: { title: string; severity: string } }]
      )[0].data;
      expect(data.title).toContain('(look-1.com)');
      expect(data.severity).toBe('MEDIUM');
    });

    it('raises nothing when there are no new lookalikes', async () => {
      const { service, create } = build();
      expect(await service.createNewLookalikeAlerts(...args, [])).toEqual([]);
      expect(create).not.toHaveBeenCalled();
    });
  });
});
