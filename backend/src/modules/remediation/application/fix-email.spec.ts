import * as net from 'node:net';
import { ConfigService } from '@nestjs/config';
import { SmtpEmailAdapter } from '../../../infrastructure/email/smtp-email.adapter';
import { EmailProvider } from '../../../infrastructure/email/email-provider.interface';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { FixEmailService } from './fix-email.service';
import { FixPlanService } from './fix-plan.service';
import { renderFixEmail } from './fix-email.renderer';

const STEPS = [
  {
    stepOrder: 1,
    title: 'Strengthen SPF',
    location: 'DNS (TXT at @)',
    timing: 'NOW',
    recordType: 'TXT',
    host: '@',
    currentValue: 'v=spf1 include:_spf.google.com ?all',
    recommendedValue: 'v=spf1 include:_spf.google.com ~all',
    ttl: '3600',
    copyValue: 'v=spf1 include:_spf.google.com ~all',
    recordText: null,
  },
  {
    stepOrder: 2,
    title: 'Publish DMARC <script>alert(1)</script>',
    location: 'DNS (TXT at _dmarc)',
    timing: 'THIS_WEEK',
    recordType: 'TXT',
    host: '_dmarc',
    currentValue: null,
    recommendedValue: 'v=DMARC1; p=none',
    ttl: '3600',
    copyValue: 'v=DMARC1; p=none',
    recordText: null,
  },
];

function plan() {
  return {
    id: 'p1',
    scanId: 's1',
    domain: 'shop.co.uk',
    dnsHost: 'Cloudflare',
    platforms: [],
    headline: 'h',
    createdAt: new Date().toISOString(),
    steps: STEPS.map((s) => ({
      ...s,
      id: `id-${s.stepOrder}`,
      userConfirmed: false,
      technicallyVerified: false,
      requiresRescan: true,
      recheckHistory: [],
    })),
  };
}

describe('renderFixEmail', () => {
  const rendered = renderFixEmail({
    domain: 'shop.co.uk',
    senderName: 'Sam\r\nBcc: evil@example.com',
    senderEmail: 'sam@shop.co.uk',
    note: 'Please do this <b>today</b>',
    dnsHost: 'Cloudflare',
    steps: STEPS,
  });

  it('contains type, host, current value and exact new value for every fix', () => {
    expect(rendered.textBody).toContain('Type: TXT');
    expect(rendered.textBody).toContain('Host / Name: _dmarc');
    expect(rendered.textBody).toContain(
      'Current value: v=spf1 include:_spf.google.com ?all',
    );
    expect(rendered.textBody).toContain(
      'New value: v=spf1 include:_spf.google.com ~all',
    );
    expect(rendered.textBody).toContain(
      'Current value: (none - no existing record)',
    );
    expect(rendered.textBody).toContain('New value: v=DMARC1; p=none');
  });

  it('escapes HTML and keeps the subject free of header-injection characters', () => {
    expect(rendered.htmlBody).not.toContain('<script>');
    expect(rendered.htmlBody).toContain('&lt;script&gt;');
    expect(rendered.htmlBody).toContain('&lt;b&gt;today&lt;/b&gt;');
    expect(rendered.subject).not.toMatch(/[\r\n]/);
  });

  it('never claims anything was changed', () => {
    expect(rendered.textBody).toContain(
      'Nothing has been changed automatically',
    );
  });

  it('renders actionable instructions for checks without a single copy-paste record value (e.g. MX/DNSSEC)', () => {
    const out = renderFixEmail({
      domain: 'shop.co.uk',
      senderName: 'Sam',
      senderEmail: 'sam@shop.co.uk',
      note: null,
      dnsHost: null,
      steps: [
        {
          stepOrder: 1,
          title: 'Remediate MX configuration',
          location: 'DNS (MX at shop.co.uk)',
          timing: 'NOW',
          recordType: 'MX',
          host: 'shop.co.uk',
          currentValue: null,
          recommendedValue: null,
          ttl: '3600',
          copyValue: null,
          recordText: null,
          instructions: [
            'No MX records were found for shop.co.uk.',
            'This platform never modifies your DNS records automatically.',
          ],
        },
      ],
    });
    expect(out.textBody).toContain('Type: MX');
    expect(out.textBody).toContain('Host / Name: shop.co.uk');
    expect(out.textBody).toContain(
      'Action: No MX records were found for shop.co.uk.',
    );
    expect(out.htmlBody).toContain('No MX records were found for shop.co.uk.');
  });
});

