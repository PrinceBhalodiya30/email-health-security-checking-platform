import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { LocalArtifactStorageAdapter } from '../../../infrastructure/storage/local-artifact-storage.adapter';
import {
  InvalidStorageKeyError,
  validateStorageKey,
} from '../../../infrastructure/storage/storage.port';
import {
  InvalidFixStepTransitionError,
  TenantAccessDeniedError,
  UnsupportedArtifactFormatError,
} from '../domain/fix-wizard.types';
import { BasicRecommendationEngine } from './basic-recommendation.engine';
import { FixPackGeneratorService } from './fix-pack-generator.service';
import { FixWizardGeneratorService } from './fix-wizard-generator.service';
import { ReportHistoryService } from './report-history.service';

describe('Phase 6 Remediation, Fix Wizard, Fix Pack, and Report History', () => {
  describe('BasicRecommendationEngine', () => {
    const engine = new BasicRecommendationEngine();

    it('generates evidence-based recommendations for WARN/FAIL checks and skips PASS/SKIPPED/ERROR checks', () => {
      const recs = engine.generate(
        [
          {
            checkType: 'MX',
            status: 'PASS',
            summary: 'Valid MX',
            observedValue: '10 smtp.example.com',
            recommendationCode: null,
            evidence: null,
          },
          {
            checkType: 'DNSSEC',
            status: 'SKIPPED',
            summary: 'Not assessed',
            observedValue: null,
            recommendationCode: null,
            evidence: null,
          },
          {
            checkType: 'DOMAIN_EXPIRY',
            status: 'ERROR',
            summary: 'RDAP error',
            observedValue: null,
            recommendationCode: null,
            evidence: null,
          },
          {
            checkType: 'SPF',
            status: 'FAIL',
            summary: 'Multiple SPF records found.',
            observedValue: 'v=spf1 a -all | v=spf1 mx -all',
            recommendationCode: 'MERGE_SPF_RECORDS',
            evidence: null,
          },
          {
            checkType: 'DMARC',
            status: 'WARN',
            summary: 'DMARC is in p=none monitoring mode.',
            observedValue: 'v=DMARC1; p=none; rua=mailto:dmarc@example.com',
            recommendationCode: 'ENFORCE_DMARC_POLICY',
            evidence: null,
          },
          {
            checkType: 'DKIM',
            status: 'WARN',
            summary: 'Revoked DKIM key',
            observedValue: 'default',
            recommendationCode: 'ROTATE_DKIM_KEY',
            evidence: null,
          },
        ],
        [
          {
            checkType: 'SPF',
            severity: 'HIGH',
            title: 'SPF: Issue detected',
            detail: 'Multiple SPF records found.',
          },
        ],
      );

      expect(recs).toHaveLength(3);
      expect(recs.map((r) => r.affectedCheck)).toEqual([
        'SPF',
        'DMARC',
        'DKIM',
      ]);

      // SPF multi-record safety
      expect(recs[0].title).toContain('Merge multiple SPF TXT records');
      expect(recs[0].suggestedAction).toContain('legitimate sending service');
      expect(recs[0].suggestedAction).toContain('<= 10');

      // DMARC enforcement warning
      expect(recs[1].suggestedAction).toContain('p=none');
      expect(recs[1].suggestedAction).toContain('p=quarantine');
      expect(recs[1].suggestedAction).toContain('p=reject');

      // DKIM never invents private keys
      expect(recs[2].suggestedAction).toContain('Never invent');
    });

    it('orders fix recommendations with SPF, DKIM, DMARC, MX, DOMAIN_EXPIRY first and extra protection last', () => {
      const recs = engine.generate([
        {
          checkType: 'CAA',
          status: 'WARN',
          summary: 'No CAA',
          observedValue: null,
          recommendationCode: 'ADD_CAA_RECORDS',
          evidence: null,
        },
        {
          checkType: 'DOMAIN_EXPIRY',
          status: 'WARN',
          summary: 'Expiring soon',
          observedValue: null,
          recommendationCode: 'RENEW_DOMAIN_SOON',
          evidence: null,
        },
        {
          checkType: 'MTA_STS',
          status: 'WARN',
          summary: 'No MTA-STS',
          observedValue: null,
          recommendationCode: 'ADD_MTA_STS',
          evidence: null,
        },
        {
          checkType: 'TLS_RPT',
          status: 'WARN',
          summary: 'No TLS-RPT',
          observedValue: null,
          recommendationCode: 'ADD_TLS_RPT',
          evidence: null,
        },
        {
          checkType: 'DNSSEC',
          status: 'WARN',
          summary: 'No DNSSEC',
          observedValue: null,
          recommendationCode: 'ENABLE_DNSSEC',
          evidence: null,
        },
        {
          checkType: 'FORGOTTEN_SERVICES',
          status: 'WARN',
          summary: 'Dangling CNAME',
          observedValue: null,
          recommendationCode: 'REMOVE_DANGLING_CNAME',
          evidence: null,
        },
        {
          checkType: 'MX',
          status: 'WARN',
          summary: 'Single MX',
          observedValue: null,
          recommendationCode: 'ADD_BACKUP_MX',
          evidence: null,
        },
        {
          checkType: 'DMARC',
          status: 'WARN',
          summary: 'p=none',
          observedValue: null,
          recommendationCode: 'ENFORCE_DMARC_POLICY',
          evidence: null,
        },
        {
          checkType: 'DKIM',
          status: 'WARN',
          summary: 'Empty p=',
          observedValue: null,
          recommendationCode: 'ROTATE_DKIM_KEY',
          evidence: null,
        },
        {
          checkType: 'SPF',
          status: 'FAIL',
          summary: 'No SPF',
          observedValue: null,
          recommendationCode: 'ADD_SPF_RECORD',
          evidence: null,
        },
      ]);

      expect(recs.map((r) => r.affectedCheck)).toEqual([
        'SPF',
        'DMARC',
        'MX',
        'DOMAIN_EXPIRY',
        'FORGOTTEN_SERVICES',
        'DKIM',
        'MTA_STS',
        'TLS_RPT',
        'DNSSEC',
        'CAA',
      ]);
      expect(recs.slice(0, 5).map((r) => r.affectedCheck)).not.toEqual(
        expect.arrayContaining(['MTA_STS', 'TLS_RPT', 'CAA', 'DNSSEC']),
      );
    });

    it('puts MX first when MX fails', () => {
      const recs = engine.generate([
        {
          checkType: 'SPF',
          status: 'FAIL',
          summary: 'No SPF',
          observedValue: null,
          recommendationCode: 'ADD_SPF_RECORD',
          evidence: null,
        },
        {
          checkType: 'DMARC',
          status: 'FAIL',
          summary: 'No DMARC',
          observedValue: null,
          recommendationCode: 'ADD_DMARC_RECORD',
          evidence: null,
        },
        {
          checkType: 'MX',
          status: 'FAIL',
          summary: 'No MX',
          observedValue: null,
          recommendationCode: 'ADD_MX_RECORDS',
          evidence: null,
        },
      ]);

      expect(recs.map((r) => r.affectedCheck)).toEqual(['MX', 'SPF', 'DMARC']);
    });

    it('splits main fixes from optional extras (MTA_STS, TLS_RPT, CAA, DNSSEC)', () => {
      const { mainFixes, optionalExtras } = engine.generateSplit([
        {
          checkType: 'SPF',
          status: 'FAIL',
          summary: 'No SPF',
          observedValue: null,
          recommendationCode: 'ADD_SPF_RECORD',
          evidence: null,
        },
        {
          checkType: 'MTA_STS',
          status: 'WARN',
          summary: 'No MTA-STS',
          observedValue: null,
          recommendationCode: 'ADD_MTA_STS',
          evidence: null,
        },
        {
          checkType: 'CAA',
          status: 'WARN',
          summary: 'No CAA',
          observedValue: null,
          recommendationCode: 'ADD_CAA_RECORDS',
          evidence: null,
        },
      ]);

      expect(mainFixes.map((r) => r.affectedCheck)).toEqual(['SPF']);
      expect(optionalExtras.map((r) => r.affectedCheck)).toEqual([
        'MTA_STS',
        'CAA',
      ]);
    });

    it('sorts mainFixes by severity first, then by impact', () => {
      const { mainFixes } = engine.generateSplit(
        [
          {
            checkType: 'DMARC',
            status: 'WARN',
            summary: 'p=none',
            observedValue: null,
            recommendationCode: 'ENFORCE_DMARC_POLICY',
            evidence: null,
          },
          {
            checkType: 'DOMAIN_EXPIRY',
            status: 'FAIL',
            summary: 'Expired',
            observedValue: null,
            recommendationCode: 'RENEW_DOMAIN_IMMEDIATELY',
            evidence: null,
          },
          {
            checkType: 'FORGOTTEN_SERVICES',
            status: 'WARN',
            summary: 'Broken record',
            observedValue: null,
            recommendationCode: 'REMOVE_DANGLING_CNAME',
            evidence: null,
          },
        ],
        [
          {
            checkType: 'DOMAIN_EXPIRY',
            severity: 'CRITICAL',
            title: 'Expired',
            detail: 'Expired',
          },
          {
            checkType: 'DMARC',
            severity: 'MEDIUM',
            title: 'p=none',
            detail: 'p=none',
          },
          {
            checkType: 'FORGOTTEN_SERVICES',
            severity: 'LOW',
            title: 'Broken record',
            detail: 'Broken record',
          },
        ],
      );

      expect(mainFixes.map((r) => r.affectedCheck)).toEqual([
        'DOMAIN_EXPIRY',
        'DMARC',
        'FORGOTTEN_SERVICES',
      ]);
    });
  });

  describe('FixWizardGeneratorService', () => {
    const wizard = new FixWizardGeneratorService();

    it('builds structured fix plan steps with safe DNS remediation and separates USER_CONFIRMED from VERIFIED_RESOLVED', () => {
      const plan = wizard.generateFromScan({
        scanId: 'scan-10',
        domain: 'shop.example.com',
        checks: [
          {
            checkType: 'SPF',
            status: 'FAIL',
            summary: 'Multiple SPF records found',
            observedValue: 'v=spf1 a -all | v=spf1 mx -all',
            recommendationCode: 'MERGE_SPF_RECORDS',
            evidence: null,
          },
          {
            checkType: 'DMARC',
            status: 'FAIL',
            summary: 'No DMARC record found',
            observedValue: null,
            recommendationCode: 'ADD_DMARC_RECORD',
            evidence: null,
          },
        ],
        findings: [
          {
            id: 'finding-spf-1',
            checkType: 'SPF',
            severity: 'HIGH',
            title: 'SPF: Issue detected',
            detail: 'Multiple SPF records found',
          },
        ],
      });

      expect(plan.sourceScanId).toBe('scan-10');
      expect(plan.domain).toBe('shop.example.com');
      expect(plan.steps).toHaveLength(2);
      expect(plan.steps[0].stepOrder).toBe(1);
      expect(plan.steps[0].findingId).toBe('finding-spf-1');
      expect(plan.steps[0].status).toBe('PENDING');
      expect(plan.steps[0].prerequisites.length).toBeGreaterThan(0);
      expect(plan.steps[0].verificationSteps.length).toBeGreaterThan(0);
      expect(plan.steps[0].recordText).toBeNull();
      expect(plan.steps[1].recordText).toContain('p=none');

      // Cannot jump directly from PENDING -> VERIFIED_RESOLVED
      expect(() =>
        wizard.applyStepTransition(plan.steps[0], 'VERIFIED_RESOLVED', {
          verificationScanConfirmed: true,
        }),
      ).toThrow(InvalidFixStepTransitionError);

      // User confirmation is tracked separately from technical verification
      const userConfirmed = wizard.applyStepTransition(
        plan.steps[0],
        'USER_CONFIRMED',
      );
      expect(userConfirmed.status).toBe('USER_CONFIRMED');
      expect(userConfirmed.userConfirmedAt).toBeInstanceOf(Date);
      expect(userConfirmed.verifiedResolvedAt).toBeNull();

      // Cannot mark VERIFIED_RESOLVED without real verification scan confirmation
      expect(() =>
        wizard.applyStepTransition(userConfirmed, 'VERIFIED_RESOLVED', {
          verificationScanConfirmed: false,
        }),
      ).toThrow(InvalidFixStepTransitionError);

      // Failed recheck transitions to VERIFICATION_FAILED
      const failedRecheck = wizard.applyStepTransition(
        userConfirmed,
        'VERIFICATION_FAILED',
        { verificationScanId: 'scan-11' },
      );
      expect(failedRecheck.status).toBe('VERIFICATION_FAILED');
      expect(failedRecheck.verificationScanId).toBe('scan-11');

      // Successful recheck transitions to VERIFIED_RESOLVED
      const reconfirmed = wizard.applyStepTransition(
        failedRecheck,
        'USER_CONFIRMED',
      );
      const verified = wizard.applyStepTransition(
        reconfirmed,
        'VERIFIED_RESOLVED',
        {
          verificationScanConfirmed: true,
          verificationScanId: 'scan-12',
        },
      );
      expect(verified.status).toBe('VERIFIED_RESOLVED');
      expect(verified.verifiedResolvedAt).toBeInstanceOf(Date);
      expect(verified.verificationScanId).toBe('scan-12');
    });
  });

  describe('FixPackGeneratorService & LocalArtifactStorageAdapter', () => {
    it('generates TXT/CSV/JSON Fix Packs with checksums, rejects unsupported PDF, and blocks path traversal', async () => {
      const tempRoot = await fs.mkdtemp(
        path.join(os.tmpdir(), 'fix-pack-test-'),
      );
      try {
        const storage = new LocalArtifactStorageAdapter({
          get: () => tempRoot,
        } as never);
        const generator = new FixPackGeneratorService(storage);
        const wizard = new FixWizardGeneratorService();

        const plan = wizard.generateFromScan({
          scanId: 'scan-20',
          domain: 'seller.example.com',
          checks: [
            {
              checkType: 'DMARC',
              status: 'FAIL',
              summary: 'Missing DMARC',
              observedValue: null,
              recommendationCode: 'ADD_DMARC_RECORD',
              evidence: null,
            },
          ],
          findings: [],
        });

        const txt = await generator.generateAndStore('org-1', plan, 'TXT');
        const csv = await generator.generateAndStore('org-1', plan, 'CSV');
        const json = await generator.generateAndStore('org-1', plan, 'JSON');

        expect(txt.artifactType).toBe('DNS_RECORDS_TXT');
        expect(csv.artifactType).toBe('CSV_RECORDS');
        expect(json.artifactType).toBe('JSON_EXPORT');
        expect(txt.storage.checksumSha256).toMatch(/^[0-9a-f]{64}$/);
        expect(txt.storage.sizeBytes).toBeGreaterThan(0);

        const storedBytes = await storage.getObject(txt.storage.storageKey);
        expect(storedBytes?.toString('utf8')).toContain('seller.example.com');

        // Unsupported PDF format must be rejected honestly
        await expect(
          generator.generateAndStore('org-1', plan, 'PDF_GUIDE'),
        ).rejects.toThrow(UnsupportedArtifactFormatError);

        // Path traversal keys must be rejected
        expect(() => validateStorageKey('../secret.txt')).toThrow(
          InvalidStorageKeyError,
        );
        expect(() => validateStorageKey('org-1\\..\\secret.txt')).toThrow(
          InvalidStorageKeyError,
        );
        expect(() => validateStorageKey('/etc/passwd.txt')).toThrow(
          InvalidStorageKeyError,
        );
      } finally {
        await fs.rm(tempRoot, { recursive: true, force: true });
      }
    });
  });

  describe('ReportHistoryService', () => {
    it('enforces tenant isolation, pagination, sorting, and filtering', async () => {
      const findMany = jest.fn().mockResolvedValue([
        {
          id: 'scan-1',
          normalized_domain: 'shop.example.com',
          status: 'COMPLETE',
          score_total: 92,
          score_delivery: 95,
          score_security: 90,
          grade: 'A',
          rules_version: 'v1.0.0',
          created_at: new Date('2026-12-01T00:00:00Z'),
          completed_at: new Date('2026-12-01T00:00:10Z'),
        },
      ]);
      const count = jest.fn().mockResolvedValue(1);
      const prismaMock = {
        scans: { findMany, count },
        $transaction: jest.fn((ops: Promise<unknown>[]) => Promise.all(ops)),
      } as unknown as PrismaService;

      const history = new ReportHistoryService(prismaMock);

      await expect(history.listForTenant(null)).rejects.toThrow(
        TenantAccessDeniedError,
      );

      const page = await history.listForTenant(
        { userId: 'user-1' },
        {
          domain: 'Shop.Example.COM',
          status: 'COMPLETE',
          minScore: 80,
          sortBy: 'scoreTotal',
          sortOrder: 'desc',
          page: 1,
          pageSize: 10,
        },
      );

      expect(page.total).toBe(1);
      expect(page.items[0].domain).toBe('shop.example.com');
      const queryArg = (
        findMany.mock.calls as Array<
          [
            {
              where: Record<string, unknown>;
              orderBy: unknown;
              skip: number;
              take: number;
            },
          ]
        >
      )[0][0];
      expect(queryArg.where.user_id).toBe('user-1');
      expect(queryArg.where.status).toBe('COMPLETE');
      expect(queryArg.orderBy).toEqual({ score_total: 'desc' });
      expect(queryArg.skip).toBe(0);
      expect(queryArg.take).toBe(10);
    });

    it('routes PASS DMARC without rua (ADD_DMARC_RUA) to optionalExtras only, leaving mainFixes empty', () => {
      const localEngine = new BasicRecommendationEngine();
      const split = localEngine.generateSplit([
        {
          checkType: 'DMARC',
          status: 'PASS',
          summary: 'DMARC enforcement is active with policy p=reject.',
          observedValue: 'v=DMARC1; p=reject',
          recommendationCode: 'ADD_DMARC_RUA',
          evidence: {
            raw: 'v=DMARC1; p=reject',
            tags: { v: 'DMARC1', p: 'reject' },
            policy: 'reject',
            enforced: true,
          },
        },
      ]);

      expect(split.mainFixes).toHaveLength(0);
      expect(split.optionalExtras).toHaveLength(1);
      expect(split.optionalExtras[0]).toMatchObject({
        affectedCheck: 'DMARC',
        severity: 'LOW',
        title: 'Add a DMARC reporting address (optional)',
      });
    });
  });
});
