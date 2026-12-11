import { ApiError, apiRequest } from '@/lib/api/client';

describe('apiRequest', () => {
  it('refreshes and retries /auth/me after an expired access session', async () => {
    const fetchMock = jest.fn();
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fetchMock,
    });
    fetchMock
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
        json: async () => ({ message: 'Session is invalid or expired.' }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ refreshed: true, csrfToken: 'csrf' }),
      } as Response)
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: 'user-1', platformRole: 'ADMIN' }),
      } as Response);

    await expect(apiRequest('/auth/me')).resolves.toEqual({
      id: 'user-1',
      platformRole: 'ADMIN',
    });

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][0]).toContain('/auth/refresh');
  });

  it('sends only one /auth/refresh request when multiple concurrent requests receive 401', async () => {
    let refreshCalls = 0;
    let protectedCalls = 0;

    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/refresh')) {
        refreshCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return {
          ok: true,
          status: 200,
          json: async () => ({ refreshed: true }),
        } as Response;
      }

      protectedCalls += 1;
      if (protectedCalls <= 2) {
        return {
          ok: false,
          status: 401,
          json: async () => ({ message: 'Expired' }),
        } as Response;
      }

      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, endpoint: url }),
      } as Response;
    });

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fetchMock,
    });

    const [resA, resB] = await Promise.all([
      apiRequest<{ ok: boolean }>('/domains'),
      apiRequest<{ ok: boolean }>('/auth/me'),
    ]);

    expect(refreshCalls).toBe(1);
    expect(resA.ok).toBe(true);
    expect(resB.ok).toBe(true);
  });

  it('clears the in-flight refresh lock after failure so subsequent requests can retry refresh', async () => {
    let refreshCalls = 0;

    const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/auth/refresh')) {
        refreshCalls += 1;
        return {
          ok: false,
          status: 401,
          json: async () => ({ message: 'Refresh failed' }),
        } as Response;
      }
      return {
        ok: false,
        status: 401,
        json: async () => ({ message: 'Unauthorized' }),
      } as Response;
    });

    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fetchMock,
    });

    await expect(
      Promise.all([apiRequest('/domains'), apiRequest('/auth/me')]),
    ).rejects.toThrow(ApiError);
    expect(refreshCalls).toBe(1);

    await expect(apiRequest('/domains')).rejects.toThrow(ApiError);
    expect(refreshCalls).toBe(2);
  });

  it('does not count scripted browser events as user activity', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    } as Response);
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fetchMock,
    });

    await apiRequest('/domains');
    expect(fetchMock.mock.calls[0][1].headers).not.toHaveProperty(
      'X-User-Activity',
    );

    window.dispatchEvent(new Event('pointerdown'));

    await apiRequest('/domains');
    expect(fetchMock.mock.calls[1][1].headers).not.toHaveProperty(
      'X-User-Activity',
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });
});
