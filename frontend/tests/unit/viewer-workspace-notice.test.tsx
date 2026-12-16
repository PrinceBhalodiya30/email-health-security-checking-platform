import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ViewerWorkspaceNotice } from '@/features/workspaces/components/viewer-workspace-notice';
import { findPersonalWorkspace } from '@/features/workspaces/personal-workspace';
import type { WorkspaceSummary } from '@/features/workspaces/use-active-workspace';
import { apiRequest } from '@/lib/api/client';

jest.mock('@/lib/api/client', () => ({ apiRequest: jest.fn() }));
const request = apiRequest as jest.Mock;

const personal: WorkspaceSummary = {
  id: 'ws-personal',
  name: 'Me',
  workspaceType: 'PERSONAL',
  role: 'OWNER',
  isActive: false,
};
const shared = (role: WorkspaceSummary['role']): WorkspaceSummary => ({
  id: 'ws-acme',
  name: 'Acme Ltd',
  workspaceType: 'CLIENT',
  role,
  isActive: true,
});

function renderNotice(
  workspaces: WorkspaceSummary[],
  props: { variant?: 'banner' | 'inline'; hint?: string } = {},
) {
  request.mockImplementation((path: string) =>
    path === '/workspaces'
      ? Promise.resolve({ activeWorkspaceId: 'ws-acme', workspaces })
      : Promise.resolve({ activeWorkspaceId: 'ws-personal' }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ViewerWorkspaceNotice {...props} />
    </QueryClientProvider>,
  );
}

describe('ViewerWorkspaceNotice', () => {
  beforeEach(() => request.mockReset());

  it('names the read-only workspace and switches to the personal workspace in one click', async () => {
    renderNotice([personal, shared('VIEWER')]);
    expect(await screen.findByText('Viewing Acme Ltd (Read-only)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /switch to personal workspace/i }));
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('/workspaces/ws-personal/activate', {
        method: 'POST',
      }),
    );
  });

  it('shows a page-specific hint inline', async () => {
    renderNotice([personal, shared('VIEWER')], {
      variant: 'inline',
      hint: 'claim scans',
    });
    expect(await screen.findByText(/cannot claim scans here/i)).toBeTruthy();
  });

  it('renders nothing when the user can edit the active workspace', async () => {
    const { container } = renderNotice([personal, shared('MEMBER')]);
    await waitFor(() => expect(request).toHaveBeenCalledWith('/workspaces'));
    expect(container.textContent).toBe('');
  });

  it('still explains read-only access when no personal workspace is available', async () => {
    renderNotice([shared('VIEWER')]);
    expect(await screen.findByText('Viewing Acme Ltd (Read-only)')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('findPersonalWorkspace', () => {
  it('returns only the PERSONAL workspace the user owns', () => {
    expect(findPersonalWorkspace([shared('OWNER'), personal])?.id).toBe('ws-personal');
    expect(findPersonalWorkspace([shared('VIEWER')])).toBeNull();
  });
});
