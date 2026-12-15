import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { sha256Hex } from '../../auth/domain/auth.types';
import { BasicRecommendationEngine } from '../../remediation/application/basic-recommendation.engine';
import { ScanClaimService } from './scan-claim.service';

describe('Phase 8 ScanClaimService', () => {
  const validToken = 'a'.repeat(32);
  const validHash = sha256Hex(validToken);

  function buildService(txOverrides: Record<string, unknown>) {
    const auditCreate = jest.fn().mockResolvedValue({});
    const tx = {
      scans: {
        findUnique: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn(),
      },
      domains: {
        findFirst: jest.fn(),
      },
      audit_logs: {
        create: auditCreate,
      },
      ...txOverrides,
    };

    const prisma = {
      scans: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
        findUnique: jest.fn().mockResolvedValue(null),
      },
      $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    } as unknown as PrismaService;

    const config = {
      get: jest.fn((_k: string, def?: unknown) => def),
    } as unknown as ConfigService;

    const service = new ScanClaimService(
      prisma,
      config,
      new BasicRecommendationEngine(),
    );
    return { service, tx, prisma, auditCreate };
  }

  it('claims a valid anonymous scan atomically and records an audit event', async () => {
    const { service, auditCreate } = buildService({
      scans: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'scan-1',
          normalized_domain: 'example.com',
          user_id: null,
          access_token_hash: validHash,
          access_revoked_at: null,
          expires_at: new Date(Date.now() + 60_000),
        }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    });

    const res = await service.claimAnonymousScan({
      scanId: 'scan-1',
      capabilityToken: validToken,
      userId: 'user-1',
      clientIp: '1.2.3.4',
    });

    expect(res).toEqual({
      scanId: 'scan-1',
      userId: 'user-1',
      claimed: true,
      alreadyClaimed: false,
    });
    expect(auditCreate).toHaveBeenCalledTimes(1);
  });

  it('is idempotent when the same user retries claiming an already-claimed scan', async () => {
    const { service } = buildService({
      scans: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'scan-1',
          normalized_domain: 'example.com',
          user_id: 'user-1',
          access_token_hash: validHash,
          access_revoked_at: new Date(),
          expires_at: null,
        }),
      },
    });

    const res = await service.claimAnonymousScan({
      scanId: 'scan-1',
      capabilityToken: validToken,
      userId: 'user-1',
      clientIp: '1.2.3.4',
    });

    expect(res.alreadyClaimed).toBe(true);
  });

  it('rejects invalid, expired, revoked capabilities, and scan-ID-only attempts', async () => {
    await expect(
      buildService({}).service.claimAnonymousScan({
        scanId: 'scan-1',
        capabilityToken: 'short',
        userId: 'user-1',
        clientIp: '1.2.3.4',
      }),
    ).rejects.toThrow(ForbiddenException);

    // Wrong token
    await expect(
      buildService({
        scans: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'scan-1',
            user_id: null,
            access_token_hash: validHash,
            access_revoked_at: null,
            expires_at: new Date(Date.now() + 60_000),
          }),
        },
      }).service.claimAnonymousScan({
        scanId: 'scan-1',
        capabilityToken: 'b'.repeat(32),
        userId: 'user-1',
        clientIp: '1.2.3.4',
      }),
    ).rejects.toThrow(ForbiddenException);

    // Expired capability
    await expect(
      buildService({
        scans: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'scan-1',
            user_id: null,
            access_token_hash: validHash,
            access_revoked_at: null,
            expires_at: new Date(Date.now() - 1000),
          }),
        },
      }).service.claimAnonymousScan({
        scanId: 'scan-1',
        capabilityToken: validToken,
        userId: 'user-1',
        clientIp: '1.2.3.4',
      }),
    ).rejects.toThrow(ForbiddenException);

    // Revoked capability
    await expect(
      buildService({
        scans: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'scan-1',
            user_id: null,
            access_token_hash: validHash,
            access_revoked_at: new Date(),
            expires_at: new Date(Date.now() + 60_000),
          }),
        },
      }).service.claimAnonymousScan({
        scanId: 'scan-1',
        capabilityToken: validToken,
        userId: 'user-1',
        clientIp: '1.2.3.4',
      }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('rejects claims by another user and concurrent claims', async () => {
    // Already claimed by another user
    await expect(
      buildService({
        scans: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'scan-1',
            user_id: 'user-other',
          }),
        },
      }).service.claimAnonymousScan({
        scanId: 'scan-1',
        capabilityToken: validToken,
        userId: 'user-1',
        clientIp: '1.2.3.4',
      }),
    ).rejects.toThrow(ConflictException);

    // Concurrent race (updateMany returns 0)
    await expect(
      buildService({
        scans: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'scan-1',
            user_id: null,
            access_token_hash: validHash,
            access_revoked_at: null,
            expires_at: new Date(Date.now() + 60_000),
          }),
          updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        },
      }).service.claimAnonymousScan({
        scanId: 'scan-1',
        capabilityToken: validToken,
        userId: 'user-1',
        clientIp: '1.2.3.4',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces user isolation on authenticated reports', async () => {
    const { service } = buildService({});
    await expect(
      service.getAuthenticatedScanReport('missing', 'user-1'),
    ).rejects.toThrow(NotFoundException);
  });

  it('deletes a non-monitoring scan owned by the user and clears references', async () => {
    const scansDelete = jest.fn().mockResolvedValue({ id: 'scan-1' });
    const domainsUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const noopUpdateMany = jest.fn().mockResolvedValue({ count: 0 });

    const { service, auditCreate } = buildService({
      scans: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'scan-1',
          user_id: 'user-1',
          normalized_domain: 'example.com',
          source: 'WEB',
          monitoring_domains: [],
          monitoring_history: [],
          monitoring_findings: [],
        }),
        delete: scansDelete,
      },
      domains: { updateMany: domainsUpdateMany },
      report_domains: { updateMany: noopUpdateMany },
      test_emails: { updateMany: noopUpdateMany },
      service_jobs: { updateMany: noopUpdateMany },
      alerts: { updateMany: noopUpdateMany },
    });

    const result = await service.deleteUserScan('scan-1', 'user-1');

    expect(result).toEqual({ scanId: 'scan-1', deleted: true });
    expect(domainsUpdateMany).toHaveBeenCalledWith({
      where: { last_scan_id: 'scan-1' },
      data: { last_scan_id: null },
    });
    expect(scansDelete).toHaveBeenCalledWith({ where: { id: 'scan-1' } });
    expect(auditCreate).toHaveBeenCalledTimes(1);
  });

  it('blocks deleting monitoring scans and baseline scans', async () => {
    await expect(
      buildService({
        scans: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'scan-mon',
            user_id: 'user-1',
            normalized_domain: 'example.com',
            source: 'MONITOR',
            monitoring_domains: [],
            monitoring_history: [],
            monitoring_findings: [],
          }),
        },
      }).service.deleteUserScan('scan-mon', 'user-1'),
    ).rejects.toThrow(ConflictException);

    await expect(
      buildService({
        scans: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'scan-base',
            user_id: 'user-1',
            normalized_domain: 'example.com',
            source: 'WEB',
            monitoring_domains: [{ id: 'mon-1' }],
            monitoring_history: [],
            monitoring_findings: [],
          }),
        },
      }).service.deleteUserScan('scan-base', 'user-1'),
    ).rejects.toThrow(ConflictException);
  });

  it('compares two scans of the same domain with score deltas and finding diffs', async () => {
    const { service, prisma } = buildService({});
    (prisma.scans.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'scan-old',
        user_id: 'user-1',
        normalized_domain: 'mystore.com',
        status: 'COMPLETE',
        source: 'WEB',
        score_total: 64,
        score_delivery: 58,
        score_security: 70,
        grade: 'C',
        created_at: new Date('2026-12-01T10:00:00Z'),
        completed_at: new Date('2026-12-01T10:01:00Z'),
        scan_checks: [
          { check_type: 'SPF', status: 'PASS', score: 20 },
          { check_type: 'DMARC', status: 'FAIL', score: 0 },
        ],
        findings: [
          {
            id: 'f-1',
            title: 'Missing DMARC record',
            severity: 'HIGH',
            detail: 'No _dmarc TXT record',
            scan_checks: { check_type: 'DMARC' },
          },
          {
            id: 'f-2',
            title: 'DNSSEC not enabled',
            severity: 'LOW',
            detail: 'No DS record',
            scan_checks: { check_type: 'DNSSEC' },
          },
        ],
      },
      {
        id: 'scan-new',
        user_id: 'user-1',
        normalized_domain: 'mystore.com',
        status: 'COMPLETE',
        source: 'MONITOR',
        score_total: 92,
        score_delivery: 90,
        score_security: 94,
        grade: 'A',
        created_at: new Date('2026-12-08T10:00:00Z'),
        completed_at: new Date('2026-12-08T10:01:00Z'),
        scan_checks: [
          { check_type: 'SPF', status: 'PASS', score: 20 },
          { check_type: 'DMARC', status: 'PASS', score: 25 },
        ],
        findings: [
          {
            id: 'f-3',
            title: 'DNSSEC not enabled',
            severity: 'LOW',
            detail: 'No DS record',
            scan_checks: { check_type: 'DNSSEC' },
          },
          {
            id: 'f-4',
            title: 'TLS-RPT missing',
            severity: 'LOW',
            detail: 'No _smtp._tls record',
            scan_checks: { check_type: 'TLS_RPT' },
          },
        ],
      },
    ]);

    const res = await service.compareUserScans(
      'scan-old',
      'scan-new',
      'user-1',
    );

    expect(res.deltas).toEqual({ total: 28, delivery: 32, security: 24 });
    expect(res.findingsDiff.resolved).toHaveLength(1);
    expect(res.findingsDiff.resolved[0].title).toBe('Missing DMARC record');
    expect(res.findingsDiff.added).toHaveLength(1);
    expect(res.findingsDiff.added[0].title).toBe('TLS-RPT missing');
    expect(res.findingsDiff.unchanged).toHaveLength(1);
    expect(res.findingsDiff.unchanged[0].title).toBe('DNSSEC not enabled');
    expect(res.checkMatrix).toEqual([
      {
        checkType: 'SPF',
        baselineStatus: 'PASS',
        targetStatus: 'PASS',
        baselineScore: 20,
        targetScore: 20,
        changed: false,
      },
      {
        checkType: 'DMARC',
        baselineStatus: 'FAIL',
        targetStatus: 'PASS',
        baselineScore: 0,
        targetScore: 25,
        changed: true,
      },
    ]);
  });

  it('rejects comparing scans from different domains', async () => {
    const { service, prisma } = buildService({});
    (prisma.scans.findMany as jest.Mock).mockResolvedValue([
      {
        id: 'scan-1',
        user_id: 'user-1',
        normalized_domain: 'a.com',
        scan_checks: [],
        findings: [],
      },
      {
        id: 'scan-2',
        user_id: 'user-1',
        normalized_domain: 'b.com',
        scan_checks: [],
        findings: [],
      },
    ]);

    await expect(
      service.compareUserScans('scan-1', 'scan-2', 'user-1'),
    ).rejects.toThrow('Scans must belong to the same domain to compare.');
  });
});
