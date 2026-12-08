import {
  fetchDmarcReports,
  fetchDmarcSetup,
  fetchDmarcSources,
  fetchDomainVerificationStatus,
  fetchMonitoringFindings,
  regenerateDomainVerificationChallenge,
  rotateDmarcSetup,
} from '@/features/protection/api/protection.api';
import { ApiError } from '@/lib/api/client';

describe('Protection API Integration', () => {
  beforeEach(() => {
    global.fetch = jest.fn();
    Object.defineProperty(document, 'cookie', {
      writable: true,
      value: 'ehp_csrf=csrf-test-token',
    });
  });

  it('fetches domain verification status and regenerates challenge with CSRF header', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          domainId: 'dom-1',
          domain: 'mystore.com',
          verificationStatus: 'PENDING',
          method: 'DNS_TXT',
          txtName: '_emailhealth-verify.mystore.com',
          verifiedAt: null,
          lastCheckedAt: null,
          failureCount: 0,
          graceUntil: null,
          hasActiveChallenge: false,
          challengeExpiresAt: null,
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          verificationId: 'ver-2',
          domainId: 'dom-1',
          domain: 'mystore.com',
          txtName: '_emailhealth-verify.mystore.com',
          txtValue: 'emailhealth-verify=abc',
          expiresAt: '2026-12-09T00:00:00Z',
        }),
      });

    const status = await fetchDomainVerificationStatus('dom-1');
    expect(status.verificationStatus).toBe('PENDING');

    const regen = await regenerateDomainVerificationChallenge('dom-1');
    expect(regen.txtValue).toBe('emailhealth-verify=abc');
    expect(global.fetch).toHaveBeenLastCalledWith(
      expect.stringContaining('/domains/dom-1/verification/regenerate'),
      expect.objectContaining({
        method: 'POST',
        credentials: 'include',
        headers: expect.objectContaining({
          'X-CSRF-Token': 'csrf-test-token',
        }),
      }),
    );
  });

  it('fetches monitoring findings, DMARC setup/reports/sources, and rotates DMARC token', async () => {
    (global.fetch as jest.Mock)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ items: [], total: 0, page: 1, limit: 10 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          domainId: 'dom-1',
          domain: 'mystore.com',
          isVerified: true,
          ruaAddress: null,
          ruaValue: null,
          suggestedDmarcRecord: null,
          rotatedAt: null,
          inboundConfigured: false,
          inboundProvider: 'none',
          operationalStatus: 'NOT_CONFIGURED',
          statusNote: 'Not configured',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          domainId: 'dom-1',
          domain: 'mystore.com',
          isVerified: true,
          ruaAddress: 'dmarc+new@dmarc.test',
          ruaValue: 'mailto:dmarc+new@dmarc.test',
          suggestedDmarcRecord: 'v=DMARC1; p=none; rua=mailto:dmarc+new@dmarc.test',
          rotatedAt: '2026-12-07T00:00:00Z',
          inboundConfigured: true,
          inboundProvider: 'webhook',
          operationalStatus: 'OPERATIONAL',
          statusNote: 'Configured',
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ items: [], total: 0, page: 1, limit: 10 }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ items: [], total: 0, page: 1, limit: 20 }),
      });

    await fetchMonitoringFindings('dom-1', 1, 10);
    const setup = await fetchDmarcSetup('dom-1');
    expect(setup.operationalStatus).toBe('NOT_CONFIGURED');

    const rotated = await rotateDmarcSetup('dom-1');
    expect(rotated.ruaAddress).toBe('dmarc+new@dmarc.test');

    await fetchDmarcReports('dom-1', 1, 10);
    await fetchDmarcSources('dom-1', 1, 20);
  });

  it('propagates ApiError on forbidden or rate-limited responses', async () => {
    (global.fetch as jest.Mock).mockResolvedValueOnce({
      ok: false,
      status: 429,
      json: async () => ({
        message: 'Too many requests',
        retryAfterSeconds: 60,
      }),
    });

    await expect(fetchDomainVerificationStatus('dom-1')).rejects.toMatchObject({
      name: 'ApiError',
      statusCode: 429,
      retryAfterSeconds: 60,
    } satisfies Partial<ApiError>);
  });
});
