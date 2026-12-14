import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import ClientsPage from '@/app/(dashboard)/dashboard/clients/page';
import { apiRequest } from '@/lib/api/client';

jest.mock('@/lib/api/client', () => ({ apiRequest: jest.fn() }));
jest.mock('@/features/auth/current-user', () => ({
  useCurrentUser: () => ({ id: 'user-1' }),
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

const request = apiRequest as jest.Mock;

function setup(roleOfAcme: 'OWNER' | 'ADMIN') {
  request.mockReset();
  request.mockImplementation((path: string, init?: { method?: string }) => {
    if (path === '/workspaces' && !init?.method) {
      return Promise.resolve({
        activeWorkspaceId: 'ws-personal',
        workspaces: [
          { id: 'ws-personal', name: 'Me', workspaceType: 'PERSONAL', role: 'OWNER', isActive: true },
          { id: 'ws-acme', name: 'Acme', workspaceType: 'CLIENT', role: roleOfAcme, isActive: false },
        ],
      });
    }
    if (path.endsWith('/overview')) {
      return Promise.resolve({
        domains: [],
        domainCount: 0,
        averageHealthScore: null,
        urgentFixes: 0,
        unreadAlerts: 0,
      });
    }
    return Promise.resolve({ deleted: true, workspaceId: 'ws-acme' });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const spy = jest.spyOn(client, 'invalidateQueries');
  render(
    <QueryClientProvider client={client}>
      <ClientsPage />
    </QueryClientProvider>,
  );
  return { spy };
}

describe('Clients page: delete client', () => {
  it('shows Delete only to the workspace OWNER', async () => {
    setup('ADMIN');
    await screen.findByText('Acme');
    expect(screen.queryByRole('button', { name: /Delete client Acme/ })).toBeNull();
  });

  it('asks for confirmation, then deletes and refetches everything', async () => {
    const { spy } = setup('OWNER');
    fireEvent.click(await screen.findByRole('button', { name: 'Delete client Acme' }));
    expect(request).not.toHaveBeenCalledWith('/workspaces/ws-acme', { method: 'DELETE' });

    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete client' }));

    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('/workspaces/ws-acme', { method: 'DELETE' }),
    );
    await waitFor(() => expect(spy).toHaveBeenCalled());
  });

  it('does nothing when the confirmation is cancelled', async () => {
    setup('OWNER');
    fireEvent.click(await screen.findByRole('button', { name: 'Delete client Acme' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(request).not.toHaveBeenCalledWith('/workspaces/ws-acme', { method: 'DELETE' });
  });
});
