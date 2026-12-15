import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { PublicTrustView } from '@/features/trust-badge/public-trust-view';
import { TrustBadgePanel } from '@/features/trust-badge/trust-badge-panel';
import type { TrustBadgeState } from '@/features/trust-badge/use-trust-badges';

const apiRequest = jest.fn();
let canEdit = true;

jest.mock('@/lib/api/client', () => ({
  ...jest.requireActual('@/lib/api/client'),
  apiRequest: (...args: unknown[]) => apiRequest(...args),
}));
jest.mock('@/features/workspaces/use-active-workspace', () => ({
  useActiveWorkspace: () => ({ canEdit }),
}));

const ID = 'AbCdEfGhIjKlMnOpQrStUvWx';

function state(overrides: Partial<TrustBadgeState> = {}): TrustBadgeState {
  return {
    domainId: 'd1',
    domain: 'shop.example',
    eligible: true,
    ineligibleReason: null,
    enabled: false,
    publicId: null,
    imageUrl: null,
    landingUrl: null,
    embedHtml: null,
    preview: { freshness: 'current', grade: 'A', score: 93, scannedAt: '2026-12-10T10:00:00.000Z' },
    policy: { currentMaxDays: 30, agingMaxDays: 90 },
    ...overrides,
  };
}

function wrap(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  apiRequest.mockReset();
  canEdit = true;
});

describe('TrustBadgePanel', () => {
  it('enables a badge and then shows embed code, preview and Shopify steps', async () => {
    const enabled = state({
      enabled: true,
      publicId: ID,
      imageUrl: `https://api.example/api/public/badges/${ID}/badge.svg`,
      landingUrl: `https://app.example/trust/${ID}`,
      embedHtml: `<a href="https://app.example/trust/${ID}"><img src="x"></a>`,
    });
    apiRequest.mockImplementation((path: string, opts?: { method?: string }) =>
      Promise.resolve(opts?.method === 'PUT' ? enabled : [state()]),
    );
    wrap(<TrustBadgePanel />);
    fireEvent.click(await screen.findByRole('button', { name: /enable badge/i }));
    expect(await screen.findByLabelText(/html embed code/i)).toHaveValue(enabled.embedHtml);
    expect(apiRequest).toHaveBeenCalledWith('/domains/d1/trust-badge', { method: 'PUT', body: { enabled: true } });
    expect(screen.getByText(/footer of your shopify|add it to your Shopify footer/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /disable badge/i })).toBeInTheDocument();
  });

  it('blocks unverified domains and viewers', async () => {
    apiRequest.mockResolvedValue([state({ eligible: false, ineligibleReason: 'Verify ownership of this domain to publish a badge.' })]);
    wrap(<TrustBadgePanel />);
    expect(await screen.findByRole('button', { name: /enable badge/i })).toBeDisabled();
    expect(screen.getByText(/Verify ownership/i)).toBeInTheDocument();
  });

  it('disables changes for viewer roles', async () => {
    canEdit = false;
    apiRequest.mockResolvedValue([state()]);
    wrap(<TrustBadgePanel />);
    expect(await screen.findByRole('button', { name: /enable badge/i })).toBeDisabled();
    expect(screen.getByText(/can view badges but not change them/i)).toBeInTheDocument();
  });

  it('explains aging and expired badges', async () => {
    apiRequest.mockResolvedValue([
      state({
        enabled: true,
        publicId: ID,
        imageUrl: 'https://api.example/b.svg',
        landingUrl: 'https://app.example/trust/x',
        embedHtml: '<a></a>',
        preview: { freshness: 'expired', grade: null, score: null, scannedAt: '2026-08-01T00:00:00.000Z' },
      }),
    ]);
    wrap(<TrustBadgePanel />);
    expect(await screen.findByText(/last successful scan is over 90 days old/i)).toBeInTheDocument();
  });

  it('shows an empty state without domains', async () => {
    apiRequest.mockResolvedValue([]);
    wrap(<TrustBadgePanel />);
    expect(await screen.findByText(/No domains yet/i)).toBeInTheDocument();
  });
});

describe('PublicTrustView', () => {
  const okJson = (body: unknown, status = 200) =>
    Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });

  it('shows domain, grade, score and scan date from the public endpoint without credentials', async () => {
    const fetchMock = jest.fn().mockReturnValue(
      okJson({ domain: 'shop.example', grade: 'A', score: 93, scannedAt: '2026-12-10T10:00:00.000Z', freshness: 'current', ageDays: 5 }),
    );
    (global as unknown as { fetch: unknown }).fetch = fetchMock;
    wrap(<PublicTrustView badgeId={ID} />);
    expect(await screen.findByTestId('badge-result')).toHaveTextContent('shop.example');
    expect(screen.getByText('93/100')).toBeInTheDocument();
    expect(screen.getByText('2026-12-10')).toBeInTheDocument();
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: 'omit' });
  });

  it('says a stale badge is outdated and hides the grade when expired', async () => {
    (global as unknown as { fetch: unknown }).fetch = jest.fn().mockReturnValue(
      okJson({ domain: 'shop.example', grade: null, score: null, scannedAt: '2026-08-01T00:00:00.000Z', freshness: 'expired', ageDays: 136 }),
    );
    wrap(<PublicTrustView badgeId={ID} />);
    expect(await screen.findByText(/no longer shown/i)).toBeInTheDocument();
    expect(screen.queryByText(/\/100/)).not.toBeInTheDocument();
  });

  it('treats 404 and malformed ids identically and never calls the API for malformed ids', async () => {
    const fetchMock = jest.fn().mockReturnValue(okJson({}, 404));
    (global as unknown as { fetch: unknown }).fetch = fetchMock;
    const first = wrap(<PublicTrustView badgeId={ID} />);
    expect(await screen.findByTestId('badge-unavailable')).toBeInTheDocument();
    const text404 = screen.getByTestId('badge-unavailable').textContent;
    first.unmount();
    fetchMock.mockClear();
    wrap(<PublicTrustView badgeId="bad id" />);
    await waitFor(() => expect(screen.getByTestId('badge-unavailable').textContent).toBe(text404));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
