import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { InvalidMagicLinkError } from '../domain/auth.errors';
import { PrismaAuthRepository } from './prisma-auth.repository';

interface Row {
  email: string;
  purpose: string;
  token_hash: string;
  otp_hash: string;
  used_at: Date | null;
  expires_at: Date;
}

/** Tiny in-memory magic_link_tokens table implementing only what is used. */
function build() {
  const rows: Row[] = [];
  const matches = (r: Row, w: Record<string, unknown>) =>
    (w.email === undefined || r.email === w.email) &&
    (w.purpose === undefined || r.purpose === w.purpose) &&
    (w.otp_hash === undefined || r.otp_hash === w.otp_hash) &&
    (w.used_at === undefined || r.used_at === w.used_at) &&
    (w.expires_at === undefined ||
      r.expires_at.getTime() > (w.expires_at as { gt: Date }).gt.getTime());
  const table = {
    create: jest.fn(({ data }: { data: Row }) => {
      rows.push({ ...data, used_at: null });
      return Promise.resolve(data);
    }),
    updateMany: jest.fn(
      ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Partial<Row>;
      }) => {
        const hit = rows.filter((r) => matches(r, where));
        hit.forEach((r) => Object.assign(r, data));
        return Promise.resolve({ count: hit.length });
      },
    ),
    findFirst: jest.fn(({ where }: { where: Record<string, unknown> }) =>
      Promise.resolve(rows.filter((r) => matches(r, where)).at(-1) ?? null),
    ),
    findUnique: jest.fn(),
  };
  const prisma = {
    magic_link_tokens: table,
    $transaction: jest.fn(async (arg: unknown) =>
      Array.isArray(arg)
        ? Promise.all(arg as Promise<unknown>[])
        : (arg as (t: unknown) => unknown)({ magic_link_tokens: table }),
    ),
  };
  const repo = new PrismaAuthRepository(
    prisma as unknown as PrismaService,
    { get: (_k: string, d?: unknown) => d } as unknown as ConfigService,
  );
  return { repo, rows, table };
}

const issue = (otp: string) => ({
  userId: null,
  email: 'seller@example.com',
  tokenHash: `tok-${otp}`,
  otpHash: otp,
  purpose: 'LOGIN' as const,
  expiresAt: new Date(Date.now() + 600_000),
  ipHash: null,
});

describe('createMagicLinkToken supersedes earlier tokens (BE-07)', () => {
  it('expires prior unused LOGIN tokens for the same email', async () => {
    const { repo, rows } = build();
    await repo.createMagicLinkToken(issue('old'));
    await repo.createMagicLinkToken(issue('new'));
    expect(rows.find((r) => r.otp_hash === 'old')?.used_at).toBeInstanceOf(
      Date,
    );
    expect(rows.find((r) => r.otp_hash === 'new')?.used_at).toBeNull();
  });

  it('an older OTP no longer verifies once a newer one is issued', async () => {
    const { repo } = build();
    await repo.createMagicLinkToken(issue('old'));
    await repo.createMagicLinkToken(issue('new'));
    await expect(
      repo.consumeMagicLinkAndCreateSession({
        email: 'seller@example.com',
        otpHash: 'old',
        purpose: 'LOGIN',
        accessTokenHash: 'a',
        refreshTokenHash: 'r',
        sessionExpiresAt: new Date(Date.now() + 3_600_000),
        userAgent: null,
        ipHash: null,
      }),
    ).rejects.toThrow(InvalidMagicLinkError);
  });

  it('does not touch tokens of other emails', async () => {
    const { repo, rows } = build();
    await repo.createMagicLinkToken({
      ...issue('other'),
      email: 'x@example.com',
    });
    await repo.createMagicLinkToken(issue('new'));
    expect(rows.find((r) => r.otp_hash === 'other')?.used_at).toBeNull();
  });
});
