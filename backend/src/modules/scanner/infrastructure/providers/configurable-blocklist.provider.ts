import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../../infrastructure/database/prisma.service';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../../infrastructure/dns/dns-resolver.interface';
import {
  BlocklistLookupResult,
  BlocklistProvider,
  BlocklistProviderCheck,
} from '../../domain/blocklist-provider.interface';
import { isDnsNotFoundError } from '../checkers/checker.constants';

export const DEFAULT_IP_BLOCKLIST_PROVIDERS = [
  'zen.spamhaus.org',
  'b.barracudacentral.org',
  'bl.spamcop.net',
  'cbl.abuseat.org',
  'psbl.surriel.com',
  'dnsbl.sorbs.net',
  'ix.dnsbl.manitu.net',
  'bl.mailspike.net',
  'dnsbl-1.uceprotect.net',
  'dnsbl.dronebl.org',
] as const;

export const DEFAULT_DOMAIN_BLOCKLIST_PROVIDERS = [
  'dbl.spamhaus.org',
  'multi.surbl.org',
  'multi.uribl.com',
] as const;

function expandIpv6ToReversedNibbles(ip: string): string | null {
  const [left, right] = ip.toLowerCase().split('::');
  if (ip.split('::').length > 2) return null;
  const leftParts = left ? left.split(':').filter(Boolean) : [];
  const rightParts = right ? right.split(':').filter(Boolean) : [];
  const missing = 8 - (leftParts.length + rightParts.length);
  if (missing < 0) return null;
  if (!ip.includes('::') && leftParts.length !== 8) return null;
  const groups = ip.includes('::')
    ? [...leftParts, ...Array<string>(missing).fill('0'), ...rightParts]
    : leftParts;
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) {
    return null;
  }
  const fullHex = groups.map((g) => g.padStart(4, '0')).join('');
  return fullHex.split('').reverse().join('.');
}

function reverseIpForDnsbl(ip: string): string | null {
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) {
    return ip.split('.').reverse().join('.');
  }
  if (ip.includes(':')) {
    return expandIpv6ToReversedNibbles(ip);
  }
  return null;
}

@Injectable()
export class ConfigurableBlocklistProvider implements BlocklistProvider {
  constructor(
    private readonly configService: ConfigService,
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
    private readonly prisma: PrismaService,
  ) {}

  async checkDomain(
    domain: string,
    ips: string[],
  ): Promise<BlocklistLookupResult> {
    const rawIpProviders = this.configService.get<string>(
      'BLOCKLIST_PROVIDERS',
      '',
    );
    const parsedIpProviders = rawIpProviders
      .split(',')
      .map((p) => p.trim().toLowerCase())
      .filter((p) => p.length > 0);
    const ipProviders =
      parsedIpProviders.length > 0
        ? parsedIpProviders
        : [...DEFAULT_IP_BLOCKLIST_PROVIDERS];

    const rawDomainProviders = this.configService.get<string>(
      'DOMAIN_BLOCKLIST_PROVIDERS',
      '',
    );
    const parsedDomainProviders = rawDomainProviders
      .split(',')
      .map((p) => p.trim().toLowerCase())
      .filter((p) => p.length > 0);
    const domainProviders =
      parsedDomainProviders.length > 0
        ? parsedDomainProviders
        : [...DEFAULT_DOMAIN_BLOCKLIST_PROVIDERS];

    const observedAt = new Date();
    const ipTargets = ips
      .filter((ip) => reverseIpForDnsbl(ip) !== null)
      .slice(0, 5);

    const cacheTtlHours = this.configService.get<number>(
      'BLOCKLIST_CACHE_TTL_HOURS',
      6,
    );

    const ipQueries = ipProviders.flatMap((provider) =>
      ipTargets.map((ip) => ({
        provider,
        target: ip,
        query: `${reverseIpForDnsbl(ip)}.${provider}`,
        cacheKey: `dnsbl:ip:${provider}:${ip}`,
      })),
    );
    const domainQueries = domainProviders.map((provider) => ({
      provider,
      target: domain,
      query: `${domain}.${provider}`,
      cacheKey: `dnsbl:domain:${provider}:${domain}`,
    }));

    const allQueries = [...ipQueries, ...domainQueries];
    const results = await Promise.all(
      allQueries.map((entry) =>
        this.checkSingleTarget(
          entry.provider,
          entry.target,
          entry.query,
          entry.cacheKey,
          cacheTtlHours,
        ),
      ),
    );

    const configuredProviders = [...ipProviders, ...domainProviders];
    return {
      configuredProviders,
      results,
      observedAt,
      limitationNote: `Checked ${ipProviders.length} IP blocklist(s) and ${domainProviders.length} domain blocklist(s); unavailable or refused queries are reported as Unknown, never Clean.`,
    };
  }

