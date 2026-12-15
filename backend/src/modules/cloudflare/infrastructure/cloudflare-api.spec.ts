/* eslint-disable @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access */
import { CloudflareApiError, FetchCloudflareApi } from './cloudflare-api';

const BASE = 'https://api.cloudflare.test/client/v4';
const TOKEN = 'cf_secret_token_0123456789abcdef';
const ZONE = 'a'.repeat(32);
const REC = 'b'.repeat(32);

const ok = (result: unknown) =>
  new Response(JSON.stringify({ success: true, result, errors: [] }), {
    status: 200,
  });
const fail = (status: number, message = 'upstream says no') =>
  new Response(
    JSON.stringify({ success: false, result: null, errors: [{ message }] }),
    { status },
  );

describe('FetchCloudflareApi', () => {
  let fetchMock: jest.SpyInstance;
  beforeEach(() => {
    fetchMock = jest.spyOn(global, 'fetch');
  });
  afterEach(() => jest.restoreAllMocks());

  it('refuses a non-https base URL', () => {
    expect(() => new FetchCloudflareApi('http://api.cloudflare.test')).toThrow(
      /https/,
    );
  });

  it('puts the token only in the Authorization header', async () => {
    fetchMock.mockResolvedValue(ok({ status: 'active' }));
    await new FetchCloudflareApi(BASE).verifyToken(TOKEN);
    const [url, init] = fetchMock.mock.calls[0] as [string, any];
    expect(url).toBe(`${BASE}/user/tokens/verify`);
    expect(url).not.toContain(TOKEN);
    expect(init.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(init.body).toBeUndefined();
    expect(init.redirect).toBe('error');
  });

  it('treats 401/403 on verify as an invalid token, other errors as failures', async () => {
    const api = new FetchCloudflareApi(BASE);
    fetchMock.mockResolvedValueOnce(fail(401));
    await expect(api.verifyToken(TOKEN)).resolves.toBe(false);
    fetchMock.mockResolvedValueOnce(ok({ status: 'disabled' }));
    await expect(api.verifyToken(TOKEN)).resolves.toBe(false);
  });

  it('retries a read once after a 5xx and returns the second answer', async () => {
    fetchMock
      .mockResolvedValueOnce(fail(503))
      .mockResolvedValueOnce(ok([{ id: ZONE, name: 'Shop.Example' }]));
    const zones = await new FetchCloudflareApi(BASE).listZones(TOKEN);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(zones).toEqual([{ id: ZONE, name: 'shop.example' }]);
  });

  it('does not retry a read on a 4xx', async () => {
    fetchMock.mockResolvedValue(fail(403));
    await expect(
      new FetchCloudflareApi(BASE).listZones(TOKEN),
    ).rejects.toMatchObject({ status: 403 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('NEVER retries a write, even on a timeout or 5xx', async () => {
    const api = new FetchCloudflareApi(BASE);
    const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
    fetchMock.mockRejectedValue(timeout);
    await expect(
      api.updateRecordContent(TOKEN, ZONE, REC, 'v=spf1 -all'),
    ).rejects.toMatchObject({ kind: 'TIMEOUT', status: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(fail(500));
    await expect(
      api.createRecord(TOKEN, ZONE, {
        type: 'TXT',
        name: 'a.example',
        content: 'x',
      }),
    ).rejects.toMatchObject({ status: 500 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('PATCHes only the content field', async () => {
    fetchMock.mockResolvedValue(ok({ id: REC }));
    await new FetchCloudflareApi(BASE).updateRecordContent(
      TOKEN,
      ZONE,
      REC,
      'v=spf1 -all',
    );
    const [url, init] = fetchMock.mock.calls[0] as [string, any];
    expect(url).toBe(`${BASE}/zones/${ZONE}/dns_records/${REC}`);
    expect(init.method).toBe('PATCH');
    expect(JSON.parse(init.body)).toEqual({ content: 'v=spf1 -all' });
  });

  it('forces DNS-only (proxied:false) on CNAME and TXT updates, and sends nothing extra for MX', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(ok({ id: REC })));
    const api = new FetchCloudflareApi(BASE);
    await api.updateRecordContent(TOKEN, ZONE, REC, 'a.example', 'CNAME');
    await api.updateRecordContent(TOKEN, ZONE, REC, 'v=DKIM1; p=x', 'TXT');
    await api.updateRecordContent(TOKEN, ZONE, REC, 'mx.example', 'MX');
    const bodies = fetchMock.mock.calls.map((c) =>
      JSON.parse((c as [string, any])[1].body),
    );
    expect(bodies[0]).toEqual({ content: 'a.example', proxied: false });
    expect(bodies[1]).toEqual({ content: 'v=DKIM1; p=x', proxied: false });
    expect(bodies[2]).toEqual({ content: 'mx.example' });
  });

  it('creates every record type DNS-only and sends the MX priority', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(ok({ id: REC })));
    const api = new FetchCloudflareApi(BASE);
    for (const rec of [
      { type: 'TXT', name: 'a.example', content: 'x' },
      { type: 'CNAME', name: 'b.a.example', content: 'x.example' },
      { type: 'MX', name: 'a.example', content: 'mx.example', priority: 10 },
    ]) {
      await api.createRecord(TOKEN, ZONE, rec);
    }
    const bodies = fetchMock.mock.calls.map((c) =>
      JSON.parse((c as [string, any])[1].body),
    );
    expect(bodies.every((b) => b.proxied === false && b.ttl === 1)).toBe(true);
    expect(bodies[2].priority).toBe(10);
    expect(bodies[0].priority).toBeUndefined();
  });

  it('deletes exactly one record by validated id, never retried', async () => {
    fetchMock.mockResolvedValue(ok({ id: REC }));
    await new FetchCloudflareApi(BASE).deleteRecord(TOKEN, ZONE, REC);
    const [url, init] = fetchMock.mock.calls[0] as [string, any];
    expect(url).toBe(`${BASE}/zones/${ZONE}/dns_records/${REC}`);
    expect(init.method).toBe('DELETE');
    fetchMock.mockClear();
    await expect(
      new FetchCloudflareApi(BASE).deleteRecord(TOKEN, ZONE, '../../zones'),
    ).rejects.toMatchObject({ status: 400 });
    expect(fetchMock).not.toHaveBeenCalled();
    fetchMock.mockResolvedValue(fail(503));
    await expect(
      new FetchCloudflareApi(BASE).deleteRecord(TOKEN, ZONE, REC),
    ).rejects.toMatchObject({ status: 503 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns the id of a created record', async () => {
    fetchMock.mockResolvedValue(ok({ id: REC }));
    await expect(
      new FetchCloudflareApi(BASE).createRecord(TOKEN, ZONE, {
        type: 'CNAME',
        name: '_dmarc.a.example',
        content: 'x.example',
      }),
    ).resolves.toEqual({ id: REC });
    const body = JSON.parse((fetchMock.mock.calls[0] as [string, any])[1].body);
    expect(body).toMatchObject({ proxied: false, ttl: 1 });
  });

  it('rejects identifiers that could change the request path', async () => {
    const api = new FetchCloudflareApi(BASE);
    await expect(api.getZone(TOKEN, '../user/tokens')).rejects.toBeInstanceOf(
      CloudflareApiError,
    );
    await expect(
      api.updateRecordContent(TOKEN, ZONE, '../../zones', 'x'),
    ).rejects.toBeInstanceOf(CloudflareApiError);
    await expect(
      api.listRecords(TOKEN, 'a/b', 'TXT', 'x.example'),
    ).rejects.toBeInstanceOf(CloudflareApiError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('encodes the record name and type in the query string', async () => {
    fetchMock.mockResolvedValue(ok([]));
    await new FetchCloudflareApi(BASE).listRecords(
      TOKEN,
      ZONE,
      'TXT',
      'a.example&per_page=1',
    );
    const url = (fetchMock.mock.calls[0] as [string])[0];
    expect(url).toContain('name=a.example%26per_page%3D1');
  });

  it('rejects malformed Cloudflare responses instead of trusting them', async () => {
    const api = new FetchCloudflareApi(BASE);
    fetchMock.mockResolvedValueOnce(ok([{ id: 5, name: 'x' }]));
    await expect(api.listZones(TOKEN)).rejects.toMatchObject({
      kind: 'INVALID',
    });
    fetchMock.mockResolvedValueOnce(ok('not-a-list'));
    await expect(
      api.listRecords(TOKEN, ZONE, 'TXT', 'a.example'),
    ).rejects.toMatchObject({ kind: 'INVALID' });
    fetchMock.mockResolvedValueOnce(ok([{ id: REC, type: 'TXT', name: 'a' }]));
    await expect(
      api.listRecords(TOKEN, ZONE, 'TXT', 'a'),
    ).rejects.toMatchObject({ kind: 'INVALID' });
  });

  it('maps a missing zone to null and ignores the legacy permissions field', async () => {
    const api = new FetchCloudflareApi(BASE);
    fetchMock.mockResolvedValueOnce(fail(404));
    await expect(api.getZone(TOKEN, ZONE)).resolves.toBeNull();
    fetchMock.mockResolvedValueOnce(
      ok({
        id: ZONE,
        name: 'a.example',
        status: 'active',
        // legacy user-membership data: must never be surfaced as token scope
        permissions: ['#dns_records:edit'],
      }),
    );
    await expect(api.getZone(TOKEN, ZONE)).resolves.toEqual({
      id: ZONE,
      name: 'a.example',
      status: 'active',
    });
  });

  it('never puts the token or upstream text into thrown errors for network failures', async () => {
    fetchMock.mockRejectedValue(new Error(`connect failed for ${TOKEN}`));
    let err: any;
    try {
      await new FetchCloudflareApi(BASE).createRecord(TOKEN, ZONE, {
        type: 'TXT',
        name: 'a.example',
        content: 'x',
      });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(CloudflareApiError);
    expect(err.kind).toBe('NETWORK');
    expect(err.message).not.toContain(TOKEN);
  });

  describe('probeDnsEdit', () => {
    const api = () => new FetchCloudflareApi(BASE);
    it('true when Cloudflare authorises the call and rejects the bogus record', async () => {
      fetchMock.mockResolvedValue(fail(400, 'invalid type'));
      await expect(api().probeDnsEdit(TOKEN, ZONE)).resolves.toBe(true);
      const [url, init] = fetchMock.mock.calls[0] as [string, any];
      expect(url).toBe(`${BASE}/zones/${ZONE}/dns_records`);
      expect(init.method).toBe('POST');
      // an invalid record type can never be stored
      expect(JSON.parse(init.body).type).toBe('DP_PERMISSION_PROBE');
    });
    it('false on 401/403', async () => {
      fetchMock.mockResolvedValueOnce(fail(403));
      await expect(api().probeDnsEdit(TOKEN, ZONE)).resolves.toBe(false);
      fetchMock.mockResolvedValueOnce(fail(401));
      await expect(api().probeDnsEdit(TOKEN, ZONE)).resolves.toBe(false);
    });
    it('null (unknown) on 5xx, 429 and timeouts, and never retries', async () => {
      fetchMock.mockResolvedValueOnce(fail(500));
      await expect(api().probeDnsEdit(TOKEN, ZONE)).resolves.toBeNull();
      fetchMock.mockResolvedValueOnce(fail(429));
      await expect(api().probeDnsEdit(TOKEN, ZONE)).resolves.toBeNull();
      fetchMock.mockRejectedValueOnce(
        Object.assign(new Error('t'), { name: 'TimeoutError' }),
      );
      await expect(api().probeDnsEdit(TOKEN, ZONE)).resolves.toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(3);
    });
    it('cleans up after itself if Cloudflare ever accepts the probe', async () => {
      fetchMock
        .mockResolvedValueOnce(ok({ id: REC }))
        .mockResolvedValueOnce(ok({ id: REC }));
      await expect(api().probeDnsEdit(TOKEN, ZONE)).resolves.toBe(true);
      const [url, init] = fetchMock.mock.calls[1] as [string, any];
      expect(init.method).toBe('DELETE');
      expect(url).toBe(`${BASE}/zones/${ZONE}/dns_records/${REC}`);
    });
  });
});
