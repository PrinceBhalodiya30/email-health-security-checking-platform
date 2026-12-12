import {
  identifyPlatformFromHost,
  recommendSenderAction,
  resolveSenderIdentity,
} from './sender-identification';

const base = {
  source_ip: '203.0.113.5',
  reverse_dns: null,
  spf_result: 'FAIL',
  dkim_result: 'FAIL',
};

describe('resolveSenderIdentity', () => {
  it('names a provider as VERIFIED when SPF or DKIM passed', () => {
    const id = resolveSenderIdentity({
      ...base,
      provider_hint: 'Klaviyo',
      dkim_result: 'PASS',
    });
    expect(id).toMatchObject({
      key: 'provider:klaviyo',
      name: 'Klaviyo',
      confidence: 'VERIFIED',
    });
  });

  it('never treats a hint as verified when nothing authenticated (spoof/legacy rows)', () => {
    const id = resolveSenderIdentity({ ...base, provider_hint: 'Klaviyo' });
    expect(id.confidence).toBe('UNVERIFIED');
    expect(id.key).toBe('unverified:klaviyo:203.0.113.5');
    expect(id.key).not.toBe('provider:klaviyo');
  });

  it('keeps a PTR-only match UNVERIFIED and per-IP so it cannot merge with the real provider', () => {
    const id = resolveSenderIdentity({
      ...base,
      provider_hint: null,
      reverse_dns: 'mail.klaviyo.com',
    });
    expect(id.confidence).toBe('UNVERIFIED');
    expect(id.name).toBe('Klaviyo (unverified)');
  });

  it('falls back to an UNKNOWN per-IP sender', () => {
    const id = resolveSenderIdentity({ ...base, provider_hint: null });
    expect(id).toMatchObject({
      key: 'unknown:203.0.113.5',
      name: 'Unknown sender',
      confidence: 'UNKNOWN',
    });
  });

  it('recognises well-known platforms from hostnames', () => {
    expect(identifyPlatformFromHost('o1.email.shopify.com')).toBe('Shopify');
    expect(identifyPlatformFromHost('example.org')).toBeNull();
    expect(identifyPlatformFromHost(null)).toBeNull();
  });
});

describe('recommendSenderAction', () => {
  const input = {
    name: 'Klaviyo',
    confidence: 'VERIFIED' as const,
    status: 'UNREVIEWED',
    totalMessages: 100,
    failingMessages: 40,
    spfAlignedMessages: 0,
    dkimAlignedMessages: 0,
  };
  it('tells the user to set up domain DKIM when nothing aligns', () => {
    expect(recommendSenderAction(input)).toMatch(
      /DKIM signing as your own domain/,
    );
  });
  it('says blocked senders are excluded from legitimate senders', () => {
    expect(recommendSenderAction({ ...input, status: 'BLOCKED' })).toMatch(
      /excluded from your legitimate senders/,
    );
  });
  it('asks the user to decide on unrecognised failing senders', () => {
    expect(
      recommendSenderAction({
        ...input,
        confidence: 'UNKNOWN',
        name: 'Unknown sender',
      }),
    ).toMatch(/Not mine/);
  });
  it('needs no action for a clean verified sender', () => {
    expect(recommendSenderAction({ ...input, failingMessages: 0 })).toMatch(
      /No action needed/,
    );
  });
});
