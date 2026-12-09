import { Injectable } from '@nestjs/common';
import * as tls from 'node:tls';
import { lookup } from 'node:dns/promises';
import { DomainChecker } from '../../domain/checker.interface';
import { CheckerContext, CheckerResult } from '../../domain/scanner.types';
import { DOMAIN_CHECKER_VERSION } from './checker.constants';

const TLS_TIMEOUT_MS = 5_000;

@Injectable()
export class TlsCertificateChecker implements DomainChecker {
  readonly checkType = 'TLS_CERTIFICATE' as const;

  async execute(context: CheckerContext): Promise<CheckerResult> {
    const observedAt = new Date();
    try {
      await this.assertPublicResolution(context.domain);
    } catch (error) {
      return this.unavailableResult(
        observedAt,
        error instanceof Error ? error.message : 'TLS DNS resolution failed',
      );
    }

    try {
      const certificate = await this.connect(context.domain);
      if (!certificate.valid_to) {
        return this.unavailableResult(
          observedAt,
          'The HTTPS server returned no certificate expiry date.',
        );
      }

      const expiresAt = new Date(certificate.valid_to);
      if (Number.isNaN(expiresAt.getTime())) {
        return this.unavailableResult(
          observedAt,
          'The HTTPS server returned an invalid certificate expiry date.',
        );
      }

      const daysRemaining = Math.floor(
        (expiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000),
      );
      const validNow =
        certificate.valid_from &&
        new Date(certificate.valid_from).getTime() <= Date.now() &&
        daysRemaining >= 0;

      if (!validNow || certificate.authorizationError) {
        return {
          checkType: this.checkType,
          category: 'SECURITY',
          logicalStatus: 'FAIL',
          severity: daysRemaining <= 0 ? 'CRITICAL' : 'HIGH',
          observedValue: expiresAt.toISOString(),
          expectedCondition: 'Valid, currently trusted TLS certificate',
          evidence: {
            validFrom: certificate.valid_from,
            validTo: certificate.valid_to,
            expiresAt: expiresAt.toISOString(),
            daysRemaining,
            subject: certificate.subject?.CN ?? null,
            authorizationError: certificate.authorizationError ?? null,
            selfSigned:
              certificate.authorizationError === 'DEPTH_ZERO_SELF_SIGNED_CERT',
          },
          source: 'https-tls',
          observedAt,
          explanation:
            daysRemaining <= 0
              ? 'The HTTPS certificate has expired.'
              : `The HTTPS certificate is not currently valid or trusted: ${certificate.authorizationError ?? 'validity check failed'}.`,
          recommendationCode:
            daysRemaining <= 0
              ? 'RENEW_TLS_CERTIFICATE'
              : 'FIX_TLS_CERTIFICATE',
          errorReason: null,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [],
        };
      }

      if (daysRemaining <= 30) {
        return {
          checkType: this.checkType,
          category: 'SECURITY',
          logicalStatus: 'WARNING',
          severity: daysRemaining <= 7 ? 'HIGH' : 'MEDIUM',
          observedValue: expiresAt.toISOString(),
          expectedCondition: 'TLS certificate expiry > 30 days',
          evidence: {
            validFrom: certificate.valid_from,
            validTo: certificate.valid_to,
            expiresAt: expiresAt.toISOString(),
            daysRemaining,
            subject: certificate.subject?.CN ?? null,
            authorizationError: null,
          },
          source: 'https-tls',
          observedAt,
          explanation: `The HTTPS certificate expires in ${daysRemaining} day(s).`,
          recommendationCode: 'RENEW_TLS_CERTIFICATE',
          errorReason: null,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [],
        };
      }

      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: 'PASS',
        severity: 'LOW',
        observedValue: expiresAt.toISOString(),
        expectedCondition: 'TLS certificate expiry > 30 days',
        evidence: {
          validFrom: certificate.valid_from,
          validTo: certificate.valid_to,
          expiresAt: expiresAt.toISOString(),
          daysRemaining,
          subject: certificate.subject?.CN ?? null,
          authorizationError: null,
        },
        source: 'https-tls',
        observedAt,
        explanation: `The HTTPS certificate is valid for ${daysRemaining} more day(s).`,
        recommendationCode: null,
        errorReason: null,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [],
      };
    } catch (error) {
      return this.unavailableResult(
        observedAt,
        error instanceof Error ? error.message : 'TLS connection failed',
      );
    }
  }

  private unavailableResult(observedAt: Date, reason: string): CheckerResult {
    return {
      checkType: this.checkType,
      category: 'SECURITY',
      logicalStatus: 'NOT_ASSESSED',
      severity: 'LOW',
      observedValue: null,
      expectedCondition: 'HTTPS certificate connection completes',
      evidence: { unavailable: true, reason },
      source: 'https-tls',
      observedAt,
      explanation:
        'The HTTPS certificate could not be assessed because the connection was unavailable.',
      recommendationCode: null,
      errorReason: reason,
      checkerVersion: DOMAIN_CHECKER_VERSION,
      dnsRecords: [],
    };
  }

  private async assertPublicResolution(hostname: string): Promise<void> {
    const addresses = await lookup(hostname, {
      all: true,
      verbatim: true,
    });
    if (
      addresses.length === 0 ||
      addresses.some((address) => this.isPrivateAddress(address.address))
    ) {
      throw new Error('TLS target resolved to a non-public address');
    }
  }

  private isPrivateAddress(address: string): boolean {
    const value = address.toLowerCase();
    return (
      value === '::1' ||
      value.startsWith('fe80:') ||
      value.startsWith('fc') ||
      value.startsWith('fd') ||
      /^(10|127)\./.test(value) ||
      /^169\.254\./.test(value) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(value) ||
      /^192\.168\./.test(value) ||
      /^0\./.test(value)
    );
  }

  private connect(hostname: string): Promise<
    tls.PeerCertificate & {
      authorizationError?: Error | string | null;
    }
  > {
    return new Promise((resolve, reject) => {
      const socket = tls.connect(
        {
          host: hostname,
          port: 443,
          servername: hostname,
          rejectUnauthorized: false,
        },
        () => {
          const certificate = socket.getPeerCertificate(
            true,
          ) as tls.PeerCertificate & {
            authorizationError?: Error | string | null;
          };
          certificate.authorizationError =
            (socket as tls.TLSSocket & { authorizationError?: Error | string })
              .authorizationError ?? null;
          socket.end();
          resolve(certificate);
        },
      );
      socket.setTimeout(TLS_TIMEOUT_MS, () =>
        socket.destroy(new Error('TLS connection timed out')),
      );
      socket.once('error', reject);
    });
  }
}
