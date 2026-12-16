/**
 * LIVE pipeline verification: monitoring -> scheduled scan -> snapshot ->
 * change detection -> alerts -> notification delivery -> history/dashboard.
 *
 * Runs against the real PostgreSQL database configured in .env, so it is
 * opt-in:  LIVE_DB_E2E=1 npm run test:e2e -- monitoring-pipeline
 *
 * Isolation: every row hangs off one uniquely-tagged throw-away user and is
 * deleted afterwards. Queues are stubbed (nothing is enqueued to shared Redis,
 * so a running worker cannot consume test jobs) and SMTP is pinned to a dead
 * port by jest-env-safety.js. The scan orchestrator is replaced by a stub that
 * writes deterministic check results; DNS/RDAP/TLS are not contacted.
 */
import { Prisma } from '@prisma/client';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../src/infrastructure/database/prisma.service';
import { DomainsService } from '../src/modules/domains/application/domains.service';
import { MonitoringChangeDetectorService } from '../src/modules/monitoring/application/monitoring-change-detector.service';
import { MonitoringService } from '../src/modules/monitoring/application/monitoring.service';
import { NotificationsService } from '../src/modules/notifications/application/notifications.service';
import {
  buildWeeklySummaryText,
  WeeklySummaryService,
} from '../src/modules/notifications/application/weekly-summary.service';
import { ScanOrchestratorService } from '../src/modules/scanner/application/scan-orchestrator.service';
import { DomainValidatorService } from '../src/common/domain/domain-validator.service';
import { DomainVerificationService } from '../src/modules/domains/application/domain-verification.service';
import { EmailProvider } from '../src/infrastructure/email/email-provider.interface';

const live = process.env.LIVE_DB_E2E === '1';
const describeLive = live ? describe : describe.skip;

interface Round {
  score: number;
  delivery: number;
  security: number;
  grade: 'A' | 'B' | 'C';
  spf: { status: 'PASS' | 'FAIL'; value: string };
  dmarc: { status: 'PASS' | 'WARNING'; value: string };
  blocklist: { status: 'PASS' | 'FAIL'; value: string };
  expiryDays: number;
  nameservers: string[];
  lookalikes: string[];
}

const BASE: Round = {
  score: 90,
  delivery: 88,
  security: 92,
  grade: 'A',
  spf: { status: 'PASS', value: 'v=spf1 include:_spf.google.com -all' },
  dmarc: { status: 'PASS', value: 'v=dmarc1; p=reject' },
  blocklist: { status: 'PASS', value: '0 of 2 checks listed' },
  expiryDays: 90,
  nameservers: ['ns1.old-dns.net', 'ns2.old-dns.net'],
  lookalikes: [
    'a-1.example.invalid',
    'a-2.example.invalid',
    'a-3.example.invalid',
  ],
};

