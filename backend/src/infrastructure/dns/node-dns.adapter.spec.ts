import * as dns from 'node:dns/promises';
import * as https from 'node:https';
import { ConfigService } from '@nestjs/config';
import { DnsLookupError } from './dns-resolver.interface';
import { NodeDnsAdapter } from './node-dns.adapter';

jest.mock('node:dns/promises', () => ({
  resolveMx: jest.fn(),
  resolve4: jest.fn(),
  resolveNs: jest.fn(),
  Resolver: jest.fn(),
}));

jest.mock('node:https', () => ({
  get: jest.fn(),
}));

const mockResolveTxt = jest.fn();
const mockResolverSetServers = jest.fn();
const mockResolverConstructor = dns.Resolver as jest.Mock;
const mockHttpsGet = https.get as jest.Mock;

type MockDohResponse = {
  statusCode: number;
  on: (event: string, listener: (...args: Buffer[]) => void) => void;
};

describe('NodeDnsAdapter transient retry', () => {
  beforeEach(() => {
    mockResolverConstructor.mockImplementation(() => ({
      resolveTxt: mockResolveTxt,
      setServers: mockResolverSetServers,
    }));
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  const configWithTxtFallbacks = (dohFallbackUrl: string) =>
    ({
      get: jest.fn((key: string, fallback: unknown) => {
        if (key === 'DNS_RETRY_DELAY_MS') return 1;
        if (key === 'DNS_TIMEOUT_MS') return 500;
        if (key === 'DNS_FALLBACK_SERVERS') return '8.8.8.8';
        if (key === 'DNS_DOH_FALLBACK_URL') return dohFallbackUrl;
        return fallback;
      }),
    }) as unknown as ConfigService;

  const mockDohResponse = (body: string) => {
    mockHttpsGet.mockImplementation((_url, _options, callback) => {
      const onResponse = callback as (response: MockDohResponse) => void;
      onResponse({
        statusCode: 200,
        on: (event: string, listener: (...args: Buffer[]) => void) => {
          if (event === 'data') listener(Buffer.from(body));
          if (event === 'end') listener();
        },
      });
      return { on: jest.fn(), destroy: jest.fn() };
    });
  };

  const fastConfig = {
    get: jest.fn((key: string, fallback: unknown) => {
      if (key === 'DNS_RETRY_DELAY_MS') return 1;
      if (key === 'DNS_TIMEOUT_MS') return 500;
      return fallback;
    }),
  } as unknown as ConfigService;

  it('retries up to 2 times on transient SERVFAIL/TIMEOUT and succeeds on 3rd attempt', async () => {
    const adapter = new NodeDnsAdapter(fastConfig);
    const err = Object.assign(new Error('SERVFAIL'), { code: 'ESERVFAIL' });
    const mockResolveMx = dns.resolveMx as jest.Mock;
    mockResolveMx
      .mockRejectedValueOnce(err)
      .mockRejectedValueOnce(err)
      .mockResolvedValueOnce([{ exchange: 'mx.example.com', priority: 10 }]);

    const res = await adapter.resolveMx('example.com');
    expect(mockResolveMx).toHaveBeenCalledTimes(3);
    expect(res).toEqual([{ exchange: 'mx.example.com', priority: 10 }]);
  });

  it('stops after 2 retries (3 total attempts) when transient errors persist', async () => {
    const adapter = new NodeDnsAdapter(fastConfig);
    const err = Object.assign(new Error('ETIMEOUT'), { code: 'ETIMEOUT' });
    const mockResolve4 = dns.resolve4 as jest.Mock;
    mockResolve4.mockRejectedValue(err);

    await expect(adapter.resolveA('example.com')).rejects.toBeInstanceOf(
      DnsLookupError,
    );
    expect(mockResolve4).toHaveBeenCalledTimes(3);
  });

  it('does not retry on authoritative NXDOMAIN', async () => {
    const adapter = new NodeDnsAdapter(fastConfig);
    const err = Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
    const mockResolveNs = dns.resolveNs as jest.Mock;
    mockResolveNs.mockRejectedValue(err);

    await expect(adapter.resolveNs('missing.example')).rejects.toMatchObject({
      code: 'NXDOMAIN',
    });
    expect(mockResolveNs).toHaveBeenCalledTimes(1);
  });

  it('tries configured DNS servers when the system resolver returns NXDOMAIN', async () => {
    const adapter = new NodeDnsAdapter(configWithTxtFallbacks(''));
    const nxdomain = Object.assign(new Error('ENOTFOUND'), {
      code: 'ENOTFOUND',
    });
    mockResolveTxt
      .mockRejectedValueOnce(nxdomain)
      .mockResolvedValueOnce([['emailhealth-verify=expected-token']]);

    await expect(
      adapter.resolveTxtWithMeta('_emailhealth-verify.example.com'),
    ).resolves.toEqual({
      records: [['emailhealth-verify=expected-token']],
      resolver: '8.8.8.8',
    });
    expect(mockResolverSetServers).toHaveBeenCalledWith(['8.8.8.8']);
    expect(mockHttpsGet).not.toHaveBeenCalled();
  });

  it('tries DoH when system and configured DNS resolvers return NXDOMAIN', async () => {
    const dohUrl = 'https://resolver.example/dns-query';
    const adapter = new NodeDnsAdapter(configWithTxtFallbacks(dohUrl));
    const nxdomain = Object.assign(new Error('ENOTFOUND'), {
      code: 'ENOTFOUND',
    });
    mockResolveTxt
      .mockRejectedValueOnce(nxdomain)
      .mockRejectedValueOnce(
        Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }),
      );
    mockDohResponse(
      JSON.stringify({
        Status: 0,
        Answer: [{ type: 16, data: '"emailhealth-verify=expected-token"' }],
      }),
    );

    await expect(
      adapter.resolveTxtWithMeta('_emailhealth-verify.example.com'),
    ).resolves.toEqual({
      records: [['emailhealth-verify=expected-token']],
      resolver: dohUrl,
    });
    expect(mockHttpsGet).toHaveBeenCalledTimes(1);
  });

  it('returns NXDOMAIN when every configured resolver and DoH report no record', async () => {
    const adapter = new NodeDnsAdapter(
      configWithTxtFallbacks('https://resolver.example/dns-query'),
    );
    const nxdomain = Object.assign(new Error('ENOTFOUND'), {
      code: 'ENOTFOUND',
    });
    mockResolveTxt
      .mockRejectedValueOnce(nxdomain)
      .mockRejectedValueOnce(
        Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }),
      );
    mockDohResponse(JSON.stringify({ Status: 3 }));

    await expect(
      adapter.resolveTxtWithMeta('_emailhealth-verify.example.com'),
    ).rejects.toMatchObject({ code: 'NXDOMAIN' });
    expect(mockHttpsGet).toHaveBeenCalledTimes(1);
  });

  it('maps EREFUSED to REFUSED and retries it as a transient error', async () => {
    const adapter = new NodeDnsAdapter(fastConfig);
    const err = Object.assign(new Error('REFUSED'), { code: 'EREFUSED' });
    const mockResolveMx = dns.resolveMx as jest.Mock;
    mockResolveMx
      .mockRejectedValueOnce(err)
      .mockRejectedValueOnce(err)
      .mockResolvedValueOnce([{ exchange: 'mx.example.com', priority: 10 }]);

    await expect(adapter.resolveMx('refused.example')).resolves.toEqual([
      { exchange: 'mx.example.com', priority: 10 },
    ]);
    expect(mockResolveMx).toHaveBeenCalledTimes(3);

    mockResolveMx.mockRejectedValue(err);
    await expect(adapter.resolveMx('persistent.example')).rejects.toMatchObject(
      {
        code: 'REFUSED',
      },
    );
  });
});
