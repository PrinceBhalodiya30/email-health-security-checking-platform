import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { BimiReadinessCard } from '@/features/reports/components/report/bimi-readiness-card';
import { PublicScanReportView } from '@/features/reports/components/public-scan-report-view';
import { saveScanToken } from '@/lib/auth/scan-token-store';
import type { PublicScanCheck } from '@/types/public-scan';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));

const bimiCheck = (evidence: Record<string, unknown> | null): PublicScanCheck => ({
  checkType: 'BIMI',
  category: 'DELIVERY',
  status: 'INFO',
  score: null,
  maxScore: 0,
  summary: 'x',
  observedValue: null,
  expectedCondition: null,
  recommendationCode: null,
  errorReason: null,
  includedInScore: false,
  evidenceSummary: evidence,
});

const EVIDENCE = {
  informational: true,
  readiness: 'issues_found',
  record: { logoUrl: 'https://cdn.shop.example/logo.svg', authorityUrl: null, declined: false },
  subChecks: [
    { id: 'record', label: 'BIMI DNS record', status: 'PASS', detail: 'A BIMI record is published.' },
    { id: 'logo_format', label: 'Logo format', status: 'PASS', detail: 'No structural problems found. Basic structural checks only. Full SVG Tiny-PS compliance was NOT validated.' },
    { id: 'certificate_present', label: 'Logo certificate (VMC/CMC)', status: 'WARNING', detail: 'No certificate is published.' },
    { id: 'certificate_trust', label: 'Certificate trust chain', status: 'NOT_ASSESSED', detail: 'The certificate chain was NOT validated.' },
    { id: 'dmarc', label: 'DMARC policy eligibility', status: 'FAIL', detail: 'DMARC is in monitoring mode (p=none).' },
  ],
  limitations: ['The certificate chain is not validated against Mark Verifying Authority roots.'],
};

describe('BimiReadinessCard', () => {
  it('shows each sub-check with a text status, and says it does not affect the score', () => {
    render(<BimiReadinessCard check={bimiCheck(EVIDENCE)} />);
    const card = screen.getByTestId('bimi-readiness-card');
    expect(within(card).getByText('Informational')).toBeInTheDocument();
    expect(within(card).getByText(/does not affect your score or grade/i)).toBeInTheDocument();
    expect(within(card).getAllByText('Pass').length).toBe(2);
    expect(within(card).getByText('Attention')).toBeInTheDocument();
    expect(within(card).getByText('Issue')).toBeInTheDocument();
    expect(within(card).getByText('Not assessed')).toBeInTheDocument();
    expect(within(card).getAllByText(/NOT validated/)).toHaveLength(2);
    expect(within(card).getByText(/some items need attention/i)).toBeInTheDocument();
  });

  it('shows the logo URL as text only and never loads it as an image', () => {
    const { container } = render(<BimiReadinessCard check={bimiCheck(EVIDENCE)} />);
    expect(screen.getByText('https://cdn.shop.example/logo.svg')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });

  it('renders nothing for scans without BIMI and tolerates malformed evidence', () => {
    const { container, rerender } = render(<BimiReadinessCard check={undefined} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<BimiReadinessCard check={bimiCheck({ subChecks: 'nope', readiness: 5 })} />);
    expect(screen.getByTestId('bimi-readiness-card')).toBeInTheDocument();
    rerender(<BimiReadinessCard check={bimiCheck(null)} />);
    expect(screen.getByTestId('bimi-readiness-card')).toBeInTheDocument();
  });
});

describe('BIMI inside the full report', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    global.fetch = jest.fn();
  });

  const report = (checks: PublicScanCheck[]) => ({
    scanId: 'scan-b',
    domain: 'shop.example.com',
    status: 'COMPLETE',
    scores: { total: 84, delivery: 75, security: 96, grade: 'B', scoreExplanation: null },
    rulesVersion: 'v1.2.0',
    checks,
    findings: [],
    recommendations: [],
    summary: { limitations: [], assessedCount: 1, totalChecksCount: 1 },
    requestedAt: '2026-12-01T10:00:00Z',
    completedAt: '2026-12-01T10:00:05Z',
    expiresAt: '2026-12-04T10:00:05Z',
    notice: null,
  });
  const dmarc: PublicScanCheck = {
    checkType: 'DMARC', category: 'SECURITY', status: 'PASS', score: 20, maxScore: 20, summary: 'ok',
    observedValue: null, expectedCondition: null, recommendationCode: null, errorReason: null, evidenceSummary: null,
  };

  function view() {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={client}>
        <PublicScanReportView scanId="scan-b" />
      </QueryClientProvider>,
    );
  }

  it('renders the BIMI card separately and keeps it out of the scored check tabs', async () => {
    saveScanToken('scan-b', 'tok');
    (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: true, json: async () => report([dmarc, bimiCheck(EVIDENCE)]) });
    view();
    expect(await screen.findByTestId('bimi-readiness-card')).toBeInTheDocument();
    // Only the one scored check appears in the tab counts (BIMI is not counted).
    expect(screen.getByText('All (1)')).toBeInTheDocument();
    expect(screen.getByText('Passed (1)')).toBeInTheDocument();
    expect(screen.getByText('Needs attention (0)')).toBeInTheDocument();
  });

  it('old scans without BIMI render exactly as before', async () => {
    saveScanToken('scan-b', 'tok');
    (global.fetch as jest.Mock).mockResolvedValueOnce({ ok: true, json: async () => report([dmarc]) });
    view();
    expect(await screen.findByText('All (1)')).toBeInTheDocument();
    expect(screen.queryByTestId('bimi-readiness-card')).toBeNull();
  });
});
