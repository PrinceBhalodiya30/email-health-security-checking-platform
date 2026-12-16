import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { DomainValidatorService } from '../../../common/domain/domain-validator.service';
import { DomainsService } from '../../domains/application/domains.service';
import { MonitoringService } from '../../monitoring/application/monitoring.service';
import { ScanClaimService } from '../../scans/application/scan-claim.service';
import { makeWorkspaceStore } from '../testing/workspace-store';
import { selectLoginWorkspaceInTx } from './personal-workspace';
import { WorkspaceAccessService } from './workspace-access.service';
import { WorkspacesService } from './workspaces.service';

const config = { get: jest.fn((_key: string, fallback: unknown) => fallback) };

/**
 * userB is invited to inviter's "Client One" workspace as a VIEWER and accepts.
 * Everything below runs through the real WorkspaceAccessService,
 * WorkspacesService, DomainsService, ScanClaimService and MonitoringService on
 * a stateful in-memory model; only DNS verification and the queue are stubbed.
 */
function scenario() {
  const store = makeWorkspaceStore();
  const inviter = store.addUser('inviter@example.com', 'Inviter');
  const shared = store.addWorkspace('Client One', 'CLIENT', inviter.id);
  const sharedDomain = store.addDomain('client-one.com', shared.id, inviter.id);
  const userB = store.addUser('userb@example.com', 'User B');
  store.addInvite(shared.id, 'userb@example.com', 'VIEWER', 'invite-token');

  const access = new WorkspaceAccessService(store.prisma);
  const workspaces = new WorkspacesService(
    store.prisma,
    access,
    config as never,
    { add: jest.fn() } as never,
  );
  const verification = {
    assertDomainVerified: jest.fn().mockResolvedValue(undefined),
  };
  const domains = new DomainsService(
    store.prisma,
    new DomainValidatorService(),
    verification as never,
    access,
  );
  const claims = new ScanClaimService(
    store.prisma,
    config as never,
    {} as never,
    access,
  );
  const queue = { add: jest.fn().mockResolvedValue(undefined) };
  const monitoring = new MonitoringService(
    store.prisma,
    verification as never,
    {} as never,
    {} as never,
    {} as never,
    queue as never,
    config as never,
    undefined,
    access,
  );
  const personalId = () =>
    store.members.find(
      (m) =>
        m.user_id === userB.id &&
        m.role === 'OWNER' &&
        store.workspaces.find((w) => w.id === m.workspace_id)
          ?.workspace_type === 'PERSONAL',
    )?.workspace_id as string;

  return {
    store,
    inviter,
    shared,
    sharedDomain,
    userB,
    access,
    workspaces,
    domains,
    claims,
    monitoring,
    queue,
    personalId,
  };
}

