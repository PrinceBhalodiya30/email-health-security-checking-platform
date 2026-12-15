/* eslint-disable @typescript-eslint/no-unsafe-member-access */
import { ConfigService } from '@nestjs/config';
import { MonitoringChangeDetectorService } from '../../monitoring/application/monitoring-change-detector.service';
import { DomainChecker } from '../domain/checker.interface';
import { ScannerRepositoryPort } from '../domain/scanner-repository.port';
import { CheckerResult, ScannerCheckType } from '../domain/scanner.types';
import { FindingGeneratorService } from './finding-generator.service';
import { ScanOrchestratorService } from './scan-orchestrator.service';
import { ScoringService } from './scoring.service';

const base = (
  checkType: ScannerCheckType,
  logicalStatus: CheckerResult['logicalStatus'],
  category: 'DELIVERY' | 'SECURITY' = 'SECURITY',
): CheckerResult => ({
  checkType,
  category,
  logicalStatus,
  severity: 'LOW',
  observedValue: null,
  expectedCondition: '',
  evidence: {},
  source: 't',
  observedAt: new Date(),
  explanation: 'x',
  recommendationCode: null,
  errorReason: null,
  checkerVersion: '1',
  dnsRecords: [],
});

const core: DomainChecker[] = [
  {
    checkType: 'MX',
    execute: () => Promise.resolve(base('MX', 'PASS', 'DELIVERY')),
  },
  { checkType: 'SPF', execute: () => Promise.resolve(base('SPF', 'PASS')) },
  { checkType: 'DMARC', execute: () => Promise.resolve(base('DMARC', 'PASS')) },
  { checkType: 'DKIM', execute: () => Promise.resolve(base('DKIM', 'PASS')) },
];

async function run(extra: DomainChecker[], timeoutMs?: number) {
  const persist = jest.fn().mockResolvedValue(true);
  const repo: ScannerRepositoryPort = { persistScanExecution: persist };
  const config = {
    get: jest.fn((k: string, d?: unknown) =>
      k === 'SCANNER_CHECKER_TIMEOUT_MS' && timeoutMs ? timeoutMs : d,
    ),
  } as unknown as ConfigService;
  const orchestrator = new ScanOrchestratorService(
    [...core, ...extra],
    new ScoringService(),
    new FindingGeneratorService(),
    repo,
    config,
  );
  const outcome = await orchestrator.runScan({
    scanId: 's',
    domain: 'example.com',
    domainId: null,
    expectedStartedAt: new Date(),
  });
  return {
    outcome,
    persisted: persist.mock.calls[0][0] as {
      checks: CheckerResult[];
      findings: unknown[];
    },
  };
}

describe('BIMI in the scan pipeline', () => {
  const infoBimi: DomainChecker = {
    checkType: 'BIMI',
    execute: () => Promise.resolve(base('BIMI', 'INFO', 'DELIVERY')),
  };

  it('adds the BIMI row but leaves score, grade, status and findings unchanged', async () => {
    const without = await run([]);
    const withBimi = await run([infoBimi]);
    expect(withBimi.outcome.scores.scoreTotal).toBe(
      without.outcome.scores.scoreTotal,
    );
    expect(withBimi.outcome.scores.grade).toBe(without.outcome.scores.grade);
    expect(withBimi.outcome.scores.finalScanStatus).toBe(
      without.outcome.scores.finalScanStatus,
    );
    expect(withBimi.outcome.scores.totalChecksCount).toBe(
      without.outcome.scores.totalChecksCount,
    );
    expect(withBimi.outcome.findingsCount).toBe(without.outcome.findingsCount);
    expect(withBimi.persisted.checks.some((c) => c.checkType === 'BIMI')).toBe(
      true,
    );
  });

  it('a BIMI checker that throws still yields INFO and a COMPLETE scan', async () => {
    const throwing: DomainChecker = {
      checkType: 'BIMI',
      execute: () => Promise.reject(new Error('boom')),
    };
    const { outcome, persisted } = await run([throwing]);
    const bimi = persisted.checks.find((c) => c.checkType === 'BIMI');
    expect(bimi).toMatchObject({ logicalStatus: 'INFO', errorReason: null });
    expect(outcome.scores.finalScanStatus).toBe('COMPLETE');
    expect(outcome.scores.errorCount).toBe(0);
    expect(outcome.scores.limitations).toEqual([]);
    expect(persisted.findings).toHaveLength(0);
  });

  it('a BIMI checker that hangs past the timeout still yields INFO and a COMPLETE scan', async () => {
    const hanging: DomainChecker = {
      checkType: 'BIMI',
      execute: () => new Promise<CheckerResult>(() => undefined),
    };
    const { outcome, persisted } = await run([hanging], 50);
    expect(
      persisted.checks.find((c) => c.checkType === 'BIMI')?.logicalStatus,
    ).toBe('INFO');
    expect(outcome.scores.finalScanStatus).toBe('COMPLETE');
  });

  it('control: the same hang on a scored checker WOULD be an ERROR (proves the guard is BIMI-specific)', async () => {
    const hanging: DomainChecker = {
      checkType: 'CAA',
      execute: () => new Promise<CheckerResult>(() => undefined),
    };
    const { persisted } = await run([hanging], 50);
    expect(
      persisted.checks.find((c) => c.checkType === 'CAA')?.logicalStatus,
    ).toBe('ERROR');
  });

  it('generates no findings and no monitoring snapshot entry for BIMI', () => {
    const bimi = {
      ...base('BIMI', 'INFO', 'DELIVERY'),
      evidence: { informational: true },
    };
    expect(new FindingGeneratorService().generate([bimi])).toEqual([]);
    const snapshot = new MonitoringChangeDetectorService().buildSnapshot(
      [bimi],
      null,
    );
    expect(Object.keys(snapshot)).not.toContain('BIMI');
  });
});
