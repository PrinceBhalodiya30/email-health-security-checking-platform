import { completionBlockers } from './dfy-completion-gate';

const ok = {
  approvalPresent: true,
  dnsChanges: [
    {
      status: 'VERIFIED' as const,
      verifiedAt: new Date('2026-01-02'),
      completedAt: new Date('2026-01-02'),
    },
  ],
  afterScanCompletedAt: new Date('2026-01-03'),
  scopePlatforms: ['KLAVIYO'],
  evidencePlatforms: ['KLAVIYO'],
  platformWaiver: null,
};

describe('completionBlockers', () => {
  it('passes when everything is satisfied', () => {
    expect(completionBlockers(ok)).toEqual([]);
  });
  it('blocks without customer approval', () => {
    expect(completionBlockers({ ...ok, approvalPresent: false })).toHaveLength(
      1,
    );
  });
  it.each(['PENDING', 'VERIFICATION_PENDING', 'FAILED'] as const)(
    'blocks a %s DNS change',
    (status) => {
      const r = completionBlockers({
        ...ok,
        dnsChanges: [{ status, verifiedAt: null, completedAt: null }],
      });
      expect(r.join(' ')).toMatch(/DNS change/);
    },
  );
  it('blocks an after-scan older than the last verified change', () => {
    const r = completionBlockers({
      ...ok,
      afterScanCompletedAt: new Date('2026-01-01'),
    });
    expect(r.join(' ')).toMatch(/after-scan/);
  });
  it('requires platform evidence unless waived', () => {
    const missing = { ...ok, evidencePlatforms: [] };
    expect(completionBlockers(missing).join(' ')).toMatch(/KLAVIYO/);
    expect(
      completionBlockers({
        ...missing,
        platformWaiver: 'Customer self-served',
      }),
    ).toEqual([]);
  });
});
