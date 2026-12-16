import { ForbiddenException } from '@nestjs/common';
import {
  makeWorkspaceStore,
  type WorkspaceStore,
} from '../testing/workspace-store';
import { selectLoginWorkspaceInTx } from './personal-workspace';
import { WorkspaceAccessService } from './workspace-access.service';
import { WorkspacesService } from './workspaces.service';

function build(store: WorkspaceStore) {
  const access = new WorkspaceAccessService(store.prisma);
  const service = new WorkspacesService(
    store.prisma,
    access,
    { get: jest.fn((_k: string, f: unknown) => f) } as never,
    { add: jest.fn() } as never,
  );
  return { access, service };
}

const login = (
  store: WorkspaceStore,
  user: { id: string; active_workspace_id: string | null },
) => selectLoginWorkspaceInTx(store.prisma, user);

const personalOf = (store: WorkspaceStore, userId: string) =>
  store.members.find(
    (m) =>
      m.user_id === userId &&
      m.role === 'OWNER' &&
      store.workspaces.find((w) => w.id === m.workspace_id)?.workspace_type ===
        'PERSONAL',
  );

/** inviter owns "Client One"; userB (no workspace yet) is invited as VIEWER. */
function invitedViewerScenario() {
  const store = makeWorkspaceStore();
  const inviter = store.addUser('inviter@example.com');
  const shared = store.addWorkspace('Client One', 'CLIENT', inviter.id);
  const userB = store.addUser('userb@example.com', 'User B');
  store.addInvite(shared.id, 'userb@example.com', 'VIEWER', 'invite-token');
  return { store, inviter, shared, userB, ...build(store) };
}

describe('personal workspace for invited users', () => {
  it('a user who accepts a VIEWER invite still gets a PERSONAL (OWNER) workspace', async () => {
    const { store, shared, userB, service } = invitedViewerScenario();

    const result = await service.acceptInvitation(userB.id, 'invite-token');

    expect(result).toMatchObject({ workspaceId: shared.id, role: 'VIEWER' });
    expect(personalOf(store, userB.id)).toBeDefined();
    // The invited workspace stays active for the immediate redirect.
    expect(userB.active_workspace_id).toBe(shared.id);
    expect(
      store.members.find(
        (m) => m.user_id === userB.id && m.workspace_id === shared.id,
      )?.role,
    ).toBe('VIEWER');
  });

  it('does not create a second personal workspace when one already exists', async () => {
    const { store, userB, service } = invitedViewerScenario();
    store.addWorkspace('User B', 'PERSONAL', userB.id);

    await service.acceptInvitation(userB.id, 'invite-token');

    expect(
      store.workspaces.filter((w) => w.workspace_type === 'PERSONAL'),
    ).toHaveLength(1);
  });

  it('listing workspaces heals a user with no personal workspace without switching their active one', async () => {
    const store = makeWorkspaceStore();
    const inviter = store.addUser('inviter@example.com');
    const shared = store.addWorkspace('Client One', 'CLIENT', inviter.id);
    const userB = store.addUser('userb@example.com', null, shared.id);
    store.addMember(shared.id, userB.id, 'VIEWER');
    const { service } = build(store);

    const list = await service.ensureAndList(userB.id);

    expect(list.workspaces.map((w) => w.workspaceType).sort()).toEqual([
      'CLIENT',
      'PERSONAL',
    ]);
    expect(list.activeWorkspaceId).toBe(shared.id);
    await service.ensureAndList(userB.id);
    expect(
      store.workspaces.filter((w) => w.workspace_type === 'PERSONAL'),
    ).toHaveLength(1);
  });

  it('keeps workspaces isolated from users who are not members', async () => {
    const { store, shared, access } = invitedViewerScenario();
    const stranger = store.addUser('stranger@example.com');
    await expect(
      access.assertMembership(stranger.id, shared.id),
    ).rejects.toThrow('Workspace not found.');
  });
});

describe('workspace chosen at login', () => {
  it('a viewer-only user (nothing of their own) stays in the workspace where their data is, with a personal workspace ready to switch to', async () => {
    const { store, shared, userB, service } = invitedViewerScenario();
    await service.acceptInvitation(userB.id, 'invite-token');

    const landed = await login(store, userB);

    expect(landed).toBe(shared.id);
    expect(personalOf(store, userB.id)).toBeDefined();
  });

  it('a user who owns a domain in their personal workspace lands there even if a VIEWER workspace was active', async () => {
    const { store, userB, service, access } = invitedViewerScenario();
    await service.acceptInvitation(userB.id, 'invite-token');
    const personalId = personalOf(store, userB.id)!.workspace_id;
    store.addDomain('mystore.com', personalId, userB.id);

    const landed = await login(store, userB);

    expect(landed).toBe(personalId);
    expect(userB.active_workspace_id).toBe(personalId);
    const membership = await access.assertMembership(userB.id, personalId);
    expect(() => access.assertCanOperate(membership)).not.toThrow();
  });

  it('a claimed scan of their own also counts as data of their own', async () => {
    const { store, userB, service } = invitedViewerScenario();
    await service.acceptInvitation(userB.id, 'invite-token');
    const scan = store.addAnonymousScan('mystore.com', 'a-capability-token-1');
    scan.user_id = userB.id;

    const landed = await login(store, userB);

    expect(landed).toBe(personalOf(store, userB.id)!.workspace_id);
  });

  it('keeps a workspace where the user can operate', async () => {
    const store = makeWorkspaceStore();
    const owner = store.addUser('owner@example.com');
    const client = store.addWorkspace('Client', 'CLIENT', owner.id);
    owner.active_workspace_id = client.id;
    expect(await login(store, owner)).toBe(client.id);
    expect(personalOf(store, owner.id)).toBeDefined();
  });

  it('recovers from a missing or stale active workspace', async () => {
    const store = makeWorkspaceStore();
    const user = store.addUser('u@example.com', null, 'ws-deleted');
    const landed = await login(store, user);
    expect(landed).toBe(personalOf(store, user.id)!.workspace_id);
    expect(user.active_workspace_id).toBe(landed);
  });

  it('can always switch between the shared and personal workspace, read-only only in the shared one', async () => {
    const { store, shared, userB, service, access } = invitedViewerScenario();
    await service.acceptInvitation(userB.id, 'invite-token');
    const personalId = personalOf(store, userB.id)!.workspace_id;

    const list = await service.ensureAndList(userB.id);
    expect(list.workspaces.map((w) => w.id).sort()).toEqual(
      [personalId, shared.id].sort(),
    );

    await service.activateWorkspace(userB.id, personalId);
    expect(await access.assertMembership(userB.id, personalId)).toMatchObject({
      role: 'OWNER',
    });
    await service.activateWorkspace(userB.id, shared.id);
    const viewer = await access.assertMembership(userB.id, shared.id);
    expect(() => access.assertCanOperate(viewer)).toThrow(ForbiddenException);
  });
});
