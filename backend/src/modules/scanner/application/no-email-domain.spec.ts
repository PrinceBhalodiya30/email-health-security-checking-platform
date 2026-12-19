import { ScanOrchestratorService } from './scan-orchestrator.service';
import type { CheckerResult } from '../domain/scanner.types';

type Rules = {
  applyIntentionalNoEmailDomainRules(r: CheckerResult[]): CheckerResult[];
};

function result(
  checkType: string,
  logicalStatus: string,
  evidence: Record<string, unknown>,
): CheckerResult {
  return {
    checkType,
    logicalStatus,
    severity: 'MEDIUM',
    evidence,
    recommendationCode: 'X',
    explanation: '',
  } as unknown as CheckerResult;
}

describe('intentional no-email domain scoring', () => {
  const rules = Object.create(
    ScanOrchestratorService.prototype,
  ) as unknown as Rules;
  const lockedDown = [
    result('SPF', 'PASS', { allQualifier: '-' }),
    result('DMARC', 'PASS', { policy: 'reject' }),
  ];

  it('treats null MX + no DKIM as PASS when SPF -all and DMARC reject', () => {
    const out = rules.applyIntentionalNoEmailDomainRules([
      result('MX', 'WARNING', { nullMx: true }),
      result('DKIM', 'WARNING', { foundSelectors: [] }),
      ...lockedDown,
    ]);
    expect(out.find((r) => r.checkType === 'MX')?.logicalStatus).toBe('PASS');
    expect(out.find((r) => r.checkType === 'DKIM')?.logicalStatus).toBe('PASS');
  });

  it('does not relax anything when the domain is not fully locked down', () => {
    const out = rules.applyIntentionalNoEmailDomainRules([
      result('MX', 'WARNING', { nullMx: true }),
      result('DKIM', 'WARNING', { foundSelectors: [] }),
      result('SPF', 'PASS', { allQualifier: '~' }),
      result('DMARC', 'PASS', { policy: 'reject' }),
    ]);
    expect(out.find((r) => r.checkType === 'DKIM')?.logicalStatus).toBe(
      'WARNING',
    );
  });
});
