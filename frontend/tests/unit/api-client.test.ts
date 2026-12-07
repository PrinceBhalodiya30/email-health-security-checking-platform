import { apiRequest } from '@/lib/api/client';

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

  afterEach(() => {
    jest.restoreAllMocks();
  });
});
