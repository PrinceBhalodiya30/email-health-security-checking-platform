import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AdminUsersManagement } from '@/features/admin/components/admin-users-management';
import { AuthUser } from '@/features/auth/use-auth';

const CURRENT_ADMIN: AuthUser = {
  id: 'admin-1',
  email: 'admin@example.com',
  name: 'Admin',
  companyName: null,
  platformRole: 'ADMIN',
  emailVerifiedAt: '2026-12-01T10:00:00Z',
};

function renderWithQuery(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
}

describe('AdminUsersManagement detail states & verification badge', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('shows Verified/Unverified badges and handles user detail error + retry', async () => {
    let detailCalls = 0;
    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/admin/users?')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            items: [
              {
                id: 'user-2',
                email: 'seller@example.com',
                name: 'Seller',
                companyName: null,
                role: 'USER',
                emailVerifiedAt: null,
                lastLoginAt: null,
                createdAt: '2026-12-01T10:00:00Z',
                domainCount: 1,
              },
            ],
            total: 1,
          }),
        } as Response;
      }

      if (url.includes('/admin/users/user-2')) {
        detailCalls += 1;
        if (detailCalls === 1) {
          return {
            ok: false,
            status: 500,
            json: async () => ({ message: 'Database unavailable' }),
          } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            id: 'user-2',
            email: 'seller@example.com',
            name: 'Seller',
            companyName: null,
            role: 'USER',
            emailVerifiedAt: null,
            lastLoginAt: null,
            createdAt: '2026-12-01T10:00:00Z',
            domains: [
              {
                id: 'dom-2',
                name: 'acmeshop.com',
                verifiedAt: '2026-12-01T10:00:00Z',
                currentScore: 92,
                currentGrade: 'A',
              },
            ],
            activeSessions: [],
          }),
        } as Response;
      }

      return { ok: false, status: 404, json: async () => ({}) } as Response;
    });

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fetchMock,
    });

    renderWithQuery(<AdminUsersManagement currentUser={CURRENT_ADMIN} />);

    const table = within(await screen.findByRole('table'));
    expect(await table.findByText('seller@example.com')).toBeInTheDocument();
    expect(table.getByText('Unverified')).toBeInTheDocument();

    fireEvent.click(table.getByRole('button', { name: 'Inspect' }));

    expect(
      await screen.findByText('Unable to load user details'),
    ).toBeInTheDocument();
    expect(screen.getByText('Database unavailable')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => {
      expect(screen.getByText('acmeshop.com')).toBeInTheDocument();
    });
    expect(detailCalls).toBe(2);
  });
});
