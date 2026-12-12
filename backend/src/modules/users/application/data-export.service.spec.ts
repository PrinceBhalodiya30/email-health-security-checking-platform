import { HttpException } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { DataExportService, EXPORT_LIMITS } from './data-export.service';

const USER = 'user-1';
const D = new Date('2026-01-01T00:00:00.000Z');

function makePrisma(over: Record<string, unknown> = {}) {
  return {
    users: {
      findFirstOrThrow: jest.fn().mockResolvedValue({
        id: USER,
        email: 'a@example.com',
        name: 'A',
        company_name: null,
        role: 'USER',
        marketing_opt_in: false,
        email_verified_at: D,
        last_login_at: D,
        created_at: D,
        updated_at: D,
      }),
    },
    workspace_memberships: {
      findMany: jest.fn().mockResolvedValue([
        {
          role: 'OWNER',
          joined_at: D,
          workspace: { id: 'w1', name: 'W', workspace_type: 'PERSONAL' },
        },
      ]),
    },
    domains: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'd1',
          name: 'example.com',
          workspace_id: 'w1',
          created_at: D,
          verified_at: D,
          verification_status: 'VERIFIED',
          verification_method: 'DNS_TXT',
          current_score: 80,
          current_grade: 'B',
          last_scanned_at: D,
          deleted_at: null,
        },
      ]),
    },
    monitoring_domains: {
      findMany: jest.fn().mockResolvedValue([
        {
          domain_id: 'd1',
          active: true,
          status: 'ACTIVE',
          interval_hours: 24,
          last_scanned_at: D,
          created_at: D,
        },
      ]),
    },
    scans: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 's1',
          normalized_domain: 'example.com',
          domain_id: 'd1',
          source: 'WEB',
          status: 'COMPLETED',
          score_total: 80,
          score_delivery: 70,
          score_security: 90,
          grade: 'B',
          created_at: D,
          completed_at: D,
          scan_checks: [{ check_type: 'SPF', status: 'PASS', score: 10 }],
        },
      ]),
    },
    alerts: { findMany: jest.fn().mockResolvedValue([]) },
    notification_preferences: {
      findUnique: jest.fn().mockResolvedValue({
        email_enabled: true,
        critical_alerts: true,
        warning_alerts: true,
        daily_summary: false,
        weekly_summary: true,
        slack_enabled: true,
        teams_enabled: false,
        slack_webhook_url_encrypted: 'CIPHERTEXT-SECRET',
        teams_webhook_url_encrypted: null,
      }),
    },
    sessions: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'sess1',
          user_agent: 'UA',
          created_at: D,
          last_seen_at: D,
          expires_at: D,
          revoked_at: null,
        },
      ]),
    },
    audit_logs: {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({}),
    },
    dmarc_sender_decisions: { findMany: jest.fn().mockResolvedValue([]) },
    ...over,
  };
}

function build(prisma = makePrisma(), allowed = true) {
  const rateLimit = {
    consume: jest.fn().mockResolvedValue({
      allowed,
      current: 1,
      limit: 3,
      retryAfterSeconds: 60,
    }),
  };
  const service = new DataExportService(
    prisma as unknown as PrismaService,
    rateLimit as unknown as RateLimitService,
  );
  return { service, prisma, rateLimit };
}

describe('DataExportService', () => {
  it('scopes every query to the requesting user', async () => {
    const { service, prisma } = build();
    await service.buildExport(USER);

    const where = (m: keyof ReturnType<typeof makePrisma>, fn = 'findMany') =>
      JSON.stringify(
        (
          (prisma[m] as Record<string, jest.Mock>)[fn].mock.calls as {
            where: unknown;
          }[][]
        )[0][0].where,
      );
    for (const table of [
      'workspace_memberships',
      'domains',
      'monitoring_domains',
      'scans',
      'alerts',
      'sessions',
      'dmarc_sender_decisions',
    ] as const) {
      expect(where(table)).toBe(JSON.stringify({ user_id: USER }));
    }
    expect(where('users', 'findFirstOrThrow')).toContain(USER);
    expect(where('notification_preferences', 'findUnique')).toBe(
      JSON.stringify({ user_id: USER }),
    );
    expect(where('audit_logs')).toBe(
      JSON.stringify({
        OR: [{ actor_user_id: USER }, { entity_type: 'user', entity_id: USER }],
      }),
    );
  });

  it('never exports secrets: webhook ciphertext, token or IP hashes', async () => {
    const { service } = build();
    const json = JSON.stringify(await service.buildExport(USER));
    expect(json).not.toContain('CIPHERTEXT-SECRET');
    expect(json).not.toMatch(/token_hash|ip_hash|webhook_url|refresh_token/i);
    const data = await service.buildExport(USER);
    expect(data.notificationPreferences).toMatchObject({
      slackWebhookConfigured: true,
      teamsWebhookConfigured: false,
    });
    expect(data.domains[0]).toMatchObject({
      verification: { status: 'VERIFIED' },
      monitoring: { intervalHours: 24 },
    });
    expect(data.scans[0]).toMatchObject({
      checks: [{ type: 'SPF', status: 'PASS', score: 10 }],
    });
  });

  it('caps sections and flags truncation', async () => {
    const rows = Array.from({ length: EXPORT_LIMITS.alerts + 1 }, (_, i) => ({
      id: `a${i}`,
      domain_id: null,
      type: 'X',
      severity: 'LOW',
      title: 't',
      status: 'SENT',
      lifecycle_status: 'OPEN',
      created_at: D,
      acknowledged_at: null,
      resolved_at: null,
    }));
    const prisma = makePrisma({
      alerts: { findMany: jest.fn().mockResolvedValue(rows) },
    });
    const { service } = build(prisma);
    const data = await service.buildExport(USER);
    expect(data.alerts).toHaveLength(EXPORT_LIMITS.alerts);
    expect(data.truncated.alerts).toBe(true);
    expect(data.truncated.scans).toBe(false);
  });

  it('rate-limits per user and audits a successful export', async () => {
    const { service, prisma, rateLimit } = build();
    await service.exportForUser(USER);
    expect(rateLimit.consume).toHaveBeenCalledWith(
      `ratelimit:user_export:${USER}`,
      3,
      86400,
    );
    expect(prisma.audit_logs.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        actor_user_id: USER,
        action: 'user.data_exported',
      }) as unknown,
    });
  });

  it('returns 429 without building or auditing when over the limit', async () => {
    const { service, prisma } = build(makePrisma(), false);
    await expect(service.exportForUser(USER)).rejects.toBeInstanceOf(
      HttpException,
    );
    expect(prisma.users.findFirstOrThrow).not.toHaveBeenCalled();
    expect(prisma.audit_logs.create).not.toHaveBeenCalled();
  });
});
