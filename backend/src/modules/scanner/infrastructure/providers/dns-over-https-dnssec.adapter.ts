import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SafeHttpClientService } from '../../../../infrastructure/security/safe-http-client.service';
import {
  DnssecLookupResult,
  DnssecProvider,
} from '../../domain/dnssec-provider.interface';

interface DohJsonResponse {
  Status?: number;
  AD?: boolean;
  Answer?: unknown[];
}

@Injectable()
export class DnsOverHttpsDnssecAdapter implements DnssecProvider {
  constructor(
    private readonly configService: ConfigService,
    private readonly httpClient: SafeHttpClientService,
  ) {}

  async checkDnssec(domain: string): Promise<DnssecLookupResult> {
    const dohUrl = this.configService.get<string>('DOH_DNSSEC_URL', '').trim();

    if (!dohUrl) {
      return {
        status: 'UNCONFIGURED',
        adFlag: null,
        source: 'none',
        observedAt: new Date(),
        reason:
          'DNSSEC could not be assessed because no validating DNS-over-HTTPS resolver is configured (set DOH_DNSSEC_URL, e.g. https://dns.google/resolve)',
      };
    }

    const url = `${dohUrl}?name=${encodeURIComponent(domain)}&type=SOA&do=1&cd=0`;
    try {
      const response = await this.httpClient.get(url, {
        allowHttp: false,
        maxRedirects: 2,
        timeoutMs: 5_000,
        maxResponseBytes: 65_536,
        headers: {
          Accept: 'application/dns-json',
          'User-Agent': 'EmailHealthSecurityPlatform/1.0',
        },
      });

      if (response.statusCode !== 200) {
        return {
          status: 'INDETERMINATE',
          adFlag: null,
          source: dohUrl,
          observedAt: new Date(),
          reason: `DoH resolver returned HTTP ${response.statusCode}`,
        };
      }

      const parsed = JSON.parse(response.body) as DohJsonResponse;
      if (typeof parsed.AD !== 'boolean') {
        return {
          status: 'INDETERMINATE',
          adFlag: null,
          source: dohUrl,
          observedAt: new Date(),
          reason: 'DoH resolver did not expose DNSSEC AD validation flag',
        };
      }

      if (parsed.Status === 2) {
        const checkingDisabledUrl = `${dohUrl}?name=${encodeURIComponent(domain)}&type=SOA&do=1&cd=1`;
        try {
          const repeat = await this.httpClient.get(checkingDisabledUrl, {
            allowHttp: false,
            maxRedirects: 2,
            timeoutMs: 5_000,
            maxResponseBytes: 65_536,
            headers: {
              Accept: 'application/dns-json',
              'User-Agent': 'EmailHealthSecurityPlatform/1.0',
            },
          });
          if (repeat.statusCode !== 200) {
            return {
              status: 'INDETERMINATE',
              adFlag: null,
              source: dohUrl,
              observedAt: new Date(),
              reason: `DNSSEC checking-disabled retry returned HTTP ${repeat.statusCode}`,
            };
          }
          const repeated = JSON.parse(repeat.body) as DohJsonResponse;
          if (
            repeated.Status === 0 &&
            Array.isArray(repeated.Answer) &&
            repeated.Answer.length > 0
          ) {
            return {
              status: 'BOGUS',
              adFlag: false,
              source: dohUrl,
              observedAt: new Date(),
              reason:
                'DNSSEC validation failed: SERVFAIL while cd=0 and NOERROR with an answer while cd=1',
            };
          }
          return {
            status: 'INDETERMINATE',
            adFlag: null,
            source: dohUrl,
            observedAt: new Date(),
            reason:
              'DNSSEC validation was SERVFAIL and the checking-disabled retry did not return DNS data',
          };
        } catch (error) {
          return {
            status: 'ERROR',
            adFlag: null,
            source: dohUrl,
            observedAt: new Date(),
            reason:
              error instanceof Error
                ? error.message
                : 'DNSSEC checking-disabled retry failed',
          };
        }
      }

      return {
        status: parsed.AD ? 'SECURE' : 'INSECURE',
        adFlag: parsed.AD,
        source: dohUrl,
        observedAt: new Date(),
        reason: null,
      };
    } catch (error) {
      return {
        status: 'ERROR',
        adFlag: null,
        source: dohUrl,
        observedAt: new Date(),
        reason:
          error instanceof Error ? error.message : 'DoH DNSSEC lookup failed',
      };
    }
  }
}
