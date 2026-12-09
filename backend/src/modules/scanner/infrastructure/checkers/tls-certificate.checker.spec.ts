import { TlsCertificateChecker } from './tls-certificate.checker';

describe('TlsCertificateChecker', () => {
  it('returns NOT_ASSESSED for a private or unavailable target instead of expired', async () => {
    const checker = new TlsCertificateChecker();
    const result = await checker.execute({
      scanId: 'scan-1',
      domain: 'localhost',
      rulesVersion: 'v1.1.0',
    });

    expect(result.checkType).toBe('TLS_CERTIFICATE');
    expect(result.logicalStatus).toBe('NOT_ASSESSED');
    expect(result.observedValue).toBeNull();
    expect(result.evidence).toEqual(
      expect.objectContaining({ unavailable: true }),
    );
  });

  it('returns NOT_ASSESSED on an HTTPS connection timeout or refusal', async () => {
    const checker = new TlsCertificateChecker();
    const result = await checker.execute({
      scanId: 'scan-1',
      domain: '127.0.0.1',
      rulesVersion: 'v1.1.0',
    });

    expect(result.logicalStatus).toBe('NOT_ASSESSED');
    expect(result.observedValue).toBeNull();
  });
});
