import type { CompletionReport } from '../domain/completion-report';
import { DoneForYouHandoverPdfService } from './done-for-you-handover-pdf.service';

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

const report = (over: Partial<CompletionReport> = {}): CompletionReport => ({
  generatedAt: '2026-12-20T10:00:00.000Z',
  domain: 'shop.example',
  before: { scanId: 'b', score: 40, grade: 'D', completedAt: null },
  after: { scanId: 'a', score: 90, grade: 'A', completedAt: null },
  scoreChange: 50,
  agreedFixes: ['Publish SPF'],
  fixPlanSteps: ['Enable DKIM'],
  teamNotes: 'All done.',
  summary: 'Work complete.',
  dnsEvidence: {
    note: 'Compares the DNS records seen by the two scans.',
    truncated: false,
    changes: [
      {
        name: 'shop.example',
        type: 'TXT',
        change: 'CHANGED',
        before: ['v=spf1 -all'],
        after: ['v=spf1 include:_spf.google.com -all'],
      },
    ],
  },
  outstanding: {
    truncated: false,
    items: [
      { checkType: 'MTA_STS', status: 'NOT_ASSESSED', summary: 'not run' },
      { checkType: 'DMARC', status: 'WARNING', summary: 'p=none' },
    ],
  },
  platformEvidence: [
    { platform: 'KLAVIYO', note: 'DKIM verified', recordedAt: 't' },
    { platform: 'SHOPIFY', note: null, recordedAt: null },
  ],
  ...over,
});

describe('DoneForYouHandoverPdfService', () => {
  const service = new DoneForYouHandoverPdfService();

  it('renders a PDF with the frozen evidence', async () => {
    const buf = await service.render(report(), { compress: false });
    expect(buf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const text = extractText(buf);
    expect(text).toContain('shop.example');
    expect(text).toContain('DKIM verified');
    expect(text).toContain('No evidence recorded by our team.');
    expect(text).toContain('CHANGED');
    expect(text).toContain('[NOT_ASSESSED] MTA_STS');
    expect(text).toContain('does not include ongoing monitoring');
  });

  it('is honest about evidence missing from older reports', async () => {
    const text = extractText(
      await service.render(
        report({
          dnsEvidence: undefined,
          outstanding: undefined,
          platformEvidence: undefined,
        }),
        { compress: false },
      ),
    );
    expect(text).toContain('A DNS comparison was not recorded');
    expect(text).toContain('Outstanding items were not recorded');
    expect(text).toContain('Platform evidence was not recorded');
    expect(text).not.toContain('recorded no warnings');
  });

  it('survives hostile text and an oversized report', async () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      name: `h${i}.example`,
      type: 'TXT',
      change: 'ADDED' as const,
      before: [],
      after: ['\u0000\u202e<script>' + 'x'.repeat(400)],
    }));
    const buf = await service.render(
      report({
        domain: 'sh\u0000op.example',
        teamNotes: 'n'.repeat(5000),
        dnsEvidence: { note: 'n', truncated: false, changes: many },
      }),
      { compress: false },
    );
    expect(buf.subarray(-6).toString('latin1')).toContain('%%EOF');
    const pages = buf.toString('latin1').match(/\/Type \/Page\b/g) ?? [];
    expect(pages.length).toBeLessThanOrEqual(12);
  });

  it('builds a safe file name', () => {
    expect(
      service.buildFileName('Shop.Example/../x', new Date('2026-12-20')),
    ).toBe('handover-shop.example-.-x-2026-12-20.pdf');
  });
});