  private async checkSingleTarget(
    provider: string,
    target: string,
    query: string,
    cacheKey: string,
    cacheTtlHours: number,
  ): Promise<BlocklistProviderCheck> {
    const cached = await this.prisma.blocklist_cache.findUnique({
      where: { key: cacheKey },
    });

    if (cached && cached.expires_at.getTime() > Date.now()) {
      const cachedItem = cached.response as unknown as BlocklistProviderCheck;
      return {
        ...cachedItem,
        observedAt: new Date(cachedItem.observedAt),
      };
    }

    const item = await this.queryDnsbl(provider, target, query);

    if (item.status !== 'UNAVAILABLE') {
      const now = new Date();
      const expiresAt = new Date(now.getTime() + cacheTtlHours * 3600 * 1000);
      await this.prisma.blocklist_cache.upsert({
        where: { key: cacheKey },
        create: {
          key: cacheKey,
          response: item as unknown as Prisma.InputJsonValue,
          fetched_at: now,
          expires_at: expiresAt,
        },
        update: {
          response: item as unknown as Prisma.InputJsonValue,
          fetched_at: now,
          expires_at: expiresAt,
        },
      });
    }

    return item;
  }

  private async queryDnsbl(
    provider: string,
    target: string,
    query: string,
  ): Promise<BlocklistProviderCheck> {
    try {
      const answers = await this.dnsResolver.resolveA(query);
      const informationalOnly =
        answers.length > 0 &&
        answers.every((a) => a.startsWith('127.255.255.'));
      if (informationalOnly) {
        return {
          provider,
          target,
          status: 'UNAVAILABLE',
          observedAt: new Date(),
          detail: `Provider returned informational/refused/rate-limit code ${answers.join(', ')}`,
        };
      }
      const hasListingCode = answers.some((a) => a.startsWith('127.'));
      if (answers.length > 0 && !hasListingCode) {
        // A DNSBL only answers in 127.0.0.0/8. Anything else (for example a
        // hijacked or wildcard NXDOMAIN rewrite) is not a trustworthy result and
        // must never be presented as "clean".
        return {
          provider,
          target,
          status: 'UNAVAILABLE',
          observedAt: new Date(),
          detail: `Unexpected non-DNSBL response ${answers.join(', ')}`,
        };
      }
      const listed = answers.some(
        (a) => a.startsWith('127.') && !a.startsWith('127.255.255.'),
      );
      const isPbl = answers.some(
        (a) =>
          provider.includes('spamhaus') &&
          (a === '127.0.0.10' || a === '127.0.0.11'),
      );
      const abuseListed = answers.some(
        (a) =>
          a.startsWith('127.') &&
          !a.startsWith('127.255.255.') &&
          !(
            provider.includes('spamhaus') &&
            (a === '127.0.0.10' || a === '127.0.0.11')
          ),
      );
      return {
        provider,
        target,
        status: abuseListed
          ? 'ABUSE_LISTED'
          : isPbl
            ? 'POLICY_LISTED'
            : listed
              ? 'ABUSE_LISTED'
              : 'NOT_LISTED',
        observedAt: new Date(),
        detail: isPbl || abuseListed ? `Returned ${answers.join(', ')}` : null,
      };
    } catch (error) {
      if (isDnsNotFoundError(error)) {
        return {
          provider,
          target,
          status: 'NOT_LISTED',
          observedAt: new Date(),
          detail: null,
        };
      }
      return {
        provider,
        target,
        status: 'UNAVAILABLE',
        observedAt: new Date(),
        detail:
          error instanceof Error
            ? error.message
            : 'Blocklist query unavailable',
      };
    }
  }
}