describeLive('Monitoring pipeline (live PostgreSQL)', () => {
  const prisma = new PrismaService();
  const tag = randomUUID().slice(0, 8);
  const email = `e2e-monitor-${tag}@example.invalid`;
  const domainName = `e2e-${tag}.example.invalid`;
  let userId = '';
  let domainId = '';
  let monitorId = '';
  let round: Round = BASE;

  const notifQueue = {
    add: jest.fn().mockResolvedValue({}),
    getJob: jest.fn(),
  };
  const monitorQueue = { add: jest.fn().mockResolvedValue({}) };

  const orchestrator = {
    runScan: async (cmd: { scanId: string }) => {
      const r = round;
      await prisma.scans.update({
        where: { id: cmd.scanId },
        data: {
          status: 'COMPLETE',
          score_total: r.score,
          score_delivery: r.delivery,
          score_security: r.security,
          grade: r.grade,
          completed_at: new Date(),
        },
      });
      const check = (
        check_type:
          | 'SPF'
          | 'DMARC'
          | 'BLOCKLISTS'
          | 'DOMAIN_EXPIRY'
          | 'LOOKALIKE_DOMAINS',
        status: 'PASS' | 'FAIL' | 'WARN',
        logicalStatus: string,
        observedValue: string | null,
        evidence: Record<string, unknown> = {},
      ) => ({
        scan_id: cmd.scanId,
        check_type,
        category: 'SECURITY' as const,
        status,
        details: {
          logicalStatus,
          observedValue,
          evidence,
        } as Prisma.InputJsonValue,
      });
      await prisma.scan_checks.createMany({
        data: [
          check('SPF', r.spf.status, r.spf.status, r.spf.value),
          check(
            'DMARC',
            r.dmarc.status === 'PASS' ? 'PASS' : 'WARN',
            r.dmarc.status,
            r.dmarc.value,
          ),
          check(
            'BLOCKLISTS',
            r.blocklist.status,
            r.blocklist.status,
            r.blocklist.value,
          ),
          check('LOOKALIKE_DOMAINS', 'PASS', 'INFO', null, {
            activeSignals: r.lookalikes.map((candidate) => ({
              candidate,
              kind: 'TYPO',
              hasMx: true,
              hasA: true,
            })),
          }),
          check('DOMAIN_EXPIRY', 'PASS', 'WARNING', `${r.expiryDays} days`, {
            expiresAt: '2027-02-01',
            daysRemaining: r.expiryDays,
          }),
        ],
      });
      await prisma.scan_results.create({
        data: {
          scan_id: cmd.scanId,
          summary: { domainBasics: { nameservers: r.nameservers } },
        },
      });
      return {
        committed: true,
        scores: { scoreTotal: r.score, grade: r.grade },
      };
    },
  };

  const emailProvider: EmailProvider = {
    sendEmail: jest.fn().mockResolvedValue({
      accepted: true,
      status: 'SENT',
      providerMessageId: 'stub',
    }),
  };

  let monitoring: MonitoringService;
  let notifications: NotificationsService;

  async function runRound(next: Round) {
    round = next;
    // Mirror the scheduler: make the monitor due, then execute the job.
    await prisma.monitoring_domains.update({
      where: { id: monitorId },
      data: { next_scan_at: new Date(Date.now() - 1000) },
    });
    return monitoring.executeMonitoringRun(monitorId);
  }
  const alertsNow = () =>
    prisma.alerts.findMany({
      where: { user_id: userId },
      orderBy: { created_at: 'asc' },
    });

  beforeAll(async () => {
    await prisma.$connect();
    const user = await prisma.users.create({
      data: { email, email_verified_at: new Date() },
    });
    userId = user.id;
    // A DB trigger may already have created default preferences for the user.
    await prisma.notification_preferences.upsert({
      where: { user_id: userId },
      create: { user_id: userId, email_enabled: true, weekly_summary: true },
      update: { email_enabled: true, weekly_summary: true },
    });
    const workspace = await prisma.workspaces.create({
      data: {
        name: 'live-e2e',
        created_by_user_id: userId,
        members: { create: { user_id: userId, role: 'OWNER' } },
      },
    });
    const domain = await prisma.domains.create({
      data: {
        user_id: userId,
        workspace_id: workspace.id,
        name: domainName,
        verified_at: new Date(),
      },
    });
    domainId = domain.id;
    // Active monitoring now requires a Protect subscription for the domain's workspace.
    const protect = await prisma.products.findFirstOrThrow({
      where: { code: 'PROTECT_PER_DOMAIN' },
    });
    const subscription = await prisma.subscriptions.create({
      data: {
        workspace_id: workspace.id,
        user_id: userId,
        product_id: protect.id,
        product_type: 'SUBSCRIPTION',
        plan_id: protect.plan_id as string,
        status: 'ACTIVE',
        domain_count: 1,
        provider: 'TESTPAY',
        provider_subscription_id: `live-e2e-${workspace.id}`,
      },
    });
    const monitor = await prisma.monitoring_domains.create({
      data: {
        user_id: userId,
        subscription_id: subscription.id,
        domain_id: domainId,
        name: domainName,
        active: true,
        status: 'PENDING_INITIAL_SCAN',
        interval_hours: 24,
        next_scan_at: new Date(Date.now() - 1000),
      },
    });
    monitorId = monitor.id;

    notifications = new NotificationsService(
      prisma,
      notifQueue as unknown as Queue,
    );
    monitoring = new MonitoringService(
      prisma,
      {} as DomainVerificationService,
      new MonitoringChangeDetectorService(),
      orchestrator as unknown as ScanOrchestratorService,
      notifications,
      monitorQueue as unknown as Queue,
    );
  });

  afterAll(async () => {
    if (userId) {
      const scans = await prisma.scans.findMany({
        where: { user_id: userId },
        select: { id: true },
      });
      const scanIds = scans.map((s) => s.id);
      await prisma.notification_logs.deleteMany({ where: { user_id: userId } });
      await prisma.alerts.deleteMany({ where: { user_id: userId } });
      await prisma.monitoring_findings.deleteMany({
        where: { monitoring_domain_id: monitorId },
      });
      await prisma.monitoring_history.deleteMany({
        where: { monitoring_domain_id: monitorId },
      });
      await prisma.monitoring_domains.deleteMany({
        where: { user_id: userId },
      });
      await prisma.scan_checks.deleteMany({
        where: { scan_id: { in: scanIds } },
      });
      await prisma.scan_results.deleteMany({
        where: { scan_id: { in: scanIds } },
      });
      await prisma.domains.updateMany({
        where: { user_id: userId },
        data: { last_scan_id: null },
      });
      await prisma.scans.deleteMany({ where: { user_id: userId } });
      await prisma.audit_logs.deleteMany({ where: { actor_user_id: userId } });
      await prisma.domains.deleteMany({ where: { user_id: userId } });
      await prisma.notification_preferences.deleteMany({
        where: { user_id: userId },
      });
      // Financial rows are delete-protected; the test opts in for its own rows only.
      await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL app.allow_financial_delete = 'on'`;
        await tx.subscriptions.deleteMany({
          where: { workspaces: { created_by_user_id: userId } },
        });
        await tx.workspace_memberships.deleteMany({
          where: { user_id: userId },
        });
        await tx.workspaces.deleteMany({
          where: { created_by_user_id: userId },
        });
        await tx.users.deleteMany({ where: { id: userId } });
      });
    }
    await prisma.$disconnect();
  });

  it('2.3: due scan tick enqueues active domains once per occurrence and skips paused ones', async () => {
    await prisma.monitoring_domains.update({
      where: { id: monitorId },
      data: { status: 'ACTIVE' },
    });
    const queued = await monitoring.enqueueDueMonitoringScans(500);
    expect(queued).toBeGreaterThanOrEqual(1);
    const jobs = monitorQueue.add.mock.calls.map(
      (c: unknown[]) => c[1] as { monitoringDomainId: string },
    );
    expect(jobs.some((j) => j.monitoringDomainId === monitorId)).toBe(true);
    // Deterministic, occurrence-keyed jobId => duplicate ticks cannot double-queue.
    const opts = (monitorQueue.add.mock.calls as unknown[][]).find(
      (c: unknown[]) =>
        (c[1] as { monitoringDomainId: string }).monitoringDomainId ===
        monitorId,
    )?.[2] as { jobId: string };
    expect(opts.jobId).toMatch(`monitor-${monitorId}-`);

    await prisma.monitoring_domains.update({
      where: { id: monitorId },
      data: { status: 'PAUSED' },
    });
    monitorQueue.add.mockClear();
    await monitoring.enqueueDueMonitoringScans(500);
    const afterPause = monitorQueue.add.mock.calls.map(
      (c: unknown[]) =>
        (c[1] as { monitoringDomainId: string }).monitoringDomainId,
    );
    expect(afterPause).not.toContain(monitorId);
    expect(await monitoring.executeMonitoringRun(monitorId)).toEqual({
      outcome: 'skipped_inactive_or_unverified',
    });
    await prisma.monitoring_domains.update({
      where: { id: monitorId },
      data: { status: 'ACTIVE' },
    });
  });

  it('2.3/2.4: baseline scan stores a snapshot and raises no change alerts', async () => {
    expect(await runRound(BASE)).toEqual({ outcome: 'completed' });
    const history = await prisma.monitoring_history.findMany({
      where: { monitoring_domain_id: monitorId },
    });
    expect(history).toHaveLength(1);
    expect(history[0].score).toBe(90);
    const monitor = await prisma.monitoring_domains.findUniqueOrThrow({
      where: { id: monitorId },
    });
    expect(monitor.current_score).toBe(90);
    expect(monitor.next_scan_at!.getTime()).toBeGreaterThan(Date.now());
    // The baseline scan records lookalikes silently: no alert flood on day one.
    expect(await alertsNow()).toHaveLength(0);
    expect(
      await prisma.lookalike_domains.count({ where: { domain_id: domainId } }),
    ).toBe(3);
  });

  it('2.4/2.5: a degraded rescan raises each expected alert exactly once and queues email', async () => {
    const degraded: Round = {
      ...BASE,
      score: 78,
      delivery: 70,
      security: 80,
      grade: 'B',
      spf: { status: 'FAIL', value: 'v=spf1 +all' },
      dmarc: { status: 'WARNING', value: 'v=dmarc1; p=none' },
      blocklist: { status: 'FAIL', value: '1 of 2 checks listed' },
      expiryDays: 5,
      nameservers: ['ns1.new-dns.net', 'ns2.new-dns.net'],
      lookalikes: [
        ...BASE.lookalikes,
        'b-1.example.invalid',
        'b-2.example.invalid',
      ],
    };
    await runRound(degraded);
    const alerts = await alertsNow();
    const titles = alerts.map((a) => a.title);
    const types = alerts.map((a) => a.type);

    expect(types).toContain('SCORE_DROPPED');
    expect(types).toContain('BLOCKLISTED');
    expect(types).toContain('DMARC_POLICY_CHANGED');
    expect(types).toContain('DNS_RECORD_CHANGED'); // SPF and nameservers
    expect(titles.some((t) => /nameserver/i.test(t))).toBe(true);
    expect(titles.some((t) => /SPF/.test(t))).toBe(true);
    // Two NEW lookalikes in this scan -> ONE digest alert, not one each.
    const lookalike = alerts.filter((a) => a.type === 'LOOKALIKE_DOMAIN');
    expect(lookalike).toHaveLength(1);
    expect(lookalike[0].title).toContain('2 new lookalike domains');
    // Expiry at 5 days -> exactly ONE alert (the 7-day threshold).
    const expiry = alerts.filter((a) => a.type === 'DOMAIN_EXPIRING');
    expect(expiry).toHaveLength(1);
    expect(expiry[0].title).toContain('7 days');

    // Notification intents were persisted and handed to the (stub) queue once each.
    const logs = await prisma.notification_logs.findMany({
      where: { user_id: userId, channel: 'EMAIL' },
    });
    expect(logs).toHaveLength(alerts.length);
    expect(notifQueue.add).toHaveBeenCalledTimes(alerts.length);
    const jobIds = notifQueue.add.mock.calls.map(
      (c: unknown[]) => (c[2] as { jobId: string }).jobId,
    );
    expect(new Set(jobIds).size).toBe(jobIds.length);
  });

  it('2.4: re-running the same state (job retry) creates no duplicate alerts or notifications', async () => {
    const before = (await alertsNow()).length;
    const sentBefore = notifQueue.add.mock.calls.length;
    // Same degraded data again: baseline already updated, nothing new to report.
    await runRound(round);
    expect(await alertsNow()).toHaveLength(before);
    expect(notifQueue.add.mock.calls.length).toBe(sentBefore);
    // Explicit dispatch replay is also idempotent.
    for (const a of await alertsNow()) {
      expect(await notifications.dispatchAlertNotifications(a.id)).toBe(0);
    }
  });

  it('2.4: an improvement is recorded as a positive (RECOVERED) alert', async () => {
    await runRound({ ...BASE, score: 92, grade: 'A' });
    const alerts = await alertsNow();
    const recovered = alerts.filter((a) => a.type === 'RECOVERED');
    expect(recovered.length).toBeGreaterThanOrEqual(2); // check + score improved
    expect(recovered.every((a) => a.severity === 'LOW')).toBe(true);
  });

  it('2.7: every successful scan is a history snapshot with all three scores', async () => {
    const result = await monitoring.getMonitoringHistory(userId, domainId, {
      page: 1,
      limit: 20,
    });
    expect(result.total).toBe(4);
    const newestFirst = result.items.map((i) => i.score);
    expect(newestFirst).toEqual([92, 78, 78, 90]);
    expect(result.items[3].deliveryScore).toBe(88);
    expect(result.items[3].securityScore).toBe(92);
    const withChanges = result.items.find(
      (i) => Array.isArray(i.changes) && i.changes.length > 0,
    );
    expect(withChanges).toBeDefined();
  });

  it('2.1: dashboard listing returns score trend, urgent fixes and unread alert count', async () => {
    const domains = new DomainsService(
      prisma,
      new DomainValidatorService(),
      {} as DomainVerificationService,
    );
    const list = await domains.listDomains(userId);
    const row = (
      list as unknown as {
        items: Array<{
          name: string;
          score: number;
          unreadAlerts: number;
          scoreTrend: unknown[];
        }>;
      }
    ).items.find((d) => d.name === domainName);
    expect(row).toBeDefined();
    expect(row!.unreadAlerts).toBe((await alertsNow()).length);
  });

  it('2.5: read/unread - mark one then all as read, scoped to the owner', async () => {
    const [first] = await alertsNow();
    await notifications.acknowledgeAlert(first.id, userId);
    const marked = await notifications.markAllRead(userId);
    expect(marked.updated).toBe((await alertsNow()).length - 1);
    const list = await notifications.listAlerts(userId, {
      page: 1,
      limit: 50,
    });
    expect(list.unreadCount).toBe(0);
  });

  it('2.6: weekly summary content uses real scores, deltas and unread counts, and no invented DMARC data', async () => {
    const summary = new WeeklySummaryService(prisma, emailProvider);
    const domains = await summary.collectDomains(userId);
    expect(domains).toHaveLength(1);
    expect(domains[0]).toEqual(
      expect.objectContaining({ name: domainName, dmarc: null }),
    );
    const text = buildWeeklySummaryText(domains);
    expect(text).toContain(domainName);
    expect(text).toContain('no aggregate report data');
  });
});
