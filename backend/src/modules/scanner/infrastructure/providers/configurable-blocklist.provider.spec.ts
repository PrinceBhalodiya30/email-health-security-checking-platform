import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../../../infrastructure/database/prisma.service';
import {
  DnsLookupError,
  DnsResolver,
} from '../../../../infrastructure/dns/dns-resolver.interface';
import { ConfigurableBlocklistProvider } from './configurable-blocklist.provider';

function makeProvider(
  answers: string[] | Error,
): ConfigurableBlocklistProvider {
  const config = {
    get: jest.fn((key: string, fallback: unknown) =>
      key === 'BLOCKLIST_PROVIDERS' ? 'zen.spamhaus.org' : fallback,
    ),
  } as unknown as ConfigService;
  const dns = {
    resolveA: jest.fn(() =>
      answers instanceof Error
        ? Promise.reject(answers)
        : Promise.resolve(answers),
    ),
  } as unknown as DnsResolver;
  const prisma = {
    blocklist_cache: {
      findUnique: jest.fn().mockResolvedValue(null),
      upsert: jest.fn().mockResolvedValue({}),
    },
  } as unknown as PrismaService;
  return new ConfigurableBlocklistProvider(config, dns, prisma);
}

describe('ConfigurableBlocklistProvider', () => {
  it('classifies Spamhaus PBL response as POLICY_LISTED', async () => {
    const result = await makeProvider(['127.0.0.10']).checkDomain(
      'example.com',
      ['93.184.216.34'],
    );
    expect(result.results[0].status).toBe('POLICY_LISTED');
  });

  it('classifies SBL response as ABUSE_LISTED', async () => {
    const result = await makeProvider(['127.0.0.2']).checkDomain(
      'example.com',
      ['93.184.216.34'],
    );
    expect(result.results[0].status).toBe('ABUSE_LISTED');
  });

  it('classifies mixed PBL and SBL responses as ABUSE_LISTED', async () => {
    const result = await makeProvider(['127.0.0.10', '127.0.0.2']).checkDomain(
      'example.com',
      ['93.184.216.34'],
    );
    expect(result.results[0].status).toBe('ABUSE_LISTED');
  });

  it('keeps 127.255.255.x responses UNAVAILABLE', async () => {
    const result = await makeProvider(['127.255.255.254']).checkDomain(
      'example.com',
      ['93.184.216.34'],
    );
    expect(result.results[0].status).toBe('UNAVAILABLE');
  });

  it('classifies timeout as UNAVAILABLE and NXDOMAIN as NOT_LISTED', async () => {
    const timeout = await makeProvider(
      new DnsLookupError('TIMEOUT', 'timed out'),
    ).checkDomain('example.com', ['93.184.216.34']);
    expect(timeout.results[0].status).toBe('UNAVAILABLE');

    const missing = await makeProvider(
      new DnsLookupError('NXDOMAIN', 'not found'),
    ).checkDomain('example.com', ['93.184.216.34']);
    expect(missing.results[0].status).toBe('NOT_LISTED');
  });

  it('supports default 10+ IP and 3+ domain blocklist providers', async () => {
    const config = {
      get: jest.fn((_key: string, fallback: unknown) => fallback),
    } as unknown as ConfigService;
    const dns = {
      resolveA: jest.fn(() =>
        Promise.reject(new DnsLookupError('NXDOMAIN', 'not found')),
      ),
    } as unknown as DnsResolver;
    const prisma = {
      blocklist_cache: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
    } as unknown as PrismaService;
    const provider = new ConfigurableBlocklistProvider(config, dns, prisma);
    const result = await provider.checkDomain('example.com', [
      '93.184.216.34',
      '2606:2800:220:1:248:1893:25c8:1946',
    ]);
    expect(result.configuredProviders.length).toBeGreaterThanOrEqual(12);
    expect(result.results.some((r) => r.target === 'example.com')).toBe(true);
    expect(
      result.results.some(
        (r) => r.target === '2606:2800:220:1:248:1893:25c8:1946',
      ),
    ).toBe(true);
  });

  it('treats a non-127/8 answer (hijacked or wildcard resolver) as UNAVAILABLE, never clean', async () => {
    const result = await makeProvider(['203.0.113.7']).checkDomain(
      'example.com',
      ['93.184.216.34'],
    );
    expect(result.results[0].status).toBe('UNAVAILABLE');
    expect(result.results[0].detail).toContain('Unexpected non-DNSBL response');
  });

  it('treats resolver SERVFAIL as UNAVAILABLE, never clean', async () => {
    const result = await makeProvider(
      new DnsLookupError('SERVFAIL', 'resolver refused'),
    ).checkDomain('example.com', ['93.184.216.34']);
    expect(result.results[0].status).toBe('UNAVAILABLE');
  });
});