describe('FixEmailService', () => {
  function make(
    overrides: {
      accepted?: boolean;
      status?: 'NOT_CONFIGURED';
      limited?: boolean;
    } = {},
  ) {
    const sendEmail = jest.fn().mockResolvedValue({
      providerMessageId: 'msg-1',
      accepted: overrides.accepted ?? true,
      status: overrides.status,
    });
    const email: EmailProvider = { sendEmail };
    const fixPlan = {
      createOrGetFixPlan: jest.fn().mockResolvedValue(plan()),
    } as unknown as FixPlanService;
    const prisma = {
      users: {
        findUnique: jest
          .fn()
          .mockResolvedValue({ email: 'owner@shop.co.uk', name: 'Olly Owner' }),
      },
      audit_logs: { create: jest.fn().mockResolvedValue({}) },
    } as unknown as PrismaService;
    const rate = {
      consume: jest.fn().mockResolvedValue({
        allowed: !overrides.limited,
        current: 1,
        limit: 10,
        retryAfterSeconds: 60,
      }),
    } as unknown as RateLimitService;
    return {
      service: new FixEmailService(prisma, fixPlan, rate, email),
      sendEmail,
      fixPlan,
      prisma,
    };
  }

  it('sends to the developer with Reply-To set to the owner and logs only the recipient domain', async () => {
    const { service, sendEmail, prisma } = make();
    const out = await service.emailFixes({
      scanId: 's1',
      userId: 'u1',
      developerEmail: ' Dev@Agency.example ',
      note: 'thanks',
    });
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'dev@agency.example',
        replyTo: 'owner@shop.co.uk',
      }),
    );
    expect(out).toMatchObject({
      status: 'SENT',
      replyTo: 'owner@shop.co.uk',
      stepCount: 2,
    });
    const audit = (
      prisma.audit_logs.create as unknown as jest.Mock<
        unknown,
        [{ data: { after: { recipientDomain: string } } }]
      >
    ).mock.calls[0][0];
    expect(JSON.stringify(audit)).not.toContain('dev@agency.example');
    expect(audit.data.after.recipientDomain).toBe('agency.example');
  });

  it('delegates ownership to the fix-plan service (403/404 propagate, nothing is sent)', async () => {
    const { service, sendEmail, fixPlan } = make();
    (fixPlan.createOrGetFixPlan as jest.Mock).mockRejectedValue(
      new Error('forbidden'),
    );
    await expect(
      service.emailFixes({
        scanId: 's1',
        userId: 'other',
        developerEmail: 'dev@agency.example',
      }),
    ).rejects.toThrow('forbidden');
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('is rate limited and sends nothing when over the limit', async () => {
    const { service, sendEmail } = make({ limited: true });
    await expect(
      service.emailFixes({
        scanId: 's1',
        userId: 'u1',
        developerEmail: 'dev@agency.example',
      }),
    ).rejects.toMatchObject({ status: 429 });
    expect(sendEmail).not.toHaveBeenCalled();
  });

  it('reports an unconfigured provider honestly instead of claiming success', async () => {
    const { service } = make({ accepted: false, status: 'NOT_CONFIGURED' });
    await expect(
      service.emailFixes({
        scanId: 's1',
        userId: 'u1',
        developerEmail: 'dev@agency.example',
      }),
    ).rejects.toThrow('not configured');
  });
});

