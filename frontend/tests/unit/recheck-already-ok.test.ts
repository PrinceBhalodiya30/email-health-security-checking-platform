import {
  extractSavedRecheckState,
  getRecheckDisplayMeta,
} from '@/features/reports/components/scan-report-body';
import type { ScanRecheckHistoryItem } from '@/types/public-scan';

function historyItem(
  outcome: string,
  extra: Partial<ScanRecheckHistoryItem> = {},
): ScanRecheckHistoryItem {
  return {
    id: `h-${outcome}`,
    scanId: 's1',
    fixPlanStepId: null,
    checkType: 'SPF',
    resultKind: 'SINGLE_CHECK',
    selector: null,
    previousStatus: 'PASS',
    currentStatus: 'PASS',
    outcome,
    previousScore: 10,
    newScore: 10,
    scoreDelta: 0,
    newGrade: 'A',
    summary: 'ok',
    observedValue: 'v=spf1 -all',
    evidence: {},
    dnsRecords: [],
    checkedAt: '2026-12-11T10:00:00.000Z',
    ...extra,
  } as ScanRecheckHistoryItem;
}

describe('ALREADY_OK recheck outcome (report badge, banner, history)', () => {
  it('shows a distinct "Already OK" badge and "Already passing." banner in the pass colours', () => {
    const meta = getRecheckDisplayMeta('ALREADY_OK');
    expect(meta.badgeLabel).toBe('Already OK');
    expect(meta.bannerTitle).toBe('Already passing.');
    expect(meta.badgeClass).toContain('pass');
    // Must not read as a fix the customer made.
    expect(meta.bannerTitle).not.toMatch(/fixed/i);
    expect(meta.badgeLabel).not.toMatch(/^fixed$/i);
  });

  it('keeps FIXED, NOT_YET and UNKNOWN presentation unchanged', () => {
    expect(getRecheckDisplayMeta('FIXED').badgeLabel).toBe('Fixed');
    expect(getRecheckDisplayMeta('NOT_YET').badgeLabel).toBe('Not yet');
    expect(getRecheckDisplayMeta('UNKNOWN').badgeLabel).toBe('Unknown');
  });

  it('restores a saved ALREADY_OK result from history instead of degrading it to UNKNOWN', () => {
    const { latestChecks } = extractSavedRecheckState(
      [historyItem('ALREADY_OK')],
      'shop.example',
    );
    expect(latestChecks.SPF.outcome).toBe('ALREADY_OK');
  });

  it('keeps the newest entry per check and maps unrecognised outcomes to UNKNOWN', () => {
    const { latestChecks } = extractSavedRecheckState(
      [
        historyItem('ALREADY_OK', { id: 'new' }),
        historyItem('FIXED', { id: 'old' }),
        historyItem('SOMETHING_NEW', { id: 'x', checkType: 'DMARC' }),
      ],
      'shop.example',
    );
    expect(latestChecks.SPF.outcome).toBe('ALREADY_OK');
    expect(latestChecks.DMARC.outcome).toBe('UNKNOWN');
  });
});
