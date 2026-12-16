import { switchToPersonalIfReadOnly } from '@/features/workspaces/ensure-operable-workspace';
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
  name: 'Acme',
  workspaceType: 'CLIENT',
  role,
  isActive: true,
});

function listing(workspaces: WorkspaceSummary[]) {
  request.mockImplementation((path: string) =>
    path === '/workspaces'
      ? Promise.resolve({ activeWorkspaceId: 'ws-acme', workspaces })
      : Promise.resolve({ activeWorkspaceId: 'ws-personal' }),
  );
}

describe('switchToPersonalIfReadOnly', () => {
  beforeEach(() => request.mockReset());

  it('activates the personal workspace when the active one is read-only', async () => {
    listing([personal, shared('VIEWER')]);
    await expect(switchToPersonalIfReadOnly()).resolves.toBe(true);
    expect(request).toHaveBeenCalledWith('/workspaces/ws-personal/activate', {
      method: 'POST',
    });
  });

  it('leaves the active workspace alone when the user can operate in it', async () => {
    listing([personal, shared('MEMBER')]);
    await expect(switchToPersonalIfReadOnly()).resolves.toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does nothing when no personal workspace exists', async () => {
    listing([shared('VIEWER')]);
    await expect(switchToPersonalIfReadOnly()).resolves.toBe(false);
    expect(request).toHaveBeenCalledTimes(1);
  });
});
