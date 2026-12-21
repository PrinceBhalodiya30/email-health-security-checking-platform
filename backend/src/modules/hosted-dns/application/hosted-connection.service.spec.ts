/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await, @typescript-eslint/unbound-method */
import { Prisma } from '@prisma/client';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { NotificationsService } from '../../notifications/application/notifications.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { HostedConnectionService } from './hosted-connection.service';
import { HostedDnsService } from './hosted-dns.service';

const nx = () => Promise.reject(new DnsLookupError('NXDOMAIN', 'x'));

function build(
  dns: {
    cname?: () => Promise<string[]>;
    txt?: (h: string) => Promise<string[][]>;
  },
  history: Array<'CONNECTED' | 'MISSING' | 'ERROR'>,
) {
  const checks: any[] = history.map((s, i) => ({ id: `c${i}`, status: s }));
  const alerts: any[] = [];
  const prisma = {
    hosted_connection_checks: {
      findFirst: jest.fn(
        async () =>
          [...checks].reverse().find((c) => c.status === 'CONNECTED') ?? null,
      ),
      create: jest.fn(async ({ data }: any) => {
        checks.push({ id: `c${checks.length}`, ...data });
      }),
    },
    alerts: {
      create: jest.fn(async ({ data }: any) => {
        if (alerts.some((a) => a.dedupe_key === data.dedupe_key)) {
          throw new Prisma.PrismaClientKnownRequestError('dup', {
            code: 'P2002',
            clientVersion: 'x',
          });
        }
        alerts.push(data);
        return { id: `a${alerts.length}` };
      }),
    },
  } as unknown as PrismaService;
  const hosted = new HostedDnsService(
    prisma,
    {} as WorkspaceAccessService,
    { get: (_k: string, d: unknown) => d } as unknown as ConfigService,
    {} as DnsResolver,
  );
  const notifications = {
    dispatchAlertNotifications: jest.fn(),
  } as unknown as NotificationsService;
  const resolver = {
    resolveCname: dns.cname ?? nx,
    resolveTxt: dns.txt ?? nx,
  } as unknown as DnsResolver;
  const service = new HostedConnectionService(
    prisma,
    hosted,
    notifications,
    resolver,
  );
  return { service, alerts, notifications, checks };
}

const label = 'a1b2c3d4e5f6a7b8c9d0';
const record = (kind: 'DMARC' | 'SPF') =>
  ({
    id: 'r1',
    kind,
    hosted_label: label,
    domain_id: 'd1',
    created_by_user_id: 'u1',
    domain: { name: 'shop.example' },
  }) as any;
const hostedDmarc = `${label}._dmarc.hosted.domainpulse.example`;
const hostedSpf = `${label}._spf.hosted.domainpulse.example`;

describe('hosted connection monitoring (4.10)', () => {
  it('DMARC: CNAME to our host (any case, trailing dot) is CONNECTED', async () => {
    const { service } = build(
      { cname: async () => [`${hostedDmarc.toUpperCase()}.`] },
      [],
    );
    expect((await service.probe(record('DMARC'))).status).toBe('CONNECTED');
  });
  it('DMARC: removed record is MISSING; a direct TXT record or other CNAME is MISPOINTED', async () => {
    expect((await build({}, []).service.probe(record('DMARC'))).status).toBe(
      'MISSING',
    );
    expect(
      (
        await build(
          { cname: async () => ['other.example.'] },
          [],
        ).service.probe(record('DMARC'))
      ).status,
    ).toBe('MISPOINTED');
    const direct = build(
      { cname: nx, txt: async () => [['v=DMARC1; p=none']] },
      [],
    );
    expect((await direct.service.probe(record('DMARC'))).status).toBe(
      'MISPOINTED',
    );
  });
  it('SPF: redirect to our host is CONNECTED; own record is MISPOINTED; none is MISSING', async () => {
    expect(
      (
        await build(
          { txt: async () => [[`v=spf1 redirect=${hostedSpf}`]] },
          [],
        ).service.probe(record('SPF'))
      ).status,
    ).toBe('CONNECTED');
    expect(
      (
        await build(
          { txt: async () => [['v=spf1 include:x.example ~all']] },
          [],
        ).service.probe(record('SPF'))
      ).status,
    ).toBe('MISPOINTED');
    expect(
      (
        await build(
          { txt: async () => [['google-site-verification=abc']] },
          [],
        ).service.probe(record('SPF'))
      ).status,
    ).toBe('MISSING');
  });
  it('DNS timeouts are inconclusive ERROR, never an outage', async () => {
    const t = build(
      { cname: () => Promise.reject(new DnsLookupError('TIMEOUT', 't')) },
      ['CONNECTED'],
    );
    const r = await t.service.checkRecord(record('DMARC'));
    expect(r.status).toBe('ERROR');
    expect(t.alerts).toHaveLength(0);
  });
  it('raises ONE urgent alert when a previously connected record disappears, and not again on later days', async () => {
    const t = build({}, ['CONNECTED']);
    await t.service.checkRecord(record('DMARC'));
    await t.service.checkRecord(record('DMARC'));
    await t.service.checkRecord(record('DMARC'));
    expect(t.alerts).toHaveLength(1);
    expect(t.alerts[0]).toMatchObject({
      type: 'HOSTED_CONNECTION_LOST',
      severity: 'CRITICAL',
      domain_id: 'd1',
    });
    expect(t.notifications.dispatchAlertNotifications).toHaveBeenCalledTimes(1);
  });
  it('a record that never connected is a setup gap, not a lost connection', async () => {
    const t = build({}, ['MISSING']);
    await t.service.checkRecord(record('DMARC'));
    expect(t.alerts).toHaveLength(0);
  });
  it('a new outage after reconnecting alerts again', async () => {
    const t = build({}, ['CONNECTED']);
    await t.service.checkRecord(record('DMARC')); // outage 1
    t.checks.push({ id: 'cX', status: 'CONNECTED' }); // reconnected later
    await t.service.checkRecord(record('DMARC')); // outage 2
    expect(t.alerts).toHaveLength(2);
  });

  describe('live "Check now"', () => {
    it('checks the authorised record, stores the result and returns a plain status', async () => {
      const t = build({ cname: async () => [hostedDmarc] }, []);
      const spy = jest
        .spyOn(HostedDnsService.prototype, 'recordForCheck')
        .mockResolvedValue(record('DMARC'));
      const res = await t.service.checkNow('u1', 'd1', 'DMARC');
      expect(spy).toHaveBeenCalledWith('u1', 'd1', 'DMARC');
      expect(res.status).toBe('CONNECTED');
      expect(t.checks.at(-1)).toMatchObject({ status: 'CONNECTED' });
      expect(new Date(res.checkedAt).getTime()).not.toBeNaN();
      spy.mockRestore();
    });

    it('does not check anything when the user is not allowed to operate the domain', async () => {
      const t = build({ cname: async () => [hostedDmarc] }, []);
      const spy = jest
        .spyOn(HostedDnsService.prototype, 'recordForCheck')
        .mockRejectedValue(new Error('forbidden'));
      await expect(t.service.checkNow('u2', 'd1', 'DMARC')).rejects.toThrow(
        'forbidden',
      );
      expect(t.checks).toHaveLength(0);
      spy.mockRestore();
    });
  });
});
