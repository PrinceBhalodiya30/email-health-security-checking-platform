import { PublicScanReportView } from '../../public-scans/domain/public-scan.entity';
import {
  sanitiseFileNamePart,
  sanitisePdfText,
  ScanReportPdfService,
  toDisplayStatus,
} from './scan-report-pdf.service';

/** Pulls the text shown by uncompressed `[<hex> n <hex>] TJ` operators. */
function extractText(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const lines: string[] = [];
  for (const m of raw.matchAll(/\[([^\]]*)\]\s*TJ/g)) {
    let line = '';
    for (const h of m[1].matchAll(/<([0-9a-fA-F]+)>/g)) {
      line += Buffer.from(h[1], 'hex').toString('latin1');
    }
    lines.push(line);
  }
  return lines.join('\n');
}

function makeReport(
  overrides: Partial<PublicScanReportView> = {},
): PublicScanReportView {
  return {
    scanId: '11111111-1111-4111-8111-111111111111',
    domain: 'example.com',
    status: 'COMPLETE',
    scores: {
      total: 72,
      delivery: 80,
      security: 64,
      grade: 'C',
      scoreExplanation: 'Capped because DMARC is missing.',
    },
    rulesVersion: 'v1.1.1',
    checks: [
      {
        checkType: 'SPF',
        category: 'DELIVERY',
        status: 'PASS',
        score: 10,
        maxScore: 10,
        summary: 'SPF record found',
        observedValue: 'v=spf1 include:_spf.google.com ~all',
        expectedCondition: null,
        recommendationCode: null,
        errorReason: null,
        evidenceSummary: null,
      },
      {
        checkType: 'MTA_STS',
        category: 'SECURITY',
        status: 'NOT_ASSESSED',
        score: null,
        maxScore: null,
        summary: 'Could not be evaluated',
        observedValue: null,
        expectedCondition: null,
        recommendationCode: null,
        errorReason: 'Lookup timed out',
        evidenceSummary: null,
      },
      {
        checkType: 'DMARC',
        category: 'SECURITY',
        status: 'FAIL',
        score: 0,
        maxScore: 15,
        summary: 'No DMARC record',
        observedValue: null,
        expectedCondition: null,
        recommendationCode: 'ADD_DMARC',
        errorReason: null,
        evidenceSummary: null,
      },
      {
        checkType: 'DKIM',
        category: 'DELIVERY',
        status: 'WARN',
        score: 5,
        maxScore: 10,
        summary: 'Weak key',
        observedValue: null,
        expectedCondition: null,
        recommendationCode: null,
        errorReason: null,
        evidenceSummary: null,
      },
    ],
    findings: [
      {
        checkType: 'DMARC',
        severity: 'HIGH',
        title: 'DMARC record missing',
        detail: 'Spoofed mail is not blocked.',
      },
    ],
    recommendations: [
      {
        title: 'Publish a DMARC record',
        affectedCheck: 'DMARC',
        reason: 'No policy is published.',
        observedEvidence: null,
        severity: 'HIGH',
        suggestedAction: 'Add a TXT record at _dmarc.',
        expectedBenefit: 'Visibility',
        limitationsOrPrerequisites: 'SPF or DKIM must work first.',
        assessmentRequired: false,
      },
    ],
    summary: null,
    requestedAt: '2026-12-10T10:00:00.000Z',
    completedAt: '2026-12-10T10:01:00.000Z',
    expiresAt: null,
    notice: null,
    ...overrides,
  };
}

describe('ScanReportPdfService', () => {
  const service = new ScanReportPdfService();
  const now = new Date('2026-12-12T08:30:00.000Z');

  it('produces a PDF containing domain, scores, statuses and footer', async () => {
    const buf = await service.render(makeReport(), { now, compress: false });
    expect(buf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    expect(buf.subarray(-6).toString('latin1')).toContain('%%EOF');
    const text = extractText(buf);
    expect(text).toContain('example.com');
    expect(text).toContain('Overall: 72/100');
    expect(text).toContain('Grade: C');
    expect(text).toContain('Capped because DMARC is missing.');
    expect(text).toContain('DMARC record missing');
    expect(text).toContain('Publish a DMARC record');
    expect(text).toContain('Generated 2026-12-12T08:30:00Z (UTC)');
    expect(text).toContain('Page 1 of');
  });

  it('shows NOT_ASSESSED and WARNING distinctly and never as PASS', async () => {
    const report = makeReport({
      checks: makeReport().checks.filter((c) => c.checkType !== 'SPF'),
    });
    const text = extractText(
      await service.render(report, { now, compress: false }),
    );
    expect(text).toContain('NOT_ASSESSED');
    expect(text).toContain('WARNING');
    expect(text).toContain('FAIL');
    expect(text).toContain('0 PASS');
    expect(text).toContain('1 NOT_ASSESSED');
  });

  it('never maps unknown statuses to PASS', () => {
    expect(toDisplayStatus('SOMETHING_NEW')).toBe('NOT_ASSESSED');
    expect(toDisplayStatus('WARN')).toBe('WARNING');
    expect(toDisplayStatus('PASS')).toBe('PASS');
  });

  it('caps page count for hostile or huge input and still yields a PDF', async () => {
    const long = 'A'.repeat(5000);
    const report = makeReport({
      findings: Array.from({ length: 500 }, (_, i) => ({
        checkType: 'SPF',
        severity: 'LOW',
        title: `${i} ${long}`,
        detail: long,
      })),
    });
    const buf = await service.render(report, { now, compress: true });
    expect(buf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const pages = (buf.toString('latin1').match(/\/Type \/Page\b/g) ?? [])
      .length;
    expect(pages).toBeLessThanOrEqual(25);
    expect(buf.length).toBeLessThan(2_000_000);
  });

  it('sanitises control and non-encodable characters and truncates', () => {
    expect(sanitisePdfText('a\u0000b‮c\n\td', 50)).toBe('a b?c d');
    expect(sanitisePdfText('x'.repeat(20), 10)).toBe('xxxxxxx...');
    expect(sanitisePdfText(null, 10)).toBe('');
  });

  it('builds safe filenames', () => {
    const slug = sanitiseFileNamePart('Exa mple/../.com"\r\n');
    expect(slug).toMatch(/^[a-z0-9][a-z0-9.-]*[a-z0-9]$/);
    expect(slug).not.toContain('..');
    expect(service.buildFileName('Example.COM', now)).toBe(
      'domainpulse-example.com-2026-12-12.pdf',
    );
    expect(sanitiseFileNamePart('///')).toBe('report');
  });
});
