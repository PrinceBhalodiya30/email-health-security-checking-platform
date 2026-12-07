import {
  isRegistrable,
  registrableDomain,
} from '../../../../common/domain/registrable-domain';
import {
  DnsLookupError,
  DnsResolver,
} from '../../../../infrastructure/dns/dns-resolver.interface';
import { CheckerContext } from '../../domain/scanner.types';
import { DmarcChecker } from './dmarc.checker';
import { LookalikeDomainsChecker } from './lookalike-domains.checker';

const baseCtx: CheckerContext = {
  scanId: 'scan-registrable',
  domain: 'example.com',
  rulesVersion: 'v1.0.0',
};

function makeDns(overrides: Partial<DnsResolver> = {}): DnsResolver {
  return {
    resolveTxt: jest
      .fn()
      .mockRejectedValue(new DnsLookupError('NXDOMAIN', 'none')),
    resolveMx: jest
      .fn()
      .mockRejectedValue(new DnsLookupError('NXDOMAIN', 'none')),
    resolveA: jest
      .fn()
      .mockRejectedValue(new DnsLookupError('NXDOMAIN', 'none')),
    resolveAaaa: jest
      .fn()
      .mockRejectedValue(new DnsLookupError('NXDOMAIN', 'none')),
    resolveCaa: jest
      .fn()
      .mockRejectedValue(new DnsLookupError('NODATA', 'none')),
    resolveNs: jest.fn().mockResolvedValue([]),
    resolveCname: jest
      .fn()
      .mockRejectedValue(new DnsLookupError('NODATA', 'none')),
    ...overrides,
  };
}

describe('registrable-domain helper', () => {
  it('derives the registrable domain, or null when none can be determined', () => {
    expect(registrableDomain('www.shop.next.co.uk')).toBe('next.co.uk');
    expect(registrableDomain('mail.google.com')).toBe('google.com');
    expect(registrableDomain('localhost')).toBeNull();
    // A bare public suffix is not registrable.
    expect(registrableDomain('co.uk')).toBeNull();
    expect(registrableDomain('com')).toBeNull();
  });

  it('handles the www prefix and deep subdomains on multi-label suffixes', () => {
    expect(registrableDomain('www.next.co.uk')).toBe('next.co.uk');
    expect(registrableDomain('next.co.uk')).toBe('next.co.uk');
    expect(registrableDomain('a.b.c.d.example.co.uk')).toBe('example.co.uk');
  });

  it('handles IDN (punycode) names', () => {
    expect(registrableDomain('xn--mnchen-3ya.de')).toBe('xn--mnchen-3ya.de');
    expect(registrableDomain('mail.xn--mnchen-3ya.de')).toBe(
      'xn--mnchen-3ya.de',
    );
  });

  it('treats private suffixes (github.io) as registrable boundaries only via the ICANN section', () => {
    // With allowPrivateDomains:false, "github.io" is itself the registrable
    // domain, so "foo.github.io" resolves to "github.io".
    expect(registrableDomain('foo.github.io')).toBe('github.io');
    expect(registrableDomain('github.io')).toBe('github.io');
  });

  it('detects whether a host is already its registrable domain', () => {
    expect(isRegistrable('next.co.uk')).toBe(true);
    expect(isRegistrable('www.shop.next.co.uk')).toBe(false);
    expect(isRegistrable('google.com')).toBe(true);
    expect(isRegistrable('mail.google.com')).toBe(false);
    expect(isRegistrable('localhost')).toBe(true);
  });
});

