import {
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import {
  SPF_SERVICES,
  SpfError,
  buildHostedSpf,
  countSpfLookups,
  ipRangeToMechanism,
} from './spf-builder';

function resolverFor(zone: Record<string, string>): DnsResolver {
  const notFound = () => Promise.reject(new DnsLookupError('NXDOMAIN', 'nx'));
  return {
    resolveTxt: (h: string) =>
      zone[h] ? Promise.resolve([[zone[h]]]) : notFound(),
    resolveMx: () => Promise.resolve([]),
    resolveA: () => Promise.resolve([]),
    resolveAaaa: () => Promise.resolve([]),
    resolveCaa: () => Promise.resolve([]),
    resolveNs: () => Promise.resolve([]),
    resolveCname: () => notFound(),
  };
}

describe('SPF lookup counting and hosted SPF builder (4.7)', () => {
  const small = {
    '_spf.google.com': 'v=spf1 ip4:35.190.247.0/24 ip4:64.233.160.0/19 ~all',
    'sendgrid.net': 'v=spf1 ip4:167.89.0.0/17 ~all',
  };

  it('counts include, a, mx, ptr, exists and redirect; ignores ip4/ip6/all', async () => {
    const r = resolverFor(small);
    expect(
      await countSpfLookups(
        r,
        'v=spf1 ip4:1.2.3.4 ip6:2001:db8::/48 a mx ptr exists:x.example -all',
      ),
    ).toBe(4);
    expect(
      await countSpfLookups(
        r,
        'v=spf1 include:_spf.google.com include:sendgrid.net ~all',
      ),
    ).toBe(2);
  });

  it('counts nested includes recursively', async () => {
    const r = resolverFor({
      'a.example': 'v=spf1 include:b.example mx ~all',
      'b.example': 'v=spf1 a ~all',
    });
    expect(await countSpfLookups(r, 'v=spf1 include:a.example ~all')).toBe(4);
  });

  it('refuses to claim compliance for an unreadable include', async () => {
    await expect(
      countSpfLookups(resolverFor({}), 'v=spf1 include:gone.example ~all'),
    ).rejects.toMatchObject({ code: 'UNVERIFIABLE' });
  });

  it('detects include loops', async () => {
    const r = resolverFor({
      'a.example': 'v=spf1 include:b.example ~all',
      'b.example': 'v=spf1 include:a.example ~all',
    });
    await expect(
      countSpfLookups(r, 'v=spf1 include:a.example ~all'),
    ).rejects.toBeInstanceOf(SpfError);
  });

  it('builds a record within budget using includes', async () => {
    const built = await buildHostedSpf(resolverFor(small), {
      services: ['google', 'sendgrid'],
      ipRanges: ['203.0.113.0/24'],
      linked: [],
    });
    expect(built.value).toBe(
      `v=spf1 ip4:203.0.113.0/24 include:${SPF_SERVICES.google.include} include:${SPF_SERVICES.sendgrid.include} ~all`,
    );
    expect(built.lookupCount).toBe(3); // 2 includes + 1 for the customer's redirect
    expect(built.flattened).toBe(false);
  });

  it('flattens to IPs when includes would break the 10-lookup limit', async () => {
    // google include costs 1 + 9 nested lookups => 10 > budget of 9.
    const heavy = {
      '_spf.google.com': 'v=spf1 a a a a a a a a a ip4:35.190.247.0/24 ~all',
      'sendgrid.net': small['sendgrid.net'],
    };
    const built = await buildHostedSpf(resolverFor(heavy), {
      services: ['google', 'sendgrid'],
      ipRanges: [],
      linked: [],
    });
    expect(built.flattened).toBe(true);
    expect(built.value).toContain('ip4:35.190.247.0/24');
    expect(built.value).toContain('ip4:167.89.0.0/17');
    expect(built.value).not.toContain('include:');
    expect(built.lookupCount).toBe(1);
  });

  it('rejects when linked records alone exceed the limit', async () => {
    await expect(
      buildHostedSpf(resolverFor({}), {
        services: [],
        ipRanges: [],
        linked: [
          { host: 'a._spf.hosted.example', ownLookups: 6 },
          { host: 'b._spf.hosted.example', ownLookups: 4 },
        ],
      }),
    ).rejects.toMatchObject({ code: 'OVER_LIMIT' });
  });

  it('rejects unknown services', async () => {
    await expect(
      buildHostedSpf(resolverFor({}), {
        services: ['evil.example.com'],
        ipRanges: [],
        linked: [],
      }),
    ).rejects.toMatchObject({ code: 'UNKNOWN_SERVICE' });
  });

  describe('ip ranges', () => {
    it('maps valid ranges', () => {
      expect(ipRangeToMechanism('203.0.113.7')).toBe('ip4:203.0.113.7');
      expect(ipRangeToMechanism('203.0.113.0/24')).toBe('ip4:203.0.113.0/24');
      expect(ipRangeToMechanism('2001:db8:1::/48')).toBe('ip6:2001:db8:1::/48');
    });
    it.each([
      '10.0.0.1',
      '127.0.0.1',
      '192.168.0.0/24',
      '169.254.1.1',
      '203.0.113.0/8',
      '8.8.8.8/0',
      'abc',
      '1.2.3.4/24/1',
      '::1',
      'fd00::1',
      '2001:db8::/16',
      '224.0.0.1',
    ])('rejects %s', (v) =>
      expect(() => ipRangeToMechanism(v)).toThrow(SpfError),
    );
  });
});
