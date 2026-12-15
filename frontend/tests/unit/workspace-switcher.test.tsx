import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WorkspaceSwitcher } from '@/features/workspaces/components/workspace-switcher';
import { apiRequest } from '@/lib/api/client';

jest.mock('@/lib/api/client', () => ({ apiRequest: jest.fn() }));
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => '/dashboard',
  useParams: () => ({}),
}));
const request = apiRequest as jest.Mock;

function renderSwitcher(role: 'OWNER' | 'VIEWER' = 'OWNER') {
  request.mockImplementation((path: string) => {
    if (path === '/workspaces') {
      return Promise.resolve({
        activeWorkspaceId: 'ws-personal',
        workspaces: [
          { id: 'ws-personal', name: 'Me', workspaceType: 'PERSONAL', role: 'OWNER', isActive: true },
          { id: 'ws-acme', name: 'Acme', workspaceType: 'CLIENT', role, isActive: false },
        ],
      });
    }
    return Promise.resolve({ activeWorkspaceId: 'ws-acme' });
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const spy = jest.spyOn(client, 'invalidateQueries');
  render(
    <QueryClientProvider client={client}>
      <WorkspaceSwitcher />
    </QueryClientProvider>,
  );
  return { spy };
}

describe('WorkspaceSwitcher', () => {
  beforeEach(() => request.mockReset());

  it('lists workspaces and activates the chosen client, refetching all data', async () => {
    const { spy } = renderSwitcher();
    const select = await screen.findByLabelText('Switch client workspace');
    fireEvent.change(select, { target: { value: 'ws-acme' } });
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('/workspaces/ws-acme/activate', { method: 'POST' }),
    );
    await waitFor(() => expect(spy).toHaveBeenCalled());
  });

  it('shows a view-only badge only while the active workspace role is VIEWER', async () => {
    request.mockReset();
    request.mockResolvedValue({
      activeWorkspaceId: 'ws-acme',
      workspaces: [
        { id: 'ws-acme', name: 'Acme', workspaceType: 'CLIENT', role: 'VIEWER', isActive: true },
      ],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <WorkspaceSwitcher />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('View-only')).toBeTruthy();
  });
});
