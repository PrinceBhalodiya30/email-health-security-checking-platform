import { HttpException, HttpStatus, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'node:crypto';
import type { PrismaService } from '../../../infrastructure/database/prisma.service';
import type { EntitlementsService } from '../../billing/application/entitlements.service';
import type { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import { EmailTestingService } from './email-testing.service';

const sha = (v: string) => createHash('sha256').update(v, 'utf8').digest('hex');

describe('EmailTestingService', () => {
  const makeService = (
    overrides?: Partial<Record<string, string>>,
    entitled = true,
  ) => {
    const env: Record<string, string> = {
      DMARC_INBOUND_DOMAIN: 'inbound.postmarkapp.com',
      DMARC_INBOUND_ADDRESS_PREFIX: 'abc123',
      DMARC_INBOUND_WEBHOOK_SECRET: 'super-secret-value',
      ...overrides,
    };
    const prisma = {
      domains: { findFirst: jest.fn().mockResolvedValue({ id: 'dom-1' }) },
      test_emails: {
        create: jest.fn().mockResolvedValue({
          id: 'te-1',
          domain_id: 'dom-1',
          status: 'WAITING',
          placement: 'UNKNOWN',
          token_expires_at: new Date(Date.now() + 3600_000),
          created_at: new Date(),
        }),
        findUnique: jest.fn(),
        update: jest.fn().mockResolvedValue({}),
      },
      email_headers: { create: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn((fn: (tx: unknown) => Promise<unknown>) =>
        fn(prisma),
      ),
    } as unknown as PrismaService;
    const access = {
      assertMembership: jest.fn().mockResolvedValue({ role: 'OWNER' }),
      assertCanOperate: jest.fn(),
      assertCanView: jest.fn(),
    } as unknown as WorkspaceAccessService;
    const config = {
      get: jest.fn((k: string) => env[k]),
    } as unknown as ConfigService;
    const entitlements = {
      canEnableMonitoring: jest.fn().mockResolvedValue(
        entitled
          ? { allowed: true, subscriptionId: 'sub-1' }
          : { allowed: false, code: 'PROTECT_REQUIRED', reason: 'Protect required.' },
      ),
      assertAllowed: jest.fn((d: { allowed: boolean; code?: string; reason?: string }) => {
        if (!d.allowed) {
          throw new HttpException(
            { statusCode: HttpStatus.PAYMENT_REQUIRED, code: d.code, message: d.reason },
            HttpStatus.PAYMENT_REQUIRED,
          );
        }
      }),
    } as unknown as EntitlementsService;
    return {
      service: new EmailTestingService(prisma, access, config, entitlements),
      prisma,
      entitlements,
    };
  };

  it('blocks Free workspaces from creating email tests with 402 Payment Required', async () => {
    const { service, prisma } = makeService(undefined, false);
    await expect(
      service.createTest('user-1', 'ws-1', { domainId: 'dom-1' }),
    ).rejects.toThrow(HttpException);
    expect(prisma.test_emails.create).not.toHaveBeenCalled();
  });

  it('creates a test session with hashed token and returns Postmark inbound address', async () => {
    const { service, prisma } = makeService();
    const res = await service.createTest('user-1', 'ws-1', {
      domainId: 'dom-1',
    });
    expect(res.inboundConfigured).toBe(true);
    expect(res.testAddress).toMatch(
      /^abc123\+test-[a-f0-9]{24}@inbound\.postmarkapp\.com$/,
    );
    const createCall = (prisma.test_emails.create as jest.Mock).mock
      .calls[0][0] as { data: { token_hash: string } };
    expect(createCall.data.token_hash).toHaveLength(64);
  });

  it('rejects Postmark inbound webhook with invalid secret', async () => {
    const { service } = makeService();
    await expect(
      service.ingestPostmarkInbound({}, undefined, 'wrong-secret'),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('ingests and analyzes a valid Postmark inbound email test idempotently', async () => {
    const { service, prisma } = makeService();
    const token = 'test-0123456789abcdef01234567';
    (prisma.test_emails.findUnique as jest.Mock).mockResolvedValue({
      id: 'te-1',
      token_hash: sha(token),
      token_expires_at: new Date(Date.now() + 3600_000),
      email_headers: null,
    });

    const out = await service.ingestPostmarkInbound(
      {
        From: 'Shop <orders@shop.example>',
        Subject: 'Test email',
        MailboxHash: token,
        Headers: [
          {
            Name: 'Authentication-Results',
            Value:
              'mx.google.com; spf=pass smtp.mailfrom=shop.example; dkim=pass header.d=shop.example; dmarc=pass',
          },
          { Name: 'From', Value: 'orders@shop.example' },
        ],
      },
      undefined,
      'super-secret-value',
    );

    expect(out).toEqual({ status: 'RECEIVED', testId: 'te-1', score: 90 });
    expect(prisma.email_headers.create).toHaveBeenCalledTimes(1);
    expect(prisma.test_emails.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'te-1' },
        data: expect.objectContaining({ status: 'RECEIVED' }),
      }),
    );
  });
});
