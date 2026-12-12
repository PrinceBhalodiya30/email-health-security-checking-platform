import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { BrandedReportView } from '@/features/pro/components/branded-report-view';
import { ApiError } from '@/lib/api/client';
import * as api from '@/features/pro/api/pro.api';

jest.mock('@/features/pro/api/pro.api');
const fetchPublicReport = api.fetchPublicReport as jest.MockedFunction<
  typeof api.fetchPublicReport
>;

function renderView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <BrandedReportView token="tok" />
    </QueryClientProvider>,
  );
}

const base: api.PublicBrandedReport = {
  branding: {
    companyName: 'Acme Agency',
    logoUrl: 'https://cdn.acme.com/logo.png',
    brandColor: '#112233',
    reportFooter: 'Prepared by Acme',
  },
  domain: 'shop.example',
  generatedAt: '2026-12-12T00:00:00Z',
  latest: {
    scannedAt: '2026-12-10T00:00:00Z',
    score: 82,
    grade: 'B',
    checks: [
      { type: 'SPF', status: 'PASS', summary: 'SPF valid' },
      { type: 'DKIM', status: 'NOT_ASSESSED', summary: 'No selector found' },
    ],
  },
  history: [
    { scannedAt: '2026-11-10T00:00:00Z', score: 70, grade: 'C' },
    { scannedAt: '2026-12-10T00:00:00Z', score: 82, grade: 'B' },
  ],
};

describe('BrandedReportView (4.5)', () => {
  it('renders branding, score, honest NOT_ASSESSED status and history', async () => {
    fetchPublicReport.mockResolvedValue(base);
    renderView();
    await waitFor(() => expect(screen.getByTestId('branded-report')).toBeInTheDocument());
    expect(screen.getByText('Acme Agency')).toBeInTheDocument();
    expect(screen.getByText(/shop\.example/)).toBeInTheDocument();
    expect(screen.getByText('Not assessed')).toBeInTheDocument();
    expect(screen.getByText('Pass')).toBeInTheDocument();
    expect(screen.getByText('Prepared by Acme')).toBeInTheDocument();
    expect(screen.getByText('Score history')).toBeInTheDocument();
    expect(screen.getByAltText('Acme Agency')).toHaveAttribute('src', 'https://cdn.acme.com/logo.png');
  });

  it('never renders a non-https logo', async () => {
    fetchPublicReport.mockResolvedValue({
      ...base,
      branding: { ...base.branding, logoUrl: 'javascript:alert(1)' },
    });
    renderView();
    await waitFor(() => expect(screen.getByTestId('branded-report')).toBeInTheDocument());
    expect(screen.queryByRole('img')).toBeNull();
  });

  it.each([404, 410])('shows the unavailable page for %s without leaking details', async (status) => {
    fetchPublicReport.mockRejectedValue(new ApiError(status, 'internal detail'));
    renderView();
    await waitFor(() => expect(screen.getByTestId('branded-report-unavailable')).toBeInTheDocument());
    expect(screen.queryByText(/internal detail/)).toBeNull();
  });
});
