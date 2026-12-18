import { disableDeletedScopeDependents } from './domain-deletion-cleanup';

const NOW = new Date('2026-12-18T10:00:00Z');
const m = () => ({ updateMany: jest.fn().mockResolvedValue({ count: 1 }) });
function tx() {
  return {
    hosted_dns_records: m(),
    report_share_links: m(),
    dns_fix_proposals: m(),
    dmarc_reporting_addresses: m(),
    cloudflare_connections: m(),
  };
}
const run = (
  t: ReturnType<typeof tx>,
  scope: Parameters<typeof disableDeletedScopeDependents>[1],
) => disableDeletedScopeDependents(t as never, scope, NOW);

describe('disableDeletedScopeDependents (DB-02)', () => {
  it('domain scope disables dependents by domain and leaves Cloudflare connections alone', async () => {
    const t = tx();
    await run(t, { domainIds: ['d1', 'd2'] });
    expect(t.hosted_dns_records.updateMany).toHaveBeenCalledWith({
      where: { domain_id: { in: ['d1', 'd2'] }, disabled_at: null },
      data: { disabled_at: NOW, updated_at: NOW },
    });
    expect(t.report_share_links.updateMany).toHaveBeenCalledWith({
      where: { domain_id: { in: ['d1', 'd2'] }, revoked_at: null },
      data: { revoked_at: NOW },
    });
    expect(t.dns_fix_proposals.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          domain_id: { in: ['d1', 'd2'] },
          status: { in: ['REQUESTED', 'PROPOSED'] },
        },
        data: expect.objectContaining({ status: 'CLOSED' }),
      }),
    );
    expect(t.dmarc_reporting_addresses.updateMany).toHaveBeenCalledWith({
      where: { domain_id: { in: ['d1', 'd2'] }, active: true },
      data: { active: false, updated_at: NOW },
    });
    expect(t.cloudflare_connections.updateMany).not.toHaveBeenCalled();
  });

  it('workspace scope covers every domain in the workspace and revokes Cloudflare tokens', async () => {
    const t = tx();
    await run(t, { workspaceId: 'ws1' });
    expect(t.hosted_dns_records.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspace_id: 'ws1', disabled_at: null },
      }),
    );
    expect(t.dmarc_reporting_addresses.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { domains: { workspace_id: 'ws1' }, active: true },
      }),
    );
    expect(t.cloudflare_connections.updateMany).toHaveBeenCalledWith({
      where: { workspace_id: 'ws1', status: 'ACTIVE' },
      data: { status: 'REVOKED', revoked_at: NOW },
    });
  });

  it('never deletes rows (history is preserved) and is a no-op without a scope', async () => {
    const t = tx();
    await run(t, {});
    await run(t, { domainIds: [] });
    for (const model of Object.values(t)) {
      expect(model.updateMany).not.toHaveBeenCalled();
      expect('deleteMany' in model).toBe(false);
    }
  });
});
