import {
  DnsLookupError,
  DnsResolver,
} from '../../../../infrastructure/dns/dns-resolver.interface';
import { SafeHttpClientService } from '../../../../infrastructure/security/safe-http-client.service';
import { CheckerContext } from '../../domain/scanner.types';
import { DanglingDnsChecker } from './dangling-dns.checker';
import { LookalikeDomainsChecker } from './lookalike-domains.checker';

function makeBaseContext(domain: string): CheckerContext {
  return {
    scanId: 'scan-test-1',
    domain,
    rulesVersion: 'v1.0.0',
  };
}

describe('Real subdomain discovery & registrable lookalike handling', () => {
  it('DanglingDnsChecker discovers real subdomains from CT logs and probes them', async () => {
    const resolveCname = jest.fn((fqdn: string) => {
      if (fqdn === 'checkout.myshop.co.uk') {
        return Promise.resolve(['shops.myshopify.com']);
      }
      if (fqdn === 'shops.myshopify.com') {
        return Promise.reject(new DnsLookupError('NODATA', 'No CNAME'));
      }
      return Promise.reject(
        new DnsLookupError('NXDOMAIN', `No CNAME for ${fqdn}`),
      );
    });
    const resolveA = jest.fn().mockResolvedValue(['23.227.38.65']);
    const dns = { resolveCname, resolveA } as unknown as DnsResolver;

    const httpClient = {
      get: jest.fn().mockResolvedValue({
        statusCode: 200,
        finalUrl: 'https://crt.sh/',
        body: JSON.stringify([
          {
            name_value:
              '*.myshop.co.uk\ncheckout.myshop.co.uk\naccount.myshop.co.uk',
          },
          { common_name: 'unrelated.other.com' },
        ]),
      }),
    } as unknown as SafeHttpClientService;

    const checker = new DanglingDnsChecker(dns, httpClient);
    const result = await checker.execute(makeBaseContext('myshop.co.uk'));

    expect(result.logicalStatus).toBe('PASS');
    expect(result.evidence.discoverySource).toBe('ct+standard');
    expect(result.evidence.discoveredSubdomains).toEqual([
      'checkout.myshop.co.uk',
      'account.myshop.co.uk',
    ]);
    expect(result.evidence.activeCnames).toEqual([
      {
        subdomain: 'checkout.myshop.co.uk',
        cnameTarget: 'shops.myshopify.com',
      },
    ]);
  });

  it('DanglingDnsChecker is NOT_ASSESSED (never PASS) when CT discovery fails', async () => {
    const dns = {
      resolveCname: jest
        .fn()
        .mockRejectedValue(new DnsLookupError('NXDOMAIN', 'none')),
      resolveA: jest.fn(),
    } as unknown as DnsResolver;
    const httpClient = {
      get: jest.fn().mockRejectedValue(new Error('CT timeout')),
    } as unknown as SafeHttpClientService;

    const checker = new DanglingDnsChecker(dns, httpClient);
    const result = await checker.execute(makeBaseContext('example.com'));

    expect(result.logicalStatus).toBe('NOT_ASSESSED');
    expect(result.evidence.ctDiscoveryFailed).toBe(true);
    expect(result.evidence.discoverySource).toBe('standard');
    expect(result.evidence.discoveredSubdomains).toEqual([]);
    expect(result.evidence.checkedCount).toBe(15);
    expect(result.explanation).toContain('crt.sh');
    expect(result.errorReason).toContain('crt.sh');
  });

  it('DanglingDnsChecker is NOT_ASSESSED on non-2xx CT responses and when no HTTP client is wired', async () => {
    const dns = {
      resolveCname: jest
        .fn()
        .mockRejectedValue(new DnsLookupError('NXDOMAIN', 'none')),
      resolveA: jest.fn(),
    } as unknown as DnsResolver;
    const http503 = {
      get: jest
        .fn()
        .mockResolvedValue({ statusCode: 503, finalUrl: '', body: '' }),
    } as unknown as SafeHttpClientService;
    expect(
      (
        await new DanglingDnsChecker(dns, http503).execute(
          makeBaseContext('example.com'),
        )
      ).logicalStatus,
    ).toBe('NOT_ASSESSED');
    expect(
      (
        await new DanglingDnsChecker(dns, undefined).execute(
          makeBaseContext('example.com'),
        )
      ).logicalStatus,
    ).toBe('NOT_ASSESSED');
  });

  it('DanglingDnsChecker is PASS when CT discovery ran and legitimately found no extra names', async () => {
    const dns = {
      resolveCname: jest
        .fn()
        .mockRejectedValue(new DnsLookupError('NXDOMAIN', 'none')),
      resolveA: jest.fn(),
    } as unknown as DnsResolver;
    const httpClient = {
      get: jest
        .fn()
        .mockResolvedValue({ statusCode: 200, finalUrl: '', body: '[]' }),
    } as unknown as SafeHttpClientService;
    const result = await new DanglingDnsChecker(dns, httpClient).execute(
      makeBaseContext('example.com'),
    );
    expect(result.logicalStatus).toBe('PASS');
    expect(result.evidence.ctDiscoveryFailed).toBe(false);
  });

  it('DanglingDnsChecker still reports a real dangling CNAME even if CT discovery failed', async () => {
    const dns = {
      resolveCname: jest.fn((fqdn: string) =>
        fqdn === 'shop.example.com'
          ? Promise.resolve(['gone.example.net'])
          : Promise.reject(new DnsLookupError('NXDOMAIN', 'none')),
      ),
      resolveA: jest.fn(),
    } as unknown as DnsResolver;
    const httpClient = {
      get: jest.fn().mockRejectedValue(new Error('CT timeout')),
    } as unknown as SafeHttpClientService;
    const result = await new DanglingDnsChecker(dns, httpClient).execute(
      makeBaseContext('example.com'),
    );
    expect(result.logicalStatus).toBe('WARNING');
    expect(result.evidence.ctDiscoveryFailed).toBe(true);
  });

  it('DanglingDnsChecker follows CNAME chains and distinguishes NXDOMAIN, SERVFAIL, loops, and NODATA', async () => {
    const threeHop = {
      resolveCname: jest.fn((fqdn: string) =>
        fqdn === 'old.example.com'
          ? Promise.resolve(['second.example.net'])
          : fqdn === 'second.example.net'
            ? Promise.resolve(['third.external.net'])
            : Promise.reject(new DnsLookupError('NXDOMAIN', 'none')),
      ),
      resolveA: jest.fn(),
    } as unknown as DnsResolver;
    const ownResult = await new DanglingDnsChecker(threeHop, undefined).execute(
      makeBaseContext('example.com'),
    );
    expect(ownResult.evidence.suspectedDangling).toEqual([]);

    const servfail = {
      resolveCname: jest.fn((fqdn: string) =>
        fqdn === 'old.example.com'
          ? Promise.resolve(['second.example.net'])
          : Promise.reject(new DnsLookupError('SERVFAIL', 'resolver refused')),
      ),
      resolveA: jest.fn(),
    } as unknown as DnsResolver;
    const servfailResult = await new DanglingDnsChecker(
      servfail,
      undefined,
    ).execute(makeBaseContext('example.com'));
    expect(servfailResult.logicalStatus).toBe('ERROR');

    const loop = {
      resolveCname: jest.fn((fqdn: string) =>
        fqdn === 'old.example.com'
          ? Promise.resolve(['second.example.net'])
          : Promise.resolve(['old.example.com']),
      ),
      resolveA: jest.fn(),
    } as unknown as DnsResolver;
    const loopResult = await new DanglingDnsChecker(loop, undefined).execute(
      makeBaseContext('example.com'),
    );
    expect(loopResult.logicalStatus).not.toBe('WARNING');

    const nodata = {
      resolveCname: jest.fn((fqdn: string) =>
        fqdn === 'old.example.com'
          ? Promise.resolve(['second.example.net'])
          : Promise.reject(new DnsLookupError('NODATA', 'none')),
      ),
      resolveA: jest.fn().mockResolvedValue(['93.184.216.34']),
    } as unknown as DnsResolver;
    const nodataResult = await new DanglingDnsChecker(
      nodata,
      undefined,
    ).execute(makeBaseContext('example.com'));
    expect(nodataResult.logicalStatus).not.toBe('WARNING');
  });

  it('LookalikeDomainsChecker extracts registrable domain so scanning autodiscover.* never produces autodiscove.*', async () => {
    const probed: string[] = [];
    const dns = {
      resolveA: jest.fn((host: string) => {
        probed.push(host);
        return Promise.reject(new DnsLookupError('NXDOMAIN', 'none'));
      }),
      resolveMx: jest
        .fn()
        .mockRejectedValue(new DnsLookupError('NXDOMAIN', 'none')),
      resolveNs: jest
        .fn()
        .mockRejectedValue(new DnsLookupError('NXDOMAIN', 'none')),
    } as unknown as DnsResolver;

    const checker = new LookalikeDomainsChecker(dns);
    await checker.execute(makeBaseContext('autodiscover.myshop.co.uk'));

    expect(probed.some((h) => h.startsWith('autodiscove.'))).toBe(false);
    expect(probed).not.toContain('autodiscove.myshop.co.uk');
  });

  it('LookalikeDomainsChecker generates up to 24 unique candidates including hyphen/keyword variants and enriches active matches via RDAP', async () => {
    const probed: string[] = [];
    const dns = {
      resolveA: jest.fn((host: string) => {
        probed.push(host);
        if (host === 'next-shop.co.uk') {
          return Promise.resolve(['198.51.100.10']);
        }
        return Promise.reject(new DnsLookupError('NXDOMAIN', 'none'));
      }),
      resolveMx: jest
        .fn()
        .mockRejectedValue(new DnsLookupError('NXDOMAIN', 'none')),
      resolveNs: jest
        .fn()
        .mockRejectedValue(new DnsLookupError('NXDOMAIN', 'none')),
    } as unknown as DnsResolver;
    const rdap = {
      lookupDomain: jest.fn().mockResolvedValue({
        status: 'FOUND',
        source: 'rdap',
        observedAt: new Date(),
        expiresAt: '2027-01-01T00:00:00Z',
        registeredAt: '2026-11-15T00:00:00Z',
        registrar: 'Example Registrar',
        domainStatus: ['active'],
        reason: null,
      }),
    };
    const result = await new LookalikeDomainsChecker(dns, rdap).execute(
      makeBaseContext('next.co.uk'),
    );
    expect(result.evidence.sampledCount).toBe(probed.length);
    expect(probed.length).toBeGreaterThanOrEqual(12);
    expect(probed.length).toBeLessThanOrEqual(24);
    expect(new Set(probed).size).toBe(probed.length);
    expect(probed).not.toContain('next.co.uk');
    expect(probed.some((host) => host.includes('-'))).toBe(true);
    expect(probed).toContain('next-shop.co.uk');
    expect(rdap.lookupDomain).toHaveBeenCalledWith('next-shop.co.uk');
    expect(result.evidence.activeSignals).toEqual([
      expect.objectContaining({
        candidate: 'next-shop.co.uk',
        kind: 'KEYWORD',
        registeredAt: '2026-11-15T00:00:00Z',
        registrar: 'Example Registrar',
      }),
    ]);
  });
});
