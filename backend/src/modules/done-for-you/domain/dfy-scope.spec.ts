import {
  buildScopeRecord,
  DFY_AUTHORISATION_VERSION,
  DfyScopeError,
  scopeFromMetadata,
} from './dfy-scope';

const base = {
  platforms: ['SHOPIFY'],
  authorisationAccepted: true,
  userId: 'u1',
  ip: '203.0.113.5',
  now: new Date('2026-12-17T10:00:00Z'),
};

describe('buildScopeRecord', () => {
  it('records platforms and the authorisation with time, version, user and ip', () => {
    expect(
      buildScopeRecord({ ...base, platforms: ['SHOPIFY', 'KLAVIYO'] }),
    ).toEqual({
      platforms: ['SHOPIFY', 'KLAVIYO'],
      authorisation: {
        acceptedAt: '2026-12-17T10:00:00.000Z',
        version: DFY_AUTHORISATION_VERSION,
        userId: 'u1',
        ip: '203.0.113.5',
      },
    });
  });

  it('rejects without authorisation, with no platform, an unknown one, or more than 2', () => {
    expect(() =>
      buildScopeRecord({ ...base, authorisationAccepted: false }),
    ).toThrow(DfyScopeError);
    expect(() => buildScopeRecord({ ...base, platforms: [] })).toThrow(
      /at least one/,
    );
    expect(() => buildScopeRecord({ ...base, platforms: ['NOPE'] })).toThrow(
      /Unknown/,
    );
    expect(() =>
      buildScopeRecord({ ...base, platforms: ['SHOPIFY', 'KLAVIYO', 'BREVO'] }),
    ).toThrow(/up to 2/);
  });

  it('counts duplicates once', () => {
    expect(
      buildScopeRecord({ ...base, platforms: ['SHOPIFY', 'SHOPIFY'] })
        .platforms,
    ).toEqual(['SHOPIFY']);
  });
});

describe('scopeFromMetadata', () => {
  it('returns null for orders created before scope was captured', () => {
    expect(scopeFromMetadata({})).toBeNull();
    expect(scopeFromMetadata({ scope: 'x' })).toBeNull();
  });
});

describe('buildScopeRecord: OTHER platform', () => {
  it('requires the other platform to be named and stores the name', () => {
    expect(() => buildScopeRecord({ ...base, platforms: ['OTHER'] })).toThrow(
      DfyScopeError,
    );
    const rec = buildScopeRecord({
      ...base,
      platforms: ['SHOPIFY', 'OTHER'],
      otherPlatformName: '  Omnisend  ',
    });
    expect(rec.otherPlatformName).toBe('Omnisend');
  });

  it.each(['Omnisend, Drip', 'Omnisend and Drip', 'A / B', 'x & y'])(
    'rejects %s as more than one platform',
    (name) => {
      expect(() =>
        buildScopeRecord({
          ...base,
          platforms: ['OTHER'],
          otherPlatformName: name,
        }),
      ).toThrow(/one other sending platform/);
    },
  );

  it('ignores a stray name when OTHER is not chosen', () => {
    const rec = buildScopeRecord({ ...base, otherPlatformName: 'Drip' });
    expect(rec.otherPlatformName).toBeUndefined();
  });
});
