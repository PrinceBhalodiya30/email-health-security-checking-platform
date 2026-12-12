import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  buildWeeklySummaryText,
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
  function build(recentUserIds: string[], users: string[]) {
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
          .mockResolvedValue(recentUserIds.map((user_id) => ({ user_id }))),
        create: jest.fn().mockResolvedValue({ id: 'log' }),
        update: jest.fn().mockResolvedValue({}),
      },
      domains: { findMany: jest.fn().mockResolvedValue([]) },
      dmarc_report_records: { groupBy: jest.fn().mockResolvedValue([]) },
      scans: { findFirst: jest.fn().mockResolvedValue(null) },
    };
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
