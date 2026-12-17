import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { PublicScanReportView } from '@/features/reports/components/public-scan-report-view';
import { saveScanToken } from '@/lib/auth/scan-token-store';

jest.mock('next/navigation', () => ({
  useRouter: () => ({
    push: jest.fn(),
    replace: jest.fn(),
  }),
}));

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

describe('PublicScanReportView', () => {
  beforeEach(() => {
    window.sessionStorage.clear();
    global.fetch = jest.fn();
  });

  it('requires capability token and blocks report loading when missing', async () => {
    renderWithQuery(<PublicScanReportView scanId="scan-no-token" />);

    expect(
      await screen.findByText(/Report Access Token Required/i),
    ).toBeInTheDocument();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('fetches report with X-Scan-Token header and renders partial status, checks, and recommendations', async () => {
    saveScanToken('scan-ok-1', 'cap_token_xyz');

    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        scanId: 'scan-ok-1',
        domain: 'shop.example.com',
        status: 'PARTIAL',
        scores: {
          total: 84,
          delivery: 75,
          security: 96,
          grade: 'B',
          scoreExplanation: null,
        },
        rulesVersion: 'v1.0.0',
        checks: [
          {
            checkType: 'DMARC',
            category: 'SECURITY',
            status: 'PASS',
            score: 30,
            maxScore: 30,
            summary: 'DMARC enforcement is active.',
            observedValue: 'v=DMARC1; p=reject;',
            expectedCondition: 'Valid DMARC policy',
            recommendationCode: null,
            errorReason: null,
            evidenceSummary: null,
          },
          {
            checkType: 'DNSSEC',
            category: 'SECURITY',
            status: 'SKIPPED',
            score: null,
            maxScore: 10,
            summary: 'DoH resolver not configured',
            observedValue: null,
            expectedCondition: 'DNSSEC AD=true',
            recommendationCode: null,
            errorReason: 'DOH_DNSSEC_URL not configured',
            evidenceSummary: null,
          },
        ],
        findings: [],
        recommendations: [
          {
            title: 'Review and strengthen your SPF TXT record',
            affectedCheck: 'SPF',
            reason: 'SPF missing strict -all',
            observedEvidence: 'v=spf1 ~all',
            severity: 'MEDIUM',
            suggestedAction: 'Review all legitimate senders before changing.',
            expectedBenefit: 'Reduces spoofing.',
            limitationsOrPrerequisites: 'Inventory senders first.',
            assessmentRequired: false,
          },
        ],
        summary: {
          limitations: ['DNSSEC was not assessed (DoH not configured)'],
        },
        requestedAt: '2026-12-01T10:00:00Z',
        completedAt: '2026-12-01T10:00:05Z',
        expiresAt: '2026-12-04T10:00:05Z',
        notice: null,
      }),
    });

    renderWithQuery(<PublicScanReportView scanId="scan-ok-1" />);

    expect(await screen.findByText('shop.example.com')).toBeInTheDocument();
    expect(screen.getByText('84/100')).toBeInTheDocument();
    expect(screen.getByText('75/100')).toBeInTheDocument();
    expect(screen.getByText('96/100')).toBeInTheDocument();
    // Signed-out visitors see a compact plan overview with approved prices (from the API/defaults).
    expect(screen.getByRole('heading', { name: 'What you can do next' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create a free account to get started' })).toBeInTheDocument();
    expect(
      screen.getByText(/DNSSEC was not assessed/i),
    ).toBeInTheDocument();
    expect(
      screen.getAllByText(/Review and strengthen your SPF TXT record/i)[0],
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(global.fetch).toHaveBeenCalledWith(
        expect.stringContaining('/public/scans/scan-ok-1/report'),
        expect.objectContaining({
          headers: expect.objectContaining({
            'X-Scan-Token': 'cap_token_xyz',
          }),
        }),
      );
    });
  });
});
