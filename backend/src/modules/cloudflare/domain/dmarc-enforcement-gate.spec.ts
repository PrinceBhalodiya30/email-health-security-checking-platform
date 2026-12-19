import { dmarcEnforcementBlock } from './dmarc-enforcement-gate';

const now = new Date('2026-01-10T00:00:00Z');
const fresh = new Date('2026-01-08T00:00:00Z');

describe('dmarcEnforcementBlock', () => {
  it('always allows p=none', () => {
    expect(dmarcEnforcementBlock('none', null, now)).toBeNull();
  });
  it('refuses enforcement with no readiness', () => {
    expect(dmarcEnforcementBlock('quarantine', null, now)).toMatch(/evidence/);
    expect(dmarcEnforcementBlock('reject', null, now)).toMatch(/evidence/);
  });
  it('refuses insufficient or stale evidence', () => {
    expect(
      dmarcEnforcementBlock(
        'quarantine',
        { status: 'INSUFFICIENT_DATA', computedAt: fresh },
        now,
      ),
    ).not.toBeNull();
    expect(
      dmarcEnforcementBlock(
        'quarantine',
        { status: 'READY_FOR_REJECT', computedAt: new Date('2025-12-01') },
        now,
      ),
    ).toMatch(/7 days/);
  });
  it('refuses a policy stricter than the readiness recommends', () => {
    expect(
      dmarcEnforcementBlock(
        'reject',
        { status: 'READY_FOR_QUARANTINE', computedAt: fresh },
        now,
      ),
    ).not.toBeNull();
  });
  it('allows supported policies', () => {
    expect(
      dmarcEnforcementBlock(
        'quarantine',
        { status: 'READY_FOR_QUARANTINE', computedAt: fresh },
        now,
      ),
    ).toBeNull();
    expect(
      dmarcEnforcementBlock(
        'reject',
        { status: 'READY_FOR_REJECT', computedAt: fresh },
        now,
      ),
    ).toBeNull();
  });
});
