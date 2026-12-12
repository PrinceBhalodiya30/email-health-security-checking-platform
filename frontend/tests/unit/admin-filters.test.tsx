import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AdminDmarcManagement } from '@/features/admin/components/admin-dmarc-management';
import {
  AdminNotificationsManagement,
  toRangeBound,
} from '@/features/admin/components/admin-notifications-management';
import { apiRequest } from '@/lib/api/client';

jest.mock('@/lib/api/client', () => ({
  apiRequest: jest.fn(),
  ApiError: class ApiError extends Error {},
}));

const apiMock = apiRequest as jest.Mock;

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

/** The most recent list request, parsed. */
function lastListParams(prefix: string): URLSearchParams {
  const calls = apiMock.mock.calls
    .map((c) => c[0] as string)
    .filter((p) => p.startsWith(prefix));
  const last = calls[calls.length - 1];
  return new URLSearchParams(last.split('?')[1]);
}

afterEach(() => jest.clearAllMocks());

describe('toRangeBound', () => {
  it('builds inclusive UTC bounds and rejects malformed dates', () => {
    expect(toRangeBound('2026-12-01', false)).toBe('2026-12-01T00:00:00.000Z');
    expect(toRangeBound('2026-12-01', true)).toBe('2026-12-01T23:59:59.999Z');
    expect(toRangeBound('', false)).toBeNull();
    expect(toRangeBound('01/12/2026', true)).toBeNull();
  });
});

describe('AdminNotificationsManagement filters', () => {
  beforeEach(() => {
    apiMock.mockResolvedValue({ total: 0, byStatus: {}, items: [] });
  });

  it('sends search and date range to the API, then clears them', async () => {
    renderWithQuery(<AdminNotificationsManagement />);
    await screen.findByText('No deliveries match these filters.');

    fireEvent.change(screen.getByLabelText(/search subject or recipient/i), {
      target: { value: ' buyer@example.com ' },
    });
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-12-10' } });

    await waitFor(() => {
      const p = lastListParams('/admin/notifications/logs?');
      expect(p.get('search')).toBe('buyer@example.com');
      expect(p.get('from')).toBe('2026-12-01T00:00:00.000Z');
      expect(p.get('to')).toBe('2026-12-10T23:59:59.999Z');
      expect(p.get('page')).toBe('1');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => {
      const p = lastListParams('/admin/notifications/logs?');
      expect(p.has('search')).toBe(false);
      expect(p.has('from')).toBe(false);
      expect(p.has('to')).toBe(false);
    });
    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
  });
});

describe('AdminDmarcManagement filters', () => {
  beforeEach(() => {
    apiMock.mockImplementation((path: string) =>
      path.startsWith('/admin/dmarc/stats')
        ? Promise.resolve({
            failedImports: 0,
            duplicateImports: 0,
            stuckImports: 0,
            parsedReports: 0,
            failuresByErrorCode: [],
            storage: {
              importCount: 0,
              totalBytes: 0,
              oldestReceivedAt: null,
              expiringWithin7Days: 0,
            },
          })
        : Promise.resolve({ total: 0, items: [] }),
    );
  });

  it('sends search, a normalised error code and the date range', async () => {
    renderWithQuery(<AdminDmarcManagement />);
    await screen.findByText('No imports match these filters.');

    fireEvent.change(screen.getByLabelText(/search file name or domain/i), {
      target: { value: 'shop.example.com' },
    });
    fireEvent.change(screen.getByLabelText('Error code'), {
      target: { value: 'invalid_report' },
    });
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-12-01' } });

    await waitFor(() => {
      const p = lastListParams('/admin/dmarc/imports?');
      expect(p.get('search')).toBe('shop.example.com');
      expect(p.get('errorCode')).toBe('INVALID_REPORT');
      expect(p.get('from')).toBe('2026-12-01T00:00:00.000Z');
    });
  });

  it('does not send an error code the API would reject', async () => {
    renderWithQuery(<AdminDmarcManagement />);
    await screen.findByText('No imports match these filters.');

    fireEvent.change(screen.getByLabelText('Error code'), { target: { value: 'bad code!' } });
    fireEvent.change(screen.getByLabelText(/search file name or domain/i), {
      target: { value: 'x' },
    });

    await waitFor(() => {
      const p = lastListParams('/admin/dmarc/imports?');
      expect(p.get('search')).toBe('x');
      expect(p.has('errorCode')).toBe(false);
    });
  });
});
