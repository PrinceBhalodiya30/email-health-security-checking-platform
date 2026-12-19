import { AuditAction } from './audit-actions';
import {
  AUDIT_ACTION_TIER,
  OPERATIONAL_AUDIT_ACTIONS,
  PROTECTED_AUDIT_ACTIONS,
  tierOfAction,
} from './audit-retention-tiers';

describe('audit retention tiers', () => {
  it('assigns every registered action a tier', () => {
    for (const value of Object.values(AuditAction)) {
      expect(AUDIT_ACTION_TIER[value]).toBeDefined();
    }
  });

  it('protects share-link revocation, all billing.* and the purge record', () => {
    expect(tierOfAction('scan.share_links_revoked')).toBe('PROTECTED');
    expect(tierOfAction('audit.purged')).toBe('PROTECTED');
    for (const v of Object.values(AuditAction).filter((a) =>
      a.startsWith('billing.'),
    )) {
      expect(PROTECTED_AUDIT_ACTIONS).toContain(v);
    }
  });

  it('never classes auth, admin or billing actions as operational', () => {
    for (const a of OPERATIONAL_AUDIT_ACTIONS) {
      expect(a).not.toMatch(/^(auth|admin|billing|user|cloudflare)\./);
    }
  });

  it('treats unknown actions as SECURITY (kept longest, not purged early)', () => {
    expect(tierOfAction('something.unknown')).toBe('SECURITY');
  });
});
