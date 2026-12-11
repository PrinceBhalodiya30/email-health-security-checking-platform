import {
  DnsLookupError,
  DnsResolver,
} from '../../../../infrastructure/dns/dns-resolver.interface';
import { SpfChecker } from './spf.checker';

/** Controlled DNS fixture: a zone map of domain -> SPF text. */
function checkerFor(zone: Record<string, string>): SpfChecker {
  const dns = {
    resolveTxt: jest.fn((name: string) => {
      const value = zone[name.toLowerCase()];
      return value === undefined
        ? Promise.reject(new DnsLookupError('NXDOMAIN', 'no such name'))
        : Promise.resolve([[value]]);
    }),
    resolveMx: jest.fn().mockResolvedValue([]),
  } as unknown as DnsResolver;
  return new SpfChecker(dns);
}

describe('SpfChecker.analyzeRecord (fixture DNS)', () => {
  it('counts a flat record without nested lookups', async () => {
    const r = await checkerFor({}).analyzeRecord(
      'shop.co.uk',
      'v=spf1 ip4:203.0.113.0/24 ~all',
    );
    expect(r.valid).toBe(true);
    expect(r.totalLookupCount).toBe(0);
    expect(r.exceedsLimit).toBe(false);
  });

  it('counts top-level mechanisms (include, a, mx, exists, ptr)', async () => {
    const r = await checkerFor({
      'a.test': 'v=spf1 ip4:1.2.3.4 -all',
    }).analyzeRecord('shop.co.uk', 'v=spf1 a mx include:a.test ~all');
    expect(r.topLevelLookupCount).toBe(3);
    expect(r.totalLookupCount).toBe(3);
  });

  it('follows NESTED includes and reports a per-record breakdown', async () => {
    const r = await checkerFor({
      'a.test': 'v=spf1 include:b.test include:c.test -all',
      'b.test': 'v=spf1 a mx -all',
      'c.test': 'v=spf1 ip4:1.2.3.4 -all',
    }).analyzeRecord('shop.co.uk', 'v=spf1 include:a.test ~all');
    // 1 (include:a) + 2 (include:b, include:c) + 2 (a, mx in b) = 5
    expect(r.totalLookupCount).toBe(5);
    expect(r.topLevelLookupCount).toBe(1);
    expect(
      r.breakdown.map((b) => `${b.domain}:${b.depth}:${b.lookups}`),
    ).toEqual(['shop.co.uk:0:1', 'a.test:1:2', 'b.test:2:2', 'c.test:2:0']);
    expect(r.exceedsLimit).toBe(false);
  });

  it('allows exactly 10 lookups but flags 11 reached only through nesting', async () => {
    const ten = await checkerFor({
      'n.test': 'v=spf1 a a a a a a a a a -all', // 9 + 1 include = 10
    }).analyzeRecord('shop.co.uk', 'v=spf1 include:n.test ~all');
    expect(ten.totalLookupCount).toBe(10);
    expect(ten.exceedsLimit).toBe(false);

    const eleven = await checkerFor({
      'n.test': 'v=spf1 a a a a a a a a a a -all', // 10 + 1 include = 11
    }).analyzeRecord('shop.co.uk', 'v=spf1 include:n.test ~all');
    expect(eleven.totalLookupCount).toBe(11);
    expect(eleven.exceedsLimit).toBe(true);
    // The top-level record alone looks fine (1 lookup): only nesting exposes it.
    expect(eleven.topLevelLookupCount).toBe(1);
  });

  it('detects include loops', async () => {
    const r = await checkerFor({
      'a.test': 'v=spf1 include:b.test -all',
      'b.test': 'v=spf1 include:a.test -all',
    }).analyzeRecord('shop.co.uk', 'v=spf1 include:a.test ~all');
    expect(r.loopDetected).toBe(true);
    expect(r.loopChain).toEqual(expect.arrayContaining(['a.test', 'b.test']));
  });

  it('counts void lookups and records unresolved nested includes', async () => {
    const r = await checkerFor({}).analyzeRecord(
      'shop.co.uk',
      'v=spf1 include:gone1.test include:gone2.test include:gone3.test ~all',
    );
    expect(r.voidLookupCount).toBe(3);
  });

  it('rejects text that is not an SPF record or has invalid mechanisms', async () => {
    const c = checkerFor({});
    expect((await c.analyzeRecord('shop.co.uk', 'hello world')).valid).toBe(
      false,
    );
    const bad = await c.analyzeRecord(
      'shop.co.uk',
      'v=spf1 includ:x.test ~all',
    );
    expect(bad.valid).toBe(false);
    expect(bad.invalidTokens).toEqual(['includ:x.test']);
  });

  it('follows redirect= when there is no all term', async () => {
    const r = await checkerFor({
      'base.test': 'v=spf1 include:x.test -all',
      'x.test': 'v=spf1 ip4:1.2.3.4 -all',
    }).analyzeRecord('shop.co.uk', 'v=spf1 redirect=base.test');
    expect(r.totalLookupCount).toBe(2);
  });
  it('counts a shared (diamond) include once per evaluation, as receivers do', async () => {
    const r = await checkerFor({
      'b.test': 'v=spf1 include:d.test -all',
      'c.test': 'v=spf1 include:d.test -all',
      'd.test': 'v=spf1 a -all',
    }).analyzeRecord('shop.co.uk', 'v=spf1 include:b.test include:c.test ~all');
    // top: 2, b: 1 (include d), d: 1 (a), c: 1 (include d), d again: 1 (a) = 6
    expect(r.totalLookupCount).toBe(6);
    expect(r.loopDetected).toBe(false);
  });

  it('counts a duplicated include twice (and its nested lookups twice)', async () => {
    const r = await checkerFor({
      'b.test': 'v=spf1 a mx -all',
    }).analyzeRecord('shop.co.uk', 'v=spf1 include:b.test include:b.test ~all');
    expect(r.topLevelLookupCount).toBe(2);
    expect(r.totalLookupCount).toBe(6); // 2 includes + 2 x (a, mx)
  });

  it('flags the limit when duplicated nested includes push a record over 10', async () => {
    const r = await checkerFor({
      'b.test': 'v=spf1 a a a a -all',
    }).analyzeRecord(
      'shop.co.uk',
      'v=spf1 include:b.test include:b.test include:b.test ~all',
    );
    expect(r.totalLookupCount).toBeGreaterThan(10); // evaluation stops once the limit is exceeded
    expect(r.exceedsLimit).toBe(true);
  });

  it('detects a deep include cycle (a -> b -> c -> a) without hanging', async () => {
    const r = await checkerFor({
      'a.test': 'v=spf1 include:b.test -all',
      'b.test': 'v=spf1 include:c.test -all',
      'c.test': 'v=spf1 include:a.test -all',
    }).analyzeRecord('shop.co.uk', 'v=spf1 include:a.test ~all');
    expect(r.loopDetected).toBe(true);
    expect(r.loopChain.length).toBeGreaterThanOrEqual(3);
  });

  it('ignores redirect= (and does not count it) when an all term is present', async () => {
    const r = await checkerFor({
      'base.test': 'v=spf1 a a a -all',
    }).analyzeRecord('shop.co.uk', 'v=spf1 redirect=base.test -all');
    expect(r.totalLookupCount).toBe(0);
    const before = await checkerFor({
      'base.test': 'v=spf1 a a a -all',
    }).analyzeRecord(
      'shop.co.uk',
      'v=spf1 redirect=base.test ip4:1.2.3.4 -all',
    );
    expect(before.totalLookupCount).toBe(0);
  });

  it('counts include on an unresolvable nested domain as a void lookup, not a crash', async () => {
    const r = await checkerFor({
      'b.test': 'v=spf1 include:missing.test -all',
    }).analyzeRecord('shop.co.uk', 'v=spf1 include:b.test ~all');
    expect(r.voidLookupCount).toBeGreaterThanOrEqual(1);
    expect(r.valid).toBe(true);
  });
});
