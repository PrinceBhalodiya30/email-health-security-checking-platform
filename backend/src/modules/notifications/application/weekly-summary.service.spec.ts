import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  buildWeeklySummaryText,
  isoWeekStart,
  WeeklySummaryService,
} from './weekly-summary.service';

describe('buildWeeklySummaryText', () => {
  it('includes score, grade, change, unread alerts and real DMARC data', () => {
    const text = buildWeeklySummaryText([
      {
        name: 'a.com',
        score: 82,
        grade: 'B',
        scoreDelta: -6,
        unreadAlerts: 2,
        dmarc: { totalMessages: 1200, passRate: 97.5 },
      },
    ]);
    expect(text).toContain('a.com: score 82/100 (grade B), -6 this week');
    expect(text).toContain('2 unread alerts');
    expect(text).toContain('DMARC: 1200 messages, 97.5% pass');
  });

  it('never invents DMARC figures when no report data exists', () => {
    const text = buildWeeklySummaryText([
      {
        name: 'a.com',
        score: null,
        grade: null,
        scoreDelta: null,
        unreadAlerts: 1,
        dmarc: null,
      },
    ]);
    expect(text).toContain('no aggregate report data');
    expect(text).toContain('not yet scored');
    expect(text).toContain('1 unread alert;');
    expect(text).not.toMatch(/\d+% pass/);
  });
});

describe('WeeklySummaryService', () => {
  function build(
    recentUserIds: string[],
    users: string[],
    recentStatus: 'SENT' | 'FAILED' | 'QUEUED' = 'SENT',
    queuedAgeMs = 0,
  ) {
    const prefs = users.map((id) => ({
      user_id: id,
      users: { id, email: `${id}@example.com` },
    }));
    const findPrefs = jest
      .fn()
      .mockResolvedValueOnce(prefs)
      .mockResolvedValue([]);
    const sendEmail = jest.fn().mockResolvedValue({
      accepted: true,
      status: 'SENT',
      providerMessageId: 'm',
    });
    const prisma = {
      notification_preferences: { findMany: findPrefs },
      notification_logs: {
        findMany: jest
          .fn()
          .mockImplementation(({ where }: { where: { user_id: string } }) =>
            Promise.resolve(
              recentUserIds
                .filter((id) => id === where.user_id)
                .map((id) => ({
                  id: `old-${id}`,
                  status: recentStatus,
                  updated_at: new Date(Date.now() - queuedAgeMs),
                })),
            ),
          ),
        create: jest.fn().mockResolvedValue({ id: 'log' }),
        update: jest.fn().mockResolvedValue({}),
      },
      domains: { findMany: jest.fn().mockResolvedValue([]) },
      dmarc_report_records: { groupBy: jest.fn().mockResolvedValue([]) },
      scans: { findFirst: jest.fn().mockResolvedValue(null) },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn(),
    };
    prisma.$transaction.mockImplementation((cb: (tx: unknown) => unknown) =>
      Promise.resolve(cb(prisma)),
    );
    const service = new WeeklySummaryService(
      prisma as unknown as PrismaService,
      { sendEmail },
    );
    return { service, sendEmail, prisma };
  }

  it('skips users who already received a summary in the window (no duplicates)', async () => {
    const { service, sendEmail } = build(['u1'], ['u1', 'u2']);
    expect(await service.sendAll(100)).toBe(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ to: 'u2@example.com' }),
    );
  });

  it('retries a FAILED row within the same week by re-queueing it (no second row)', async () => {
    const { service, sendEmail, prisma } = build(['u1'], ['u1'], 'FAILED');
    expect(await service.sendAll(100)).toBe(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(prisma.notification_logs.create).not.toHaveBeenCalled();
    expect(prisma.notification_logs.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'old-u1' } }),
    );
  });

  it('does not resend while a fresh QUEUED claim exists, but retries a stale one', async () => {
    const fresh = build(['u1'], ['u1'], 'QUEUED', 1000);
    expect(await fresh.service.sendAll(100)).toBe(0);
    const stale = build(['u1'], ['u1'], 'QUEUED', 2 * 3_600_000);
    expect(await stale.service.sendAll(100)).toBe(1);
  });

  it('serialises the weekly claim with a per-user advisory lock', async () => {
    const { service, prisma } = build([], ['u1']);
    await service.sendAll(100);
    expect(prisma.$executeRaw).toHaveBeenCalledTimes(1);
    expect(isoWeekStart(new Date('2026-12-23T10:00:00Z')).toISOString()).toBe(
      '2026-12-21T00:00:00.000Z',
    );
  });

  it('pages through every opted-in user instead of stopping at the batch size', async () => {
    const { service, sendEmail, prisma } = build([], ['u1', 'u2', 'u3']);
    // page size 2 -> first page full, so a second page is requested
    prisma.notification_preferences.findMany
      .mockReset()
      .mockResolvedValueOnce(
        ['u1', 'u2'].map((id) => ({
          user_id: id,
          users: { id, email: `${id}@example.com` },
        })),
      )
      .mockResolvedValueOnce([
        { user_id: 'u3', users: { id: 'u3', email: 'u3@example.com' } },
      ]);
    expect(await service.sendAll(2)).toBe(3);
    expect(sendEmail).toHaveBeenCalledTimes(3);
  });

  it('only queries users with the summary preference enabled (opt-out honoured)', async () => {
    const { service, prisma } = build([], []);
    await service.sendAll(100);
    expect(prisma.notification_preferences.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          weekly_summary: true,
          email_enabled: true,
        }) as unknown,
      }),
    );
  });

  it('uses the latest completed scan for score/grade (domains.current_score is not maintained by monitoring)', async () => {
    const { service, prisma } = build([], []);
    prisma.domains.findMany.mockResolvedValue([
      {
        id: 'd1',
        name: 'a.com',
        current_score: null,
        current_grade: null,
        alerts: [],
      },
    ]);
    // latest scan, then the baseline lookups (before / within the window)
    prisma.scans.findFirst
      .mockResolvedValueOnce({ score_total: 90 }) // baseline: older than 7d
      .mockResolvedValueOnce({ score_total: 95, grade: 'A' }); // latest
    const [domain] = await service.collectDomains('u1');
    expect(domain).toEqual(
      expect.objectContaining({ score: 95, grade: 'A', scoreDelta: 5 }),
    );
  });
});