describe('fix email delivery through the real SMTP adapter (local capture server)', () => {
  /** Minimal SMTP server that records one message. Nothing leaves this machine. */
  function captureServer(): Promise<{
    port: number;
    message: Promise<{ rcpt: string[]; raw: string }>;
    close: () => void;
  }> {
    let resolveMsg!: (m: { rcpt: string[]; raw: string }) => void;
    const message = new Promise<{ rcpt: string[]; raw: string }>(
      (r) => (resolveMsg = r),
    );
    const server = net.createServer((socket) => {
      const rcpt: string[] = [];
      let inData = false;
      let data = '';
      socket.write('220 capture ESMTP\r\n');
      socket.on('data', (chunk) => {
        if (inData) {
          data += chunk.toString();
          if (data.endsWith('\r\n.\r\n')) {
            inData = false;
            socket.write('250 queued\r\n');
            resolveMsg({ rcpt, raw: data });
          }
          return;
        }
        for (const line of chunk.toString().split('\r\n').filter(Boolean)) {
          if (/^EHLO/i.test(line)) socket.write('250 capture\r\n');
          else if (/^MAIL FROM/i.test(line)) socket.write('250 ok\r\n');
          else if (/^RCPT TO/i.test(line)) {
            rcpt.push(line.replace(/^RCPT TO:\s*<?|>?\s*$/gi, ''));
            socket.write('250 ok\r\n');
          } else if (/^DATA/i.test(line)) {
            inData = true;
            socket.write('354 go\r\n');
          } else if (/^QUIT/i.test(line)) {
            socket.write('221 bye\r\n');
            socket.end();
          } else socket.write('250 ok\r\n');
        }
      });
    });
    return new Promise((resolve) =>
      server.listen(0, '127.0.0.1', () =>
        resolve({
          port: (server.address() as net.AddressInfo).port,
          message,
          close: () => server.close(),
        }),
      ),
    );
  }

  it('delivers a message with the exact DNS values, correct To and a Reply-To of the sender', async () => {
    const sink = await captureServer();
    try {
      const adapter = new SmtpEmailAdapter(
        new ConfigService({
          SMTP_HOST: '127.0.0.1',
          SMTP_PORT: sink.port,
          SMTP_SECURE: false,
          SMTP_FROM: 'no-reply@platform.example',
        }),
      );
      const prisma = {
        users: {
          findUnique: jest.fn().mockResolvedValue({
            email: 'owner@shop.co.uk',
            name: 'Olly Owner',
          }),
        },
        audit_logs: { create: jest.fn().mockResolvedValue({}) },
      } as unknown as PrismaService;
      const rate = {
        consume: jest.fn().mockResolvedValue({
          allowed: true,
          current: 1,
          limit: 10,
          retryAfterSeconds: 60,
        }),
      } as unknown as RateLimitService;
      const fixPlan = {
        createOrGetFixPlan: jest.fn().mockResolvedValue(plan()),
      } as unknown as FixPlanService;
      const service = new FixEmailService(prisma, fixPlan, rate, adapter);

      const out = await service.emailFixes({
        scanId: 's1',
        userId: 'u1',
        developerEmail: 'dev@agency.example',
        note: 'Please apply today',
      });
      expect(out.status).toBe('SENT');

      const captured = await sink.message;
      expect(captured.rcpt).toEqual(['dev@agency.example']);
      const unfolded = captured.raw.replace(/\r\n[ \t]+/g, ' ');
      expect(unfolded).toMatch(/^From: .*no-reply@platform\.example/im);
      expect(unfolded).toMatch(/^To: dev@agency\.example/im);
      expect(unfolded).toMatch(/^Reply-To: owner@shop\.co\.uk/im);
      expect(unfolded).toMatch(/^Subject: DNS fixes needed for shop\.co\.uk/im);
      // The body may be quoted-printable; decode soft line breaks and =3D.
      const body = unfolded.replace(/=\r\n/g, '').replace(/=3D/g, '=');
      expect(body).toContain('v=spf1 include:_spf.google.com ~all');
      expect(body).toContain('v=DMARC1; p=none');
      expect(body).toContain('Please apply today');
    } finally {
      sink.close();
    }
  });
});
