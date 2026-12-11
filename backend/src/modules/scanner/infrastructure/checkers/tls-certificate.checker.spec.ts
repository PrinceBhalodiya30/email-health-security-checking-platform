import { DnsResolver } from '../../../../infrastructure/dns/dns-resolver.interface';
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

  describe('combined website + mail-server assessment (controlled fixtures)', () => {
    const goodWebsite = {
      host: 'example.com',
      reachable: true,
      certificate: {
        status: 'PASS' as const,
        detail: 'ok',
        subject: 'example.com',
        issuer: 'Fixture CA',
        validFrom: '2026-01-01T00:00:00.000Z',
        validTo: '2027-06-01T00:00:00.000Z',
        daysRemaining: 170,
        trusted: true,
        authorizationError: null,
        selfSigned: false,
        tlsVersion: 'TLSv1.3',
      },
      redirect: {
        status: 'PASS' as const,
        detail: 'redirects',
        httpStatus: 301,
        location: 'https://example.com/',
        permanent: true,
      },
      hsts: {
        status: 'PASS' as const,
        detail: 'ok',
        present: true,
        maxAgeSeconds: 31536000,
        includeSubDomains: true,
        preload: false,
        header: 'max-age=31536000; includeSubDomains',
      },
    };
    const skippedMx = (host: string) => ({
      host,
      status: 'SKIPPED' as const,
      detail: 'Skipped: blocked',
      skippedReason: 'Could not connect to port 25 (ETIMEDOUT)',
      startTlsOffered: null,
      tlsVersion: null,
      cipher: null,
      certificate: null,
    });
    const makeChecker = (
      overrides: NonNullable<TlsCertificateChecker['overrides']>,
    ) => {
      const dns = {
        resolveMx: jest.fn().mockResolvedValue([
          { exchange: 'mx2.example.com.', priority: 20 },
          { exchange: 'mx1.example.com.', priority: 10 },
          { exchange: 'mx3.example.com.', priority: 30 },
          { exchange: 'mx4.example.com.', priority: 40 },
        ]),
      } as unknown as DnsResolver;
      const checker = new TlsCertificateChecker(dns);
      checker.overrides = overrides;
      return { checker, dns };
    };
    const ctx = { scanId: 's', domain: 'example.com', rulesVersion: 'v1' };

    it('PASSes when website and mail probes are clean', async () => {
      const { checker } = makeChecker({
        website: () => Promise.resolve(goodWebsite),
        mxHost: (host) =>
          Promise.resolve({
            ...skippedMx(host),
            status: 'PASS',
            skippedReason: null,
            startTlsOffered: true,
            tlsVersion: 'TLSv1.3',
          }),
      });
      const result = await checker.execute(ctx);
      expect(result.logicalStatus).toBe('PASS');
      expect(result.recommendationCode).toBeNull();
      expect(result.observedValue).toBe('2027-06-01T00:00:00.000Z');
    });

    it('shows mail STARTTLS as SKIPPED without failing or warning, and probes at most 3 hosts in preference order', async () => {
      const probed: string[] = [];
      const { checker } = makeChecker({
        website: () => Promise.resolve(goodWebsite),
        mxHost: (host) => {
          probed.push(host);
          return Promise.resolve(skippedMx(host));
        },
      });
      const result = await checker.execute(ctx);
      expect(probed).toEqual([
        'mx1.example.com',
        'mx2.example.com',
        'mx3.example.com',
      ]);
      expect(result.logicalStatus).toBe('PASS');
      const mail = result.evidence.mailServers as { overall: string };
      expect(mail.overall).toBe('SKIPPED');
      expect(result.explanation).toContain('mail-server STARTTLS (skipped)');
    });

    it('never presents a partly-skipped mail assessment as a complete PASS', async () => {
      const { checker } = makeChecker({
        website: () => Promise.resolve(goodWebsite),
        mxHost: (host) =>
          Promise.resolve(
            host === 'mx1.example.com'
              ? {
                  ...skippedMx(host),
                  status: 'PASS' as const,
                  skippedReason: null,
                  startTlsOffered: true,
                  tlsVersion: 'TLSv1.3',
                }
              : skippedMx(host),
          ),
      });
      const result = await checker.execute(ctx);
      expect(result.logicalStatus).toBe('PASS');
      expect(result.evidence.skippedParts).toEqual([
        'mail-server STARTTLS for 2 of 3 mail server(s) (skipped)',
      ]);
      expect(result.explanation).toContain('Not assessed');
    });

    it('lists a website redirect that could not be assessed (e.g. WAF 403) as not assessed, with PARTIAL coverage', async () => {
      const { checker } = makeChecker({
        website: () =>
          Promise.resolve({
            ...goodWebsite,
            redirect: {
              status: 'NOT_ASSESSED' as const,
              detail: 'Answered 403 to the plain-HTTP check.',
              httpStatus: 403,
              location: null,
              permanent: null,
            },
          }),
        mxHost: (host) => Promise.resolve(skippedMx(host)),
      });
      const result = await checker.execute(ctx);
      expect(result.logicalStatus).toBe('PASS');
      expect(result.evidence.coverage).toBe('PARTIAL');
      expect(result.evidence.skippedParts).toEqual(
        expect.arrayContaining([
          'HTTP-to-HTTPS redirect (not assessed)',
          'mail-server STARTTLS (skipped)',
        ]),
      );
      expect(result.explanation).toContain('Not assessed');
    });

    it('reports FULL coverage only when every part was assessed', async () => {
      const { checker } = makeChecker({
        website: () => Promise.resolve(goodWebsite),
        mxHost: (host) =>
          Promise.resolve({
            ...skippedMx(host),
            status: 'PASS' as const,
            skippedReason: null,
            startTlsOffered: true,
            tlsVersion: 'TLSv1.3',
          }),
      });
      const result = await checker.execute(ctx);
      expect(result.logicalStatus).toBe('PASS');
      expect(result.evidence.coverage).toBe('FULL');
      expect(result.evidence.skippedParts).toEqual([]);
    });

    it('WARNs for missing redirect and HSTS, with redirect taking priority', async () => {
      const { checker } = makeChecker({
        website: () =>
          Promise.resolve({
            ...goodWebsite,
            redirect: {
              ...goodWebsite.redirect,
              status: 'WARNING',
              detail: 'no redirect',
            },
            hsts: {
              ...goodWebsite.hsts,
              status: 'WARNING',
              present: false,
              detail: 'no hsts',
            },
          }),
        mxHost: (host) => Promise.resolve(skippedMx(host)),
      });
      const result = await checker.execute(ctx);
      expect(result.logicalStatus).toBe('WARNING');
      expect(result.recommendationCode).toBe('ENABLE_HTTPS_REDIRECT');
      expect(result.explanation).toContain('no hsts');
    });

    it('FAILs with CRITICAL on an expired website certificate', async () => {
      const { checker } = makeChecker({
        website: () =>
          Promise.resolve({
            ...goodWebsite,
            certificate: {
              ...goodWebsite.certificate,
              status: 'FAIL',
              daysRemaining: -3,
              trusted: false,
              authorizationError: 'CERT_HAS_EXPIRED',
            },
          }),
        mxHost: (host) => Promise.resolve(skippedMx(host)),
      });
      const result = await checker.execute(ctx);
      expect(result.logicalStatus).toBe('FAIL');
      expect(result.severity).toBe('CRITICAL');
      expect(result.recommendationCode).toBe('RENEW_TLS_CERTIFICATE');
    });

    it('turns a genuine mail STARTTLS failure into a WARNING, not a silent pass', async () => {
      const { checker } = makeChecker({
        website: () => Promise.resolve(goodWebsite),
        mxHost: (host) =>
          Promise.resolve({
            ...skippedMx(host),
            status: 'WARNING',
            skippedReason: null,
            startTlsOffered: false,
            detail: 'The server did not advertise STARTTLS',
          }),
      });
      const result = await checker.execute(ctx);
      expect(result.logicalStatus).toBe('WARNING');
      expect(result.recommendationCode).toBe('FIX_MX_STARTTLS');
    });

    it('still assesses mail servers when the domain has no website', async () => {
      const { checker } = makeChecker({
        website: () =>
          Promise.resolve({
            host: null,
            reachable: false,
            certificate: {
              ...goodWebsite.certificate,
              status: 'NOT_ASSESSED',
              validTo: null,
              daysRemaining: null,
            },
            redirect: { ...goodWebsite.redirect, status: 'NOT_ASSESSED' },
            hsts: { ...goodWebsite.hsts, status: 'NOT_ASSESSED' },
          }),
        mxHost: (host) =>
          Promise.resolve({
            ...skippedMx(host),
            status: 'PASS',
            skippedReason: null,
            startTlsOffered: true,
            tlsVersion: 'TLSv1.2',
          }),
      });
      const result = await checker.execute(ctx);
      expect(result.logicalStatus).toBe('PASS');
      expect(result.explanation).toContain('website HTTPS (unreachable)');
      expect(result.observedValue).toBeNull();
    });

    it('is NOT_ASSESSED when neither surface could be assessed', async () => {
      const { checker } = makeChecker({
        website: () =>
          Promise.resolve({
            host: null,
            reachable: false,
            certificate: { ...goodWebsite.certificate, status: 'NOT_ASSESSED' },
            redirect: { ...goodWebsite.redirect, status: 'NOT_ASSESSED' },
            hsts: { ...goodWebsite.hsts, status: 'NOT_ASSESSED' },
          }),
        mxHost: (host) => Promise.resolve(skippedMx(host)),
      });
      const result = await checker.execute(ctx);
      expect(result.logicalStatus).toBe('NOT_ASSESSED');
      expect(result.evidence).toEqual(
        expect.objectContaining({ unavailable: true }),
      );
    });
  });
});
