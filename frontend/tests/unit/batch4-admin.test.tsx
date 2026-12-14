import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AdminDmarcManagement } from '@/features/admin/components/admin-dmarc-management';
import { AdminDomainsManagement } from '@/features/admin/components/admin-domains-management';
import { AdminNotificationsManagement } from '@/features/admin/components/admin-notifications-management';
import { SystemHealthPanel } from '@/features/admin/components/system-health-panel';
import { TypedConfirmDialog } from '@/features/admin/components/typed-confirm-dialog';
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

afterEach(() => jest.clearAllMocks());

describe('TypedConfirmDialog', () => {
  it('stays disabled until a reason and the exact name are typed', () => {
    const onConfirm = jest.fn();
    render(
      <TypedConfirmDialog
        open
        title="Remove"
        description="d"
        confirmLabel="Remove domain"
        expectedText="shop.example.com"
        onCancel={jest.fn()}
        onConfirm={onConfirm}
      />,
    );
    const button = screen.getByRole('button', { name: 'Remove domain' });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: 'phishing report' } });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/type/i), { target: { value: 'other.com' } });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText(/type/i), { target: { value: 'SHOP.example.com' } });
    expect(button).toBeEnabled();
    fireEvent.click(button);
    expect(onConfirm).toHaveBeenCalledWith({
      reason: 'phishing report',
      typed: 'SHOP.example.com',
    });
  });
});

describe('AdminDomainsManagement', () => {
  it('lists domains and sends an audited DELETE with reason and typed name', async () => {
    apiMock.mockImplementation((path: string, opts?: { method?: string }) => {
      if (path.startsWith('/admin/domains?')) {
        return Promise.resolve({
          total: 1,
          items: [
            {
              id: 'd1',
              name: 'shop.example.com',
              verified: true,
              verificationStatus: 'VERIFIED',
              score: 80,
              grade: 'B',
              owner: { id: 'u1', email: 'owner@example.com' },
              monitoring: { active: true, status: 'ACTIVE', consecutiveFailures: 2, suspendedReason: null },
            },
          ],
        });
      }
      return Promise.resolve({ removed: true, method: opts?.method });
    });
    renderWithQuery(<AdminDomainsManagement />);
    const table = within(await screen.findByRole('table'));
    expect(await table.findByText('shop.example.com')).toBeInTheDocument();
    expect(table.getByText(/2 failures/)).toBeInTheDocument();

    fireEvent.click(table.getByRole('button', { name: 'Actions for shop.example.com' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove domain' }));
    fireEvent.change(screen.getByLabelText(/reason/i), { target: { value: 'abuse report' } });
    fireEvent.change(screen.getByLabelText(/type the domain/i), {
      target: { value: 'shop.example.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Remove domain' }));

    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/admin/domains/d1', {
        method: 'DELETE',
        body: { reason: 'abuse report', confirmDomain: 'shop.example.com' },
      }),
    );
  });
});

describe('AdminNotificationsManagement', () => {
  it('offers Retry only for FAILED deliveries and posts the retry', async () => {
    const row = (id: string, status: string) => ({
      id,
      channel: 'EMAIL',
      subject: `subject-${id}`,
      status,
      error: status === 'FAILED' ? 'smtp timeout' : null,
      createdAt: new Date().toISOString(),
      recipient: 'a@example.com',
      retryable: status === 'FAILED',
    });
    apiMock.mockImplementation((path: string) =>
      path.startsWith('/admin/notifications/logs?')
        ? Promise.resolve({
            total: 2,
            byStatus: { FAILED: 1, SENT: 1 },
            items: [row('n1', 'FAILED'), row('n2', 'SENT')],
          })
        : Promise.resolve({ status: 'QUEUED' }),
    );
    renderWithQuery(<AdminNotificationsManagement />);
    await screen.findByText('subject-n1');
    const retryButtons = screen.getAllByRole('button', { name: 'Retry' });
    expect(retryButtons).toHaveLength(1);
    fireEvent.click(retryButtons[0]);
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/admin/notifications/logs/n1/retry', {
        method: 'POST',
      }),
    );
    expect(await screen.findByText(/re-queued/i)).toBeInTheDocument();
  });
});

