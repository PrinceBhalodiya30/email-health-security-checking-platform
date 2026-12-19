import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { PublicPlanSummary } from '@/features/reports/components/public-plan-summary';
import { SharedReportView } from '@/features/reports/components/shared-report-view';

const mockPricing = {
  current: {
    pricing: {
      currency: 'GBP',
      free: { maxSavedDomains: 25 },
      protect: { unitAmountMinor: 900, interval: 'month', maxDomains: 25, available: true },
      doneForYou: { amountMinor: 14900, available: true },
      mode: 'test',
    },
    loaded: true,
    isError: false,
  } as Record<string, unknown>,
};

jest.mock('@/features/billing/api/pricing.api', () => ({
  usePricing: () => mockPricing.current,
}));
jest.mock('@/lib/api/client', () => ({
  ApiError: class ApiError extends Error {
    statusCode = 0;
  },
  apiRequest: () =>
    Promise.resolve({
      scanId: 's1',
      domain: 'shop.example',
      status: 'COMPLETE',
      scores: { total: 70, delivery: 70, security: 70, grade: 'C', scoreExplanation: null },
      checks: [],
      findings: [],
      recommendations: [],
      summary: { limitations: [] },
      requestedAt: '2026-12-01T10:00:00Z',
      completedAt: '2026-12-01T10:00:05Z',
      expiresAt: null,
      notice: null,
    }),
}));

function wrap(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe('PublicPlanSummary (signed-out)', () => {
  it('shows all three plans with API prices and the monitoring-not-repair distinction', () => {
    wrap(<PublicPlanSummary />);
    expect(screen.getByText('£0')).toBeInTheDocument();
    expect(screen.getByText('£149')).toBeInTheDocument();
    expect(screen.getByText('£9')).toBeInTheDocument();
    expect(screen.getByText(/one-time, per domain/)).toBeInTheDocument();
    expect(screen.getByText(/per protected domain, per month/)).toBeInTheDocument();
    expect(screen.getByText(/does not fix existing issues/)).toBeInTheDocument();
    expect(screen.getByText(/Up to 25 protected domains per workspace/)).toBeInTheDocument();
  });

  it('does not show a price when pricing failed to load', () => {
    mockPricing.current = { ...mockPricing.current, loaded: false, isError: true };
    wrap(<PublicPlanSummary />);
    expect(screen.getAllByText('Price unavailable')).toHaveLength(2);
    expect(screen.queryByText('£149')).toBeNull();
    mockPricing.current = { ...mockPricing.current, loaded: true, isError: false };
  });
});

describe('SharedReportView (signed-out)', () => {
  it('shows the plan overview and a link to scan your own domain, without account actions', async () => {
    wrap(<SharedReportView token="tok.sig" />);
    expect(await screen.findByRole('heading', { name: 'What you can do next' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Scan your own domain for free' })).toHaveAttribute('href', '/');
    expect(screen.queryByRole('button', { name: /Create a free account/ })).toBeNull();
  });
});
