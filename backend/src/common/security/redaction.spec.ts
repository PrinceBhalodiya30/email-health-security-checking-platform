import { isSecretKey, redactDeep, REDACTED } from './redaction';

describe('isSecretKey', () => {
  it.each([
    'password',
    'Password',
    'client_secret',
    'clientSecret',
    'Client-Secret',
    'access_token',
    'accessToken',
    'refresh-token',
    'api_key',
    'x-api-key',
    'Authorization',
    'Cookie',
    'set-cookie',
    'x-csrf-token',
    'token',
    'token_ciphertext',
    'tokenHash',
    'private_key',
    'stripe-signature',
    'magicLink',
  ])('flags %s', (key) => expect(isSecretKey(key)).toBe(true));

  it.each([
    'tokenCount',
    'userId',
    'domain',
    'status',
    'passed',
    'sessionId',
    'requestedAt',
    'plan',
  ])('does not flag %s', (key) => expect(isSecretKey(key)).toBe(false));
});

describe('redactDeep', () => {
  it('redacts secret keys at any depth and inside arrays', () => {
    const out = redactDeep({
      a: { b: { c: { d: { e: { password: 'x', keep: 1 } } } } },
      list: [{ refresh_token: 'r' }, { ok: true }],
    });
    expect(out).toEqual({
      a: { b: { c: { d: { e: { password: REDACTED, keep: 1 } } } } },
      list: [{ refresh_token: REDACTED }, { ok: true }],
    });
  });

  it('scrubs secret-shaped substrings inside string values', () => {
    const out = redactDeep({ url: 'https://x/y?token=ABC123&n=1' }) as {
      url: string;
    };
    expect(out.url).not.toContain('ABC123');
    expect(out.url).toContain('n=1');
  });

  it('redacts PII keys only in log mode', () => {
    const input = { email: 'a@b.co', ip: '1.2.3.4', plan: 'PROTECT' };
    expect(redactDeep(input)).toEqual(input);
    expect(redactDeep(input, { logMode: true })).toEqual({
      email: REDACTED,
      ip: REDACTED,
      plan: 'PROTECT',
    });
  });

  it('can leave strings untouched (audit mode) while still redacting keys', () => {
    const out = redactDeep(
      { note: 'GET /x?token=ABC', secret: 's' },
      { scrubStrings: false },
    );
    expect(out).toEqual({ note: 'GET /x?token=ABC', secret: REDACTED });
  });

  it('expands errors including cause and enumerable props, scrubbed', () => {
    const err = new Error('boom postgresql://u:PW@h/x', {
      cause: new Error('inner Bearer abc.def'),
    });
    Object.assign(err, {
      config: { headers: { Authorization: 'Bearer zzz' } },
    });
    const out = redactDeep({ err }) as {
      err: {
        message: string;
        stack: string;
        cause: { message: string };
        config: { headers: { Authorization: string } };
      };
    };
    const text = JSON.stringify(out);
    expect(text).not.toContain('PW@');
    expect(text).not.toContain('abc.def');
    expect(text).not.toContain('zzz');
    expect(out.err.config.headers.Authorization).toBe(REDACTED);
  });

  it('survives circular references, bounds depth and never mutates the input', () => {
    const a: Record<string, unknown> = { password: 'p' };
    a.self = a;
    const out = redactDeep(a) as Record<string, unknown>;
    expect(out.password).toBe(REDACTED);
    expect(out.self).toBe('[Circular]');
    expect(a.password).toBe('p');

    let deep: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 30; i += 1) deep = { n: deep };
    expect(() => redactDeep(deep)).not.toThrow();
  });

  it('leaves skipped top-level keys alone', () => {
    const req = { headers: { authorization: 'Bearer x' } };
    const out = redactDeep(
      { req, other: { token: 't' } },
      {
        skipKeys: new Set(['req']),
      },
    ) as { req: unknown; other: { token: string } };
    expect(out.req).toBe(req);
    expect(out.other.token).toBe(REDACTED);
  });

  it('handles primitives, null, dates and buffers', () => {
    const d = new Date();
    expect(redactDeep(null)).toBeNull();
    expect(redactDeep(5)).toBe(5);
    expect(redactDeep(d)).toBe(d);
    expect(redactDeep({ b: Buffer.from('secret') })).toEqual({ b: '[Buffer]' });
  });
});