describe('invited VIEWER keeps full use of their own account (end to end)', () => {
  it('is read-only in the shared workspace: domains, claims, links and monitoring are refused', async () => {
    const s = scenario();
    await s.workspaces.acceptInvitation(s.userB.id, 'invite-token');
    expect(s.userB.active_workspace_id).toBe(s.shared.id);
    const scan = s.store.addAnonymousScan(
      'mystore.com',
      'capability-token-0001',
    );

    await expect(
      s.domains.addDomain({ userId: s.userB.id, rawDomain: 'mystore.com' }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      s.claims.claimAnonymousScan({
        scanId: scan.id as string,
        capabilityToken: 'capability-token-0001',
        userId: s.userB.id,
        clientIp: '203.0.113.9',
      }),
    ).rejects.toThrow(ForbiddenException);
    await expect(
      s.monitoring.enableMonitoring(s.sharedDomain.id as string, s.userB.id),
    ).rejects.toThrow(ForbiddenException);

    expect(
      s.store.domains.filter((d) => d.user_id === s.userB.id),
    ).toHaveLength(0);
    expect(scan.user_id).toBeNull();
    expect(s.store.monitors).toHaveLength(0);
  });

  it('after switching to the personal workspace they can add a domain, claim a scan, link a scan and enable monitoring', async () => {
    const s = scenario();
    await s.workspaces.acceptInvitation(s.userB.id, 'invite-token');
    await s.workspaces.activateWorkspace(s.userB.id, s.personalId());

    // 1. add their own domain
    const added = await s.domains.addDomain({
      userId: s.userB.id,
      rawDomain: 'mystore.com',
    });
    const ownDomain = s.store.domains.find((d) => d.id === added.id);
    expect(ownDomain?.workspace_id).toBe(s.personalId());

    // 2. claim an anonymous scan; it is linked to the same-named domain
    const scan = s.store.addAnonymousScan(
      'mystore.com',
      'capability-token-0002',
    );
    const claim = await s.claims.claimAnonymousScan({
      scanId: scan.id as string,
      capabilityToken: 'capability-token-0002',
      userId: s.userB.id,
      clientIp: '203.0.113.9',
    });
    expect(claim).toMatchObject({ claimed: true, alreadyClaimed: false });
    expect(scan.user_id).toBe(s.userB.id);
    expect(scan.domain_id).toBe(added.id);

    // 3. link a second claimed scan explicitly
    const second = s.store.addAnonymousScan(
      'mystore.com',
      'capability-token-0003',
    );
    second.user_id = s.userB.id;
    await expect(
      s.claims.linkScanToManagedDomain(
        second.id as string,
        added.id,
        s.userB.id,
      ),
    ).resolves.toMatchObject({ linked: true });
    expect(second.domain_id).toBe(added.id);

    // 4. enable monitoring on their own domain
    await s.monitoring.enableMonitoring(added.id, s.userB.id);
    expect(s.store.monitors).toHaveLength(1);
    expect(s.store.monitors[0]).toMatchObject({
      domain_id: added.id,
      user_id: s.userB.id,
    });
    expect(s.queue.add).toHaveBeenCalledTimes(1);
  });

  it('still has read-only access to the invited workspace afterwards, and cannot change it from the personal one', async () => {
    const s = scenario();
    await s.workspaces.acceptInvitation(s.userB.id, 'invite-token');
    await s.workspaces.activateWorkspace(s.userB.id, s.personalId());

    // Membership and role in the invited workspace are intact.
    expect(
      s.store.members.find(
        (m) => m.user_id === s.userB.id && m.workspace_id === s.shared.id,
      )?.role,
    ).toBe('VIEWER');
    const list = await s.workspaces.ensureAndList(s.userB.id);
    expect(list.workspaces.map((w) => w.id)).toContain(s.shared.id);

    // Monitoring is gated by the domain's own workspace role, whichever
    // workspace is currently active.
    await expect(
      s.monitoring.enableMonitoring(s.sharedDomain.id as string, s.userB.id),
    ).rejects.toThrow(ForbiddenException);

    // Switching into the shared workspace keeps it read-only.
    await s.workspaces.activateWorkspace(s.userB.id, s.shared.id);
    await expect(
      s.domains.addDomain({ userId: s.userB.id, rawDomain: 'another.com' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('keeps workspace data isolated: the personal domain is not in the shared workspace and the shared domain is not in the personal one', async () => {
    const s = scenario();
    await s.workspaces.acceptInvitation(s.userB.id, 'invite-token');
    await s.workspaces.activateWorkspace(s.userB.id, s.personalId());
    const added = await s.domains.addDomain({
      userId: s.userB.id,
      rawDomain: 'mystore.com',
    });

    const inShared = s.store.domains.filter(
      (d) => d.workspace_id === s.shared.id,
    );
    const inPersonal = s.store.domains.filter(
      (d) => d.workspace_id === s.personalId(),
    );
    expect(inShared.map((d) => d.name)).toEqual(['client-one.com']);
    expect(inPersonal.map((d) => d.name)).toEqual(['mystore.com']);

    // The inviter cannot reach userB's personal domain.
    await expect(
      s.monitoring.enableMonitoring(added.id, s.inviter.id),
    ).rejects.toThrow(NotFoundException);
  });

  it('a later login for a user who now owns a domain lands in the personal workspace, ready to use', async () => {
    const s = scenario();
    await s.workspaces.acceptInvitation(s.userB.id, 'invite-token');
    await s.workspaces.activateWorkspace(s.userB.id, s.personalId());
    await s.domains.addDomain({ userId: s.userB.id, rawDomain: 'mystore.com' });
    // The previous session ended while the shared workspace was open.
    await s.workspaces.activateWorkspace(s.userB.id, s.shared.id);

    const landed = await selectLoginWorkspaceInTx(s.store.prisma, s.userB);

    expect(landed).toBe(s.personalId());
    await expect(
      s.domains.addDomain({ userId: s.userB.id, rawDomain: 'second.com' }),
    ).resolves.toMatchObject({ name: 'second.com' });
  });
});
