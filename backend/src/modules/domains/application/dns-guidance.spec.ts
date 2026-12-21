import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { DnsResolver } from '../../../infrastructure/dns/dns-resolver.interface';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { buildVerificationInstructions } from '../../remediation/application/dns-provider-guides';
import { DomainVerificationService } from './domain-verification.service';

function makeService(opts: {
  domain?: { id: string; name: string; dns_provider: string | null } | null;
  nameservers?: string[];
}) {
  const findDomain = jest.fn().mockResolvedValue(opts.domain ?? null);
  const findScan = jest.fn().mockResolvedValue(
    opts.nameservers
      ? {
          scan_results: {
            summary: { domainBasics: { nameservers: opts.nameservers } },
          },
        }
      : null,
  );
  const prisma = {
    domains: { findFirst: findDomain },
    scans: { findFirst: findScan },
  } as unknown as PrismaService;
  const service = new DomainVerificationService(
    prisma,
    {} as RateLimitService,
    { get: jest.fn() } as unknown as ConfigService,
    {} as DnsResolver,
  );
  return { service, findScan };
}

describe('Domain ownership DNS guidance', () => {
  const domain = { id: 'dom-1', name: 'mystore.com', dns_provider: null };

  it('detects the provider from the latest scan nameservers', async () => {
    const { service } = makeService({
      domain,
      nameservers: ['ns1.domaincontrol.com', 'ns2.domaincontrol.com'],
    });
    const g = await service.getDnsGuidance('dom-1', 'user-1');
    expect(g.detected).toBe('godaddy');
    expect(g.selected).toBe('godaddy');
    expect(g.steps.join(' ')).toContain('GoDaddy');
    expect(g.steps.join(' ')).toContain('"_emailhealth-verify"');
    expect(g.steps.at(-1)).toContain('Check now');
  });

  it('prefers the saved provider name and falls back to generic guidance', async () => {
    const stored = makeService({
      domain: { ...domain, dns_provider: 'Cloudflare' },
    });
    expect((await stored.service.getDnsGuidance('dom-1', 'u')).detected).toBe(
      'cloudflare',
    );
    const none = makeService({ domain });
    const g = await none.service.getDnsGuidance('dom-1', 'u');
    expect(g.detected).toBe('generic');
    expect(g.steps.length).toBeGreaterThan(2);
  });

  it('lets the user override the detected provider and rejects unknown ones', async () => {
    const { service } = makeService({
      domain,
      nameservers: ['ns1.domaincontrol.com'],
    });
    const g = await service.getDnsGuidance('dom-1', 'u', 'namecheap');
    expect(g.detected).toBe('godaddy');
    expect(g.selected).toBe('namecheap');
    await expect(
      service.getDnsGuidance('dom-1', 'u', 'not-a-provider'),
    ).rejects.toThrow(BadRequestException);
  });

  it('does not reveal domains the user cannot access', async () => {
    const { service } = makeService({ domain: null });
    await expect(service.getDnsGuidance('dom-1', 'u')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('uses a relative name and ends by sending the user back to Check now', () => {
    const steps = buildVerificationInstructions('generic', {
      host: '_emailhealth-verify.mystore.com',
      domain: 'mystore.com',
    });
    expect(steps.some((s) => s.includes('"_emailhealth-verify"'))).toBe(true);
    expect(steps.at(-1)).toContain('Check now');
  });
});