describe('DmarcChecker subdomain fallback', () => {
  it('falls back to the registrable domain when the subdomain has no DMARC record', async () => {
    const resolveTxt = jest.fn((name: string) => {
      if (name === '_dmarc.www.shop.next.co.uk') {
        return Promise.reject(new DnsLookupError('NXDOMAIN', 'not found'));
      }
      if (name === '_dmarc.next.co.uk') {
        return Promise.resolve([
          ['v=DMARC1; p=reject; rua=mailto:dmarc@next.co.uk'],
        ]);
      }
      return Promise.reject(new DnsLookupError('NXDOMAIN', 'not found'));
    });

    const result = await new DmarcChecker(makeDns({ resolveTxt })).execute({
      ...baseCtx,
      domain: 'www.shop.next.co.uk',
    });

    expect(result.logicalStatus).toBe('PASS');
    expect(result.evidence.fallbackUsed).toBe(true);
    expect(result.evidence.queriedName).toBe('_dmarc.next.co.uk');
    expect(resolveTxt).toHaveBeenNthCalledWith(1, '_dmarc.www.shop.next.co.uk');
    expect(resolveTxt).toHaveBeenNthCalledWith(2, '_dmarc.next.co.uk');
  });

  it('makes exactly one resolveTxt call when the scanned name is the registrable domain', async () => {
    const resolveTxt = jest.fn().mockResolvedValue([['v=DMARC1; p=reject']]);

    const result = await new DmarcChecker(makeDns({ resolveTxt })).execute({
      ...baseCtx,
      domain: 'example.com',
    });

    expect(result.logicalStatus).toBe('PASS');
    expect(result.evidence.fallbackUsed).toBe(false);
    expect(result.evidence.queriedName).toBe('_dmarc.example.com');
    expect(resolveTxt).toHaveBeenCalledTimes(1);
    expect(resolveTxt).toHaveBeenCalledWith('_dmarc.example.com');
  });

  it('applies the parent sp tag when the policy came from the registrable domain for a subdomain', async () => {
    const resolveTxt = jest.fn((name: string) => {
      if (name === '_dmarc.next.co.uk') {
        return Promise.resolve([['v=DMARC1; p=none; sp=reject']]);
      }
      return Promise.reject(new DnsLookupError('NXDOMAIN', 'not found'));
    });

    const result = await new DmarcChecker(makeDns({ resolveTxt })).execute({
      ...baseCtx,
      domain: 'www.next.co.uk',
    });

    expect(result.logicalStatus).toBe('PASS');
    expect(result.evidence.fallbackUsed).toBe(true);
    expect(result.evidence.queriedName).toBe('_dmarc.next.co.uk');
    expect(result.evidence.policy).toBe('reject');
    expect(result.evidence.policySource).toBe('sp');
  });

  it('falls back to the parent p tag when the parent record has no sp tag', async () => {
    const resolveTxt = jest.fn((name: string) => {
      if (name === '_dmarc.next.co.uk') {
        return Promise.resolve([['v=DMARC1; p=none']]);
      }
      return Promise.reject(new DnsLookupError('NXDOMAIN', 'not found'));
    });

    const result = await new DmarcChecker(makeDns({ resolveTxt })).execute({
      ...baseCtx,
      domain: 'www.next.co.uk',
    });

    expect(result.logicalStatus).toBe('WARNING');
    expect(result.evidence.fallbackUsed).toBe(true);
    expect(result.evidence.policy).toBe('none');
    expect(result.evidence.policySource).toBe('p');
  });

  it('ignores sp when the record is published at the scanned name itself', async () => {
    const resolveTxt = jest.fn((name: string) => {
      if (name === '_dmarc.next.co.uk') {
        return Promise.resolve([['v=DMARC1; p=none; sp=reject']]);
      }
      return Promise.reject(new DnsLookupError('NXDOMAIN', 'not found'));
    });

    const result = await new DmarcChecker(makeDns({ resolveTxt })).execute({
      ...baseCtx,
      domain: 'next.co.uk',
    });

    expect(result.logicalStatus).toBe('WARNING');
    expect(result.evidence.fallbackUsed).toBe(false);
    expect(result.evidence.policy).toBe('none');
    expect(result.evidence.policySource).toBe('p');
    expect(resolveTxt).toHaveBeenCalledTimes(1);
  });
});

describe('LookalikeDomainsChecker candidate generation', () => {
  it('generates the same candidates for a registrable domain and its subdomain', () => {
    const checker = new LookalikeDomainsChecker(makeDns());

    const registrable = checker['generateBoundedCandidates']('next.co.uk');
    expect(registrable.length).toBeGreaterThanOrEqual(12);
    expect(registrable.length).toBeLessThanOrEqual(24);
    expect(registrable.map((c) => c.candidate)).not.toContain('next.co.uk');
    expect(registrable.some((c) => c.kind === 'HYPHEN')).toBe(true);

    const subdomain = checker['generateBoundedCandidates'](
      'www.shop.next.co.uk',
    );
    expect(subdomain).toEqual(registrable);
    expect(subdomain.map((c) => c.candidate)).not.toContain(
      'www.shop.next.co.uk',
    );
  });

  it('derives candidates from the registrable domain of a subdomain input', () => {
    const checker = new LookalikeDomainsChecker(makeDns());

    const candidates = checker['generateBoundedCandidates'](
      'autodiscover.myshop.co.uk',
    );

    expect(candidates.length).toBeGreaterThanOrEqual(12);
    expect(candidates.length).toBeLessThanOrEqual(24);
    expect(new Set(candidates.map((c) => c.candidate)).size).toBe(
      candidates.length,
    );
    expect(candidates.some((c) => c.kind === 'HYPHEN')).toBe(true);
  });
});