describe('AdminDmarcManagement', () => {
  it('shows failure statistics and retries a failed import', async () => {
    apiMock.mockImplementation((path: string) => {
      if (path.startsWith('/admin/dmarc/stats')) {
        return Promise.resolve({
          failedImports: 3,
          duplicateImports: 1,
          stuckImports: 0,
          parsedReports: 10,
          failuresByErrorCode: [{ errorCode: 'INVALID_REPORT', count: 3 }],
          storage: { importCount: 4, totalBytes: 2048, oldestReceivedAt: null, expiringWithin7Days: 0 },
        });
      }
      if (path.startsWith('/admin/dmarc/imports?')) {
        return Promise.resolve({
          total: 1,
          items: [
            {
              id: 'i1',
              fileName: 'report.xml',
              sizeBytes: 100,
              status: 'FAILED',
              errorCode: 'INVALID_REPORT',
              errorDetail: null,
              receivedAt: new Date().toISOString(),
              domain: { id: 'd1', name: 'shop.example.com' },
              retryable: true,
            },
          ],
        });
      }
      return Promise.resolve({ enqueued: true });
    });
    renderWithQuery(<AdminDmarcManagement />);
    expect(await screen.findByText('INVALID_REPORT: 3')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/admin/dmarc/imports/i1/retry', { method: 'POST' }),
    );
  });
});

describe('SystemHealthPanel', () => {
  it('shows workers, schedulers, email status and problems honestly', async () => {
    apiMock.mockImplementation((path: string) =>
      path === '/admin/system/health'
        ? Promise.resolve({
            status: 'DEGRADED',
            problems: ['No live worker heartbeat.'],
            redis: { connected: true, latencyMs: 3 },
            workers: {
              alive: 0,
              total: 1,
              items: [
                { id: 'w', hostname: 'host-a', pid: 7, ageSeconds: 300, uptimeSeconds: 4000, version: '1', alive: false },
              ],
            },
            schedulers: [
              { queueName: 'monitoring', id: 's', name: 'tick', everyMs: 60000, pattern: null, nextRunAt: null },
            ],
            email: { provider: 'unconfigured', configured: false, detail: 'No email provider is configured.' },
          })
        : Promise.resolve({ scans24h: { avgDurationSeconds: 4.2, p95DurationSeconds: 9, byStatus: {} } }),
    );
    renderWithQuery(<SystemHealthPanel autoRefresh={false} />);
    expect(await screen.findByText('DEGRADED')).toBeInTheDocument();
    expect(screen.getByText('No live worker heartbeat.')).toBeInTheDocument();
    expect(screen.getByText('STALE')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Next run' })).toBeInTheDocument();
    expect(screen.getByText('tick')).toBeInTheDocument();
    expect(screen.getByText('Every 1 min')).toBeInTheDocument();
    expect(screen.getByText(/NOT configured/)).toBeInTheDocument();
  });
});

describe('Admin users: suspension', () => {
  it('shows the Suspended badge and a Reactivate action that posts to the API', async () => {
    const { AdminUsersManagement } = await import(
      '@/features/admin/components/admin-users-management'
    );
    const me = {
      id: 'admin-1',
      email: 'admin@example.com',
      name: 'Admin',
      companyName: null,
      platformRole: 'ADMIN' as const,
      emailVerifiedAt: '2026-12-01T10:00:00Z',
    };
    const base = {
      email: 'seller@example.com',
      name: 'Seller',
      companyName: null,
      role: 'USER',
      emailVerifiedAt: null,
      lastLoginAt: null,
      createdAt: '2026-12-01T10:00:00Z',
    };
    apiMock.mockImplementation((path: string, opts?: { method?: string }) => {
      if (path.startsWith('/admin/users?')) {
        return Promise.resolve({
          total: 1,
          page: 1,
          limit: 20,
          items: [{ ...base, id: 'u2', domainCount: 0, status: 'SUSPENDED' }],
        });
      }
      if (path === '/admin/users/u2') {
        return Promise.resolve({
          ...base,
          id: 'u2',
          status: 'SUSPENDED',
          suspendedReason: 'abuse report',
          domains: [],
          activeSessions: [],
          recentActivity: [],
        });
      }
      return Promise.resolve({ method: opts?.method });
    });
    renderWithQuery(<AdminUsersManagement currentUser={me} />);
    const table = within(await screen.findByRole('table'));
    expect(await table.findByText('Suspended')).toBeInTheDocument();
    fireEvent.click(await table.findByRole('button', { name: 'Inspect' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Reactivate' }));
    await waitFor(() =>
      expect(apiMock).toHaveBeenCalledWith('/admin/users/u2/reactivate', {
        method: 'POST',
        body: {},
      }),
    );
  });
});
