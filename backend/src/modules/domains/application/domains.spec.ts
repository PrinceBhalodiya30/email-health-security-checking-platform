import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { DomainValidatorService } from '../../../common/domain/domain-validator.service';
import { resolveDomainInput } from '../../../common/domain/registrable-domain';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { sha256Hex } from '../../auth/domain/auth.types';
import {
  DomainVerificationService,
  VERIFICATION_TXT_PREFIX,
} from './domain-verification.service';
import { DomainsService } from './domains.service';
import { EntitlementsService } from '../../billing/application/entitlements.service';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';

/** Every domain belongs to exactly one workspace: creation paths need a resolved workspace. */
function workspaceStubs() {
  return {
    workspaceAccess: {
      getActiveWorkspaceId: jest.fn().mockResolvedValue('ws-1'),
      ensurePersonalWorkspace: jest.fn().mockResolvedValue('ws-1'),
      assertMembership: jest.fn().mockResolvedValue({ role: 'OWNER' }),
      assertCanOperate: jest.fn(),
    } as unknown as WorkspaceAccessService,
    entitlements: {
      getWorkspaceEntitlements: jest
        .fn()
        .mockResolvedValue({ maxSavedDomains: 25 }),
    } as unknown as EntitlementsService,
  };
}

describe('Phase 8 DomainsService & DomainVerificationService', () => {
  it('resolves registrable names and identifies private hosted suffixes', () => {
    expect(resolveDomainInput('www.shop.x.co.uk')).toEqual({
      registrable: 'x.co.uk',
      entered: 'www.shop.x.co.uk',
      wasReduced: true,
      isHostedAddress: false,
    });
    expect(resolveDomainInput('shop.myshopify.com')).toEqual({
      registrable: 'myshopify.com',
      entered: 'shop.myshopify.com',
      wasReduced: true,
      isHostedAddress: true,
    });
  });

  const domainRow = {
    id: 'dom-1',
    user_id: 'user-1',
    name: 'mystore.com',
    verified_at: null as Date | null,
    dns_provider: null,
    mail_provider: null,
    current_score: null,
    current_grade: null,
    created_at: new Date(),
  };

  function makeVerificationService(overrides?: {
    domainName?: string;
    domainExists?: boolean;
    challenges?: Array<{
      id: string;
      token_hash: string;
      verified_at: Date | null;
      expires_at: Date;
    }>;
    txtImpl?: jest.Mock;
    rateAllowed?: boolean;
    verifiedAt?: Date | null;
    updateChallengeCount?: number;
    verifiedElsewhere?: boolean;
  }) {
    const configuredDomain = {
      ...domainRow,
      name: overrides?.domainName ?? domainRow.name,
    };
    const lookupDomain = {
      ...configuredDomain,
      verified_at: overrides?.verifiedAt ?? null,
    };
    const findDomain = jest
      .fn()
      .mockResolvedValue(
        overrides?.domainExists === false ? null : lookupDomain,
      );
    const createDomain = jest.fn().mockResolvedValue(configuredDomain);
    const tx = {
      domain_verifications: {
        updateMany: jest
          .fn()
          .mockResolvedValue({ count: overrides?.updateChallengeCount ?? 1 }),
      },
      $executeRaw: jest.fn().mockResolvedValue(1),
      domains: {
        findFirst: jest
          .fn()
          .mockResolvedValue(
            overrides?.verifiedElsewhere ? { id: 'other-dom' } : null,
          ),
        count: jest.fn().mockResolvedValue(0),
        create: createDomain,
        update: jest
          .fn()
          .mockResolvedValue({ ...domainRow, verified_at: new Date() }),
      },
      audit_logs: { create: jest.fn().mockResolvedValue({}) },
    };

    const prisma = {
      domains: {
        findFirst: findDomain,
        create: createDomain,
        update: jest.fn().mockResolvedValue({
          ...configuredDomain,
          verified_at: new Date(),
        }),
      },
      domain_verifications: {
        create: jest.fn().mockResolvedValue({
          id: 'ver-1',
          expires_at: new Date(Date.now() + 48 * 3600 * 1000),
        }),
        findMany: jest.fn().mockResolvedValue(overrides?.challenges ?? []),
      },
      audit_logs: { create: jest.fn().mockResolvedValue({}) },
      $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    } as unknown as PrismaService;

    const rateLimit = {
      consume: jest.fn().mockResolvedValue({
        allowed: overrides?.rateAllowed ?? true,
        remaining: 5,
        retryAfterSeconds: 60,
      }),
    } as unknown as RateLimitService;

    const resolveTxt = overrides?.txtImpl ?? jest.fn();
    const dns = { resolveTxt } as unknown as DnsResolver;

    const config = {
      get: jest.fn((_k: string, def?: unknown) => def),
    } as unknown as ConfigService;

    const verification = new DomainVerificationService(
      prisma,
      rateLimit,
      config,
      dns,
    );
    const stubs = workspaceStubs();
    const domains = new DomainsService(
      prisma,
      new DomainValidatorService(),
      verification,
      stubs.workspaceAccess,
      stubs.entitlements,
    );

    return {
      verification,
      domains,
      tx,
      prisma,
      findDomain,
      createDomain,
      resolveTxt,
    };
  }

  it('prevents duplicate managed domains for a user', async () => {
    const { domains } = makeVerificationService();
    await expect(
      domains.addDomain({
        userId: 'user-1',
        rawDomain: 'mystore.com',
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('turns a concurrent duplicate insert (partial unique index P2002) into a 409', async () => {
    const { domains, findDomain, createDomain } = makeVerificationService();
    // Both members pass the application-level check...
    findDomain.mockResolvedValue(null);
    // ...and the database's unique index rejects the loser.
    createDomain.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    await expect(
      domains.addDomain({ userId: 'member-b', rawDomain: 'mystore.com' }),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces the 25-domain limit before creating another managed domain', async () => {
    const txDomains = {
      count: jest.fn().mockResolvedValue(25),
      create: jest.fn(),
    };
    const tx = { domains: txDomains, $executeRaw: jest.fn() };
    const prisma = {
      domains: { findFirst: jest.fn(), create: jest.fn() },
      audit_logs: { create: jest.fn() },
      $transaction: jest.fn((fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    } as unknown as PrismaService;
    const stubs = workspaceStubs();
    const domains = new DomainsService(
      prisma,
      new DomainValidatorService(),
      {} as DomainVerificationService,
      stubs.workspaceAccess,
      stubs.entitlements,
    );

    await expect(
      domains.addDomain({
        userId: 'user-1',
        rawDomain: 'new-store.com',
      }),
    ).rejects.toThrow('You can manage up to 25 domains per workspace.');
    expect(txDomains.create).not.toHaveBeenCalled();
  });

  it('returns score trends, DMARC policy, urgent fixes and unread alerts for the multi-domain dashboard', async () => {
    const now = new Date('2026-12-09T12:00:00.000Z');
    const prisma = {
      domains: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'dom-1',
            user_id: 'user-1',
            name: 'mystore.com',
            verified_at: now,
            verification_status: 'VERIFIED',
            dns_provider: null,
            mail_provider: null,
            current_score: 82,
            current_grade: 'B',
            created_at: now,
            alerts: [{ id: 'alert-1' }, { id: 'alert-2' }],
            scans_scans_domain_idTodomains: [
              {
                id: 'scan-2',
                score_total: 82,
                grade: 'B',
                created_at: now,
                findings: [
                  { id: 'finding-1', title: 'No DMARC', severity: 'HIGH' },
                ],
                scan_checks: [
                  {
                    status: 'PASS',
                    details: {
                      evidence: {
                        policy: 'reject',
                        tags: { p: 'reject' },
                      },
                    },
                  },
                ],
              },
              {
                id: 'scan-1',
                score_total: 75,
                grade: 'C',
                created_at: new Date('2026-12-08T12:00:00.000Z'),
                findings: [],
                scan_checks: [],
              },
            ],
          },
        ]),
        count: jest.fn().mockResolvedValue(1),
      },
    } as unknown as PrismaService;
    const domains = new DomainsService(
      prisma,
      new DomainValidatorService(),
      {} as DomainVerificationService,
    );

    const result = await domains.listDomains('user-1', {
      page: 1,
      limit: 25,
    });

    expect(result.items[0]).toEqual(
      expect.objectContaining({
        currentScore: 82,
        dmarcPolicy: 'reject',
        urgentFixes: 1,
        urgentFindings: [
          { id: 'finding-1', title: 'No DMARC', severity: 'HIGH' },
        ],
        unreadAlerts: 2,
        scoreTrend: [
          expect.objectContaining({ score: 75 }),
          expect.objectContaining({ score: 82 }),
        ],
      }),
    );
    expect(result.maxDomains).toBe(25);
  });

  it('derives dashboard score and grade from the latest scored scan when domains.current_score was never written', async () => {
    const now = new Date('2026-12-09T12:00:00.000Z');
    const scan = (id: string, score: number | null, grade: string | null) => ({
      id,
      score_total: score,
      grade,
      created_at: now,
      findings: [],
      scan_checks: [],
    });
    const prisma = {
      domains: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'dom-1',
            user_id: 'user-1',
            name: 'monitored.com',
            verified_at: now,
            verification_status: 'VERIFIED',
            dns_provider: null,
            mail_provider: null,
            // What the real pipeline leaves behind: nothing writes these.
            current_score: null,
            current_grade: null,
            created_at: now,
            alerts: [],
            // Newest first; the newest scan failed (no score) so the latest
            // *scored* scan must be used.
            scans_scans_domain_idTodomains: [
              scan('scan-3', null, null),
              scan('scan-2', 95, 'A'),
              scan('scan-1', 80, 'B'),
            ],
          },
        ]),
        count: jest.fn().mockResolvedValue(1),
      },
    } as unknown as PrismaService;
    const domains = new DomainsService(
      prisma,
      new DomainValidatorService(),
      {} as DomainVerificationService,
    );
    const result = await domains.listDomains('user-1', { page: 1, limit: 25 });
    expect(result.items[0]).toEqual(
      expect.objectContaining({ currentScore: 95, currentGrade: 'A' }),
    );
  });

  it('preserves full FQDN www.x.co.uk instead of stripping to x.co.uk', async () => {
    const { domains, createDomain } = makeVerificationService({
      domainExists: false,
      domainName: 'www.x.co.uk',
    });

    const added = await domains.addDomain({
      userId: 'user-1',
      rawDomain: 'www.x.co.uk',
    });

    expect(createDomain).toHaveBeenCalledWith({
      data: {
        user_id: 'user-1',
        workspace_id: 'ws-1',
        name: 'www.x.co.uk',
        dns_provider: null,
        mail_provider: null,
      },
    });
    expect(added.name).toBe('www.x.co.uk');
    expect(added.enteredDomain).toBe('www.x.co.uk');
  });

  it('preserves single-level, nested, and apex FQDNs unchanged', async () => {
    for (const target of [
      'example.com',
      'mail.example.com',
      'shop.example.com',
      'domainpulse.aclclouds.online',
      'api.staging.example.com',
      'www.shop.x.co.uk',
    ]) {
      const { domains, createDomain } = makeVerificationService({
        domainExists: false,
        domainName: target,
      });
      const result = await domains.addDomain({
        userId: 'user-1',
        rawDomain: target,
      });
      expect(createDomain).toHaveBeenCalledWith({
        data: {
          user_id: 'user-1',
          workspace_id: 'ws-1',
          name: target,
          dns_provider: null,
          mail_provider: null,
        },
      });
      expect(result.name).toBe(target);
      expect(result.enteredDomain).toBe(target);
    }
  });

  it('accepts hosted private-suffix subdomains such as shop.myshopify.com as exact FQDNs', async () => {
    const { domains, createDomain } = makeVerificationService({
      domainExists: false,
      domainName: 'shop.myshopify.com',
    });

    const added = await domains.addDomain({
      userId: 'user-1',
      rawDomain: 'shop.myshopify.com',
    });

    expect(createDomain).toHaveBeenCalledWith({
      data: {
        user_id: 'user-1',
        workspace_id: 'ws-1',
        name: 'shop.myshopify.com',
        dns_provider: null,
        mail_provider: null,
      },
    });
    expect(added.name).toBe('shop.myshopify.com');
  });

  it('checks duplicate managed domains by exact FQDN so apex and subdomain remain independent', async () => {
    const { domains, findDomain, createDomain } = makeVerificationService({
      domainName: 'www.x.co.uk',
    });

    await expect(
      domains.addDomain({
        userId: 'user-1',
        rawDomain: 'www.x.co.uk',
      }),
    ).rejects.toThrow(ConflictException);

    expect(findDomain).toHaveBeenCalledWith({
      where: {
        workspace_id: 'ws-1',
        name: 'www.x.co.uk',
        deleted_at: null,
      },
    });
    expect(createDomain).not.toHaveBeenCalled();
  });

  it('issues an unpredictable TXT challenge and verifies ownership on matching live DNS TXT', async () => {
    const { verification, prisma } = makeVerificationService();
    const createChallengeSpy = jest.spyOn(
      prisma.domain_verifications,
      'create',
    );
    const challenge = await verification.issueChallenge('dom-1', 'user-1');
    expect(challenge.txtName).toBe('_emailhealth-verify.mystore.com');
    expect(challenge.txtValue.startsWith(VERIFICATION_TXT_PREFIX)).toBe(true);
    expect(createChallengeSpy).toHaveBeenCalledTimes(1);
    const createdArgs = createChallengeSpy.mock.calls[0]?.[0] as {
      data: { token_hash: string };
    };
    expect(createdArgs.data.token_hash).toBe(sha256Hex(challenge.txtValue));

    const { verification: verifier } = makeVerificationService({
      challenges: [
        {
          id: 'ver-1',
          token_hash: sha256Hex(challenge.txtValue),
          verified_at: null,
          expires_at: new Date(Date.now() + 60_000),
        },
      ],
      txtImpl: jest.fn().mockResolvedValue([[challenge.txtValue]]),
    });

    const result = await verifier.verifyOwnership('dom-1', 'user-1', '1.2.3.4');
    expect(result.verified).toBe(true);
    expect(result.status).toBe('VERIFIED');
  });

  it('refuses to verify a domain another account verified first (ownership race) and consumes nothing', async () => {
    const challenge = 'emailhealth-verify=raceToken';
    const { verification, tx } = makeVerificationService({
      verifiedElsewhere: true,
      challenges: [
        {
          id: 'ver-1',
          token_hash: sha256Hex(challenge),
          verified_at: null,
          expires_at: new Date(Date.now() + 60_000),
        },
      ],
      txtImpl: jest.fn().mockResolvedValue([[challenge]]),
    });

    await expect(
      verification.verifyOwnership('dom-1', 'user-1', '1.2.3.4'),
    ).rejects.toThrow(ConflictException);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(tx.domain_verifications.updateMany).not.toHaveBeenCalled();
    expect(tx.domains.update).not.toHaveBeenCalled();
  });

  it('prevents a second workspace member from adding a domain the workspace already has', async () => {
    const { domains, findDomain } = makeVerificationService();
    const workspaceAccess = {
      getActiveWorkspaceId: jest.fn().mockResolvedValue('ws-1'),
      ensurePersonalWorkspace: jest.fn(),
      assertMembership: jest.fn().mockResolvedValue({ role: 'MEMBER' }),
      assertCanOperate: jest.fn(),
    };
    (domains as unknown as { workspaceAccess: unknown }).workspaceAccess =
      workspaceAccess;

    await expect(
      domains.addDomain({ userId: 'member-b', rawDomain: 'mystore.com' }),
    ).rejects.toThrow(ConflictException);

    const where = (
      findDomain.mock.calls as Array<[{ where: Record<string, unknown> }]>
    )[0][0].where;
    expect(where.workspace_id).toBe('ws-1');
    expect(where).not.toHaveProperty('user_id');
  });

  it('handles split TXT chunks, quoted values, and rejects bare tokens without emailhealth-verify= prefix', async () => {
    const fullValue = `${VERIFICATION_TXT_PREFIX}qgSwhz2GdE7BASz0k0Me_-vdhK-it1p0okSqDZf4Mks`;
    const active = [
      {
        id: 'ver-split',
        token_hash: sha256Hex(fullValue),
        verified_at: null,
        expires_at: new Date(Date.now() + 60_000),
      },
    ];

    // Split TXT chunks + unrelated TXT record
    const splitResult = await makeVerificationService({
      challenges: active,
      txtImpl: jest
        .fn()
        .mockResolvedValue([
          ['v=spf1 -all'],
          [
            'emailhealth-verify=',
            'qgSwhz2GdE7BASz0k0Me',
            '_-vdhK-it1p0okSqDZf4Mks',
          ],
        ]),
    }).verification.verifyOwnership('dom-1', 'user-1', '1.2.3.4');
    expect(splitResult.verified).toBe(true);
    expect(splitResult.status).toBe('VERIFIED');

    // Quoted TXT value
    const quotedResult = await makeVerificationService({
      challenges: active,
      txtImpl: jest.fn().mockResolvedValue([[`"${fullValue}"`]]),
    }).verification.verifyOwnership('dom-1', 'user-1', '1.2.3.4');
    expect(quotedResult.verified).toBe(true);
    expect(quotedResult.status).toBe('VERIFIED');

    // Bare token without emailhealth-verify= prefix must not verify
    const bareResult = await makeVerificationService({
      challenges: active,
      txtImpl: jest
        .fn()
        .mockResolvedValue([['qgSwhz2GdE7BASz0k0Me_-vdhK-it1p0okSqDZf4Mks']]),
    }).verification.verifyOwnership('dom-1', 'user-1', '1.2.3.4');
    expect(bareResult.verified).toBe(false);
    expect(bareResult.status).toBe('RECORD_NOT_FOUND');
  });

  it('issues the verification TXT name at the registrable domain for a new add', async () => {
    const { verification } = makeVerificationService({
      domainName: 'x.co.uk',
    });

    const challenge = await verification.issueChallenge('dom-1', 'user-1');

    expect(challenge.txtName).toBe('_emailhealth-verify.x.co.uk');
  });

  it('continues verifying a legacy subdomain row at its stored TXT name', async () => {
    const domainName = 'www.x.co.uk';
    const rawToken = 'legacy-challenge-token';
    const { verification, resolveTxt } = makeVerificationService({
      domainName,
      challenges: [
        {
          id: 'legacy-ver-1',
          token_hash: sha256Hex(rawToken),
          verified_at: null,
          expires_at: new Date(Date.now() + 60_000),
        },
      ],
      txtImpl: jest
        .fn()
        .mockResolvedValue([[`${VERIFICATION_TXT_PREFIX}${rawToken}`]]),
    });

    const result = await verification.verifyOwnership(
      'dom-1',
      'user-1',
      '1.2.3.4',
    );

    expect(result.verified).toBe(true);
    expect(result.txtName).toBe('_emailhealth-verify.www.x.co.uk');
    expect(resolveTxt).toHaveBeenCalledWith('_emailhealth-verify.www.x.co.uk');
  });

  it('distinguishes missing TXT, mismatch, DNS timeout, expired/replayed challenges, and rate limits', async () => {
    const challengeHash = sha256Hex('expected-token');
    const active = [
      {
        id: 'ver-1',
        token_hash: challengeHash,
        verified_at: null,
        expires_at: new Date(Date.now() + 60_000),
      },
    ];

    // Missing TXT (NXDOMAIN)
    const missing = await makeVerificationService({
      challenges: active,
      txtImpl: jest
        .fn()
        .mockRejectedValue(new DnsLookupError('NXDOMAIN', 'not found')),
    }).verification.verifyOwnership('dom-1', 'user-1', '1.2.3.4');
    expect(missing.verified).toBe(false);
    expect(missing.status).toBe('RECORD_NOT_FOUND');

    // Mismatch (e.g. token from another domain)
    const mismatch = await makeVerificationService({
      challenges: active,
      txtImpl: jest
        .fn()
        .mockResolvedValue([['emailhealth-verify=other-domain-token']]),
    }).verification.verifyOwnership('dom-1', 'user-1', '1.2.3.4');
    expect(mismatch.verified).toBe(false);
    expect(mismatch.status).toBe('MISMATCH');

    // DNS Timeout
    const timeout = await makeVerificationService({
      challenges: active,
      txtImpl: jest
        .fn()
        .mockRejectedValue(new DnsLookupError('TIMEOUT', 'timed out')),
    }).verification.verifyOwnership('dom-1', 'user-1', '1.2.3.4');
    expect(timeout.verified).toBe(false);
    expect(timeout.status).toBe('DNS_ERROR');

    // Expired / no active challenges
    await expect(
      makeVerificationService({ challenges: [] }).verification.verifyOwnership(
        'dom-1',
        'user-1',
        '1.2.3.4',
      ),
    ).rejects.toThrow(BadRequestException);

    // Challenge replay / race
    await expect(
      makeVerificationService({
        challenges: active,
        txtImpl: jest
          .fn()
          .mockResolvedValue([['emailhealth-verify=expected-token']]),
        updateChallengeCount: 0,
      }).verification.verifyOwnership('dom-1', 'user-1', '1.2.3.4'),
    ).rejects.toThrow(BadRequestException);

    // Rate limit
    await expect(
      makeVerificationService({
        rateAllowed: false,
      }).verification.verifyOwnership('dom-1', 'user-1', '1.2.3.4'),
    ).rejects.toThrow(HttpException);
  });

  it('blocks monitoring before DNS ownership verification and allows it after verification', async () => {
    const { domains: unverified } = makeVerificationService({
      verifiedAt: null,
    });
    await expect(
      unverified.checkMonitoringEligibility('dom-1', 'user-1'),
    ).rejects.toThrow(ForbiddenException);

    const { domains: verified } = makeVerificationService({
      verifiedAt: new Date(),
    });
    await expect(
      verified.checkMonitoringEligibility('dom-1', 'user-1'),
    ).resolves.toEqual({ eligible: true, domainId: 'dom-1' });
  });

  it('issues 256-bit TXT challenges for exact subdomain FQDNs and handles multiple TXT records', async () => {
    const { verification } = makeVerificationService({
      domainName: 'domainpulse.aclclouds.online',
    });
    const challenge = await verification.issueChallenge('dom-1', 'user-1');
    expect(challenge.txtName).toBe(
      '_emailhealth-verify.domainpulse.aclclouds.online',
    );
    const rawToken = challenge.txtValue.slice(VERIFICATION_TXT_PREFIX.length);
    expect(Buffer.from(rawToken, 'base64url').length).toBeGreaterThanOrEqual(
      32,
    );

    const active = [
      {
        id: 'ver-sub',
        domain_id: 'dom-1',
        token_hash: sha256Hex('sub-token-256'),
        verified_at: null,
        expires_at: new Date(Date.now() + 3600_000),
      },
    ];
    const resolveTxt = jest
      .fn()
      .mockResolvedValue([
        ['v=spf1 include:_spf.google.com ~all'],
        ['emailhealth-verification=sub-token-256'],
      ]);
    const subService = makeVerificationService({
      domainName: 'mail.example.com',
      challenges: active,
      txtImpl: resolveTxt,
    });
    const result = await subService.verification.verifyOwnership(
      'dom-1',
      'user-1',
      '1.2.3.4',
    );
    expect(resolveTxt).toHaveBeenCalledWith(
      '_emailhealth-verify.mail.example.com',
    );
    expect(result.verified).toBe(true);
    expect(result.txtName).toBe('_emailhealth-verify.mail.example.com');
  });

  it('does not automatically verify an unverified subdomain when a parent domain is verified', async () => {
    const { verification } = makeVerificationService({
      domainName: 'mail.example.com',
      verifiedAt: null,
    });
    await expect(
      verification.assertDomainVerified('dom-sub', 'user-1'),
    ).rejects.toThrow(ForbiddenException);
  });
});
