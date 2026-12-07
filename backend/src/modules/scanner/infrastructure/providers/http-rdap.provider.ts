import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../../infrastructure/database/prisma.service';
import { SafeHttpClientService } from '../../../../infrastructure/security/safe-http-client.service';
import {
  RdapLookupResult,
  RdapProvider,
} from '../../domain/rdap-provider.interface';

interface RdapResponseShape {
  status?: string[];
  events?: Array<{ eventAction?: string; eventDate?: string }>;
  entities?: Array<{
    roles?: string[];
    vcardArray?: unknown[];
  }>;
}

const RDAP_USER_AGENT =
  'EmailHealthSecurityPlatform/1.0 (+https://github.com/email-health-platform)';
const RDAP_HEADERS = {
  'User-Agent': RDAP_USER_AGENT,
  Accept: 'application/rdap+json, application/json',
};
const IANA_BOOTSTRAP_URL = 'https://data.iana.org/rdap/dns.json';
const BOOTSTRAP_TTL_MS = 24 * 60 * 60 * 1000;

interface IanaBootstrapShape {
  services?: Array<[string[], string[]]>;
}

@Injectable()
export class HttpRdapProvider implements RdapProvider {
  private bootstrapCache: {
    expiresAt: number;
    tldToBaseUrl: Map<string, string>;
  } | null = null;

  constructor(
    private readonly configService: ConfigService,
    private readonly httpClient: SafeHttpClientService,
    private readonly prisma: PrismaService,
  ) {}

  async lookupDomain(domain: string): Promise<RdapLookupResult> {
    const enabled = this.configService.get<boolean>('RDAP_ENABLED', true);
    if (!enabled) {
      return {
        status: 'UNSUPPORTED',
        source: 'rdap-disabled',
        observedAt: new Date(),
        expiresAt: null,
        registrar: null,
        domainStatus: [],
        reason: 'RDAP lookup is disabled by configuration',
      };
    }

    const cacheKey = `rdap:domain:${domain}`;
    const cached = await this.prisma.rdap_cache.findUnique({
      where: { key: cacheKey },
    });

    if (cached && cached.expires_at.getTime() > Date.now()) {
      const payload = cached.response as unknown as RdapLookupResult;
      return {
        ...payload,
        source: this.rdapSourceName(
          typeof payload.source === 'string' ? payload.source : '',
        ),
        observedAt: new Date(payload.observedAt),
      };
    }

    const fallbackUrl = `https://rdap.org/domain/${encodeURIComponent(domain)}`;
    const targetUrl = await this.resolveRdapUrl(domain);
    const candidateUrls =
      targetUrl === fallbackUrl ? [targetUrl] : [targetUrl, fallbackUrl];

    let lastFailure: RdapLookupResult | null = null;
    for (const url of candidateUrls) {
      const attempt = await this.lookupFromUrl(url, domain, cacheKey);
      if (
        attempt.status === 'FOUND' ||
        attempt.status === 'REDACTED' ||
        attempt.status === 'NOT_FOUND'
      ) {
        return attempt;
      }
      lastFailure = attempt;
    }

    return (
      lastFailure ?? {
        status: 'ERROR',
        source: targetUrl,
        observedAt: new Date(),
        expiresAt: null,
        registrar: null,
        domainStatus: [],
        reason: 'RDAP lookup failed',
      }
    );
  }

  private async lookupFromUrl(
    targetUrl: string,
    _domain: string,
    cacheKey: string,
  ): Promise<RdapLookupResult> {
    try {
      const response = await this.fetchWithBoundedRetry(targetUrl);

      if (response.statusCode === 404) {
        return {
          status: 'NOT_FOUND',
          source: this.rdapSourceName(response.finalUrl),
          observedAt: new Date(),
          expiresAt: null,
          registrar: null,
          domainStatus: [],
          reason: 'Domain not found in RDAP directory',
        };
      }

      if (response.statusCode !== 200) {
        return {
          status: 'UNAVAILABLE',
          source: this.rdapSourceName(response.finalUrl),
          observedAt: new Date(),
          expiresAt: null,
          registrar: null,
          domainStatus: [],
          reason: `RDAP endpoint returned HTTP ${response.statusCode}`,
        };
      }

      const parsed = JSON.parse(response.body) as RdapResponseShape;
      if (typeof parsed !== 'object' || parsed === null) {
        return {
          status: 'ERROR',
          source: this.rdapSourceName(response.finalUrl),
          observedAt: new Date(),
          expiresAt: null,
          registrar: null,
          domainStatus: [],
          reason: 'RDAP response payload was not a valid JSON object',
        };
      }

      const expiryEvent = Array.isArray(parsed.events)
        ? parsed.events.find(
            (e) =>
              e.eventAction === 'expiration' && typeof e.eventDate === 'string',
          )
        : undefined;
      const registrationEvent = Array.isArray(parsed.events)
        ? parsed.events.find(
            (e) =>
              e.eventAction === 'registration' &&
              typeof e.eventDate === 'string',
          )
        : undefined;
      const expiresAt = expiryEvent?.eventDate ?? null;
      const registeredAt = registrationEvent?.eventDate ?? null;

      const result: RdapLookupResult = {
        status: expiresAt || registeredAt ? 'FOUND' : 'REDACTED',
        source: this.rdapSourceName(response.finalUrl),
        observedAt: new Date(),
        expiresAt,
        registeredAt,
        registrar: this.extractRegistrar(parsed.entities),
        domainStatus: Array.isArray(parsed.status)
          ? parsed.status.filter((s): s is string => typeof s === 'string')
          : [],
        reason:
          expiresAt || registeredAt
            ? null
            : 'RDAP response did not include an expiration date (redacted or unsupported by registry)',
      };

      const ttlHours = this.configService.get<number>(
        'RDAP_CACHE_TTL_HOURS',
        24,
      );
      const expiresCacheAt = new Date(Date.now() + ttlHours * 3600 * 1000);
      await this.prisma.rdap_cache.upsert({
        where: { key: cacheKey },
        create: {
          key: cacheKey,
          response: result as unknown as Prisma.InputJsonValue,
          fetched_at: new Date(),
          expires_at: expiresCacheAt,
        },
        update: {
          response: result as unknown as Prisma.InputJsonValue,
          fetched_at: new Date(),
          expires_at: expiresCacheAt,
        },
      });

      return result;
    } catch (error) {
      return {
        status: 'ERROR',
        source: this.rdapSourceName(targetUrl),
        observedAt: new Date(),
        expiresAt: null,
        registrar: null,
        domainStatus: [],
        reason: error instanceof Error ? error.message : 'RDAP lookup failed',
      };
    }
  }

  private async resolveRdapUrl(domain: string): Promise<string> {
    const tld = domain.split('.').pop()?.toLowerCase() ?? '';
    const encodedDomain = encodeURIComponent(domain);
    const fallbackUrl = `https://rdap.org/domain/${encodedDomain}`;
    if (!tld) {
      return fallbackUrl;
    }

    const baseUrl = await this.lookupBootstrapBaseUrl(tld);
    if (!baseUrl) {
      return fallbackUrl;
    }

    const normalizedBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    return `${normalizedBase}domain/${encodedDomain}`;
  }

  private async lookupBootstrapBaseUrl(tld: string): Promise<string | null> {
    if (this.bootstrapCache && this.bootstrapCache.expiresAt > Date.now()) {
      return this.bootstrapCache.tldToBaseUrl.get(tld) ?? null;
    }

    try {
      const response = await this.httpClient.get(IANA_BOOTSTRAP_URL, {
        allowHttp: false,
        maxRedirects: 2,
        timeoutMs: 4_000,
        maxResponseBytes: 1_048_576,
        headers: RDAP_HEADERS,
      });
      if (response.statusCode !== 200) {
        return null;
      }

      const parsed = JSON.parse(response.body) as IanaBootstrapShape;
      const tldToBaseUrl = new Map<string, string>();
      for (const entry of parsed.services ?? []) {
        const [tlds, urls] = entry;
        const httpsUrl = Array.isArray(urls)
          ? urls.find((u) => typeof u === 'string' && u.startsWith('https://'))
          : undefined;
        if (!httpsUrl || !Array.isArray(tlds)) continue;
        for (const t of tlds) {
          if (typeof t === 'string') {
            tldToBaseUrl.set(t.toLowerCase(), httpsUrl);
          }
        }
      }

      this.bootstrapCache = {
        expiresAt: Date.now() + BOOTSTRAP_TTL_MS,
        tldToBaseUrl,
      };
      return tldToBaseUrl.get(tld) ?? null;
    } catch {
      return null;
    }
  }

  private async fetchWithBoundedRetry(url: string) {
    const opts = {
      allowHttp: false,
      maxRedirects: 3,
      timeoutMs: 8_000,
      maxResponseBytes: 524_288,
      headers: RDAP_HEADERS,
    };

    let first;
    try {
      first = await this.httpClient.get(url, opts);
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 400));
      return this.httpClient.get(url, opts);
    }

    if (first.statusCode !== 429 && first.statusCode < 500) {
      return first;
    }

    const retryAfterHeader = first.headers['retry-after'];
    const retrySeconds =
      typeof retryAfterHeader === 'string' ? Number(retryAfterHeader) : 1;
    const delayMs = Math.min(
      Math.max(Number.isFinite(retrySeconds) ? retrySeconds * 1000 : 500, 250),
      1_500,
    );
    await new Promise((resolve) => setTimeout(resolve, delayMs));

    return this.httpClient.get(url, opts);
  }

  private rdapSourceName(url: string): 'registry RDAP' | 'rdap.org fallback' {
    return url.includes('rdap.org/') ? 'rdap.org fallback' : 'registry RDAP';
  }

  private extractRegistrar(
    entities?: RdapResponseShape['entities'],
  ): string | null {
    if (!Array.isArray(entities)) {
      return null;
    }
    const registrar = entities.find((e) => e.roles?.includes('registrar'));
    if (!registrar || !Array.isArray(registrar.vcardArray)) {
      return null;
    }
    const vcardItems = registrar.vcardArray[1];
    if (!Array.isArray(vcardItems)) {
      return null;
    }
    for (const item of vcardItems) {
      if (
        Array.isArray(item) &&
        item[0] === 'fn' &&
        typeof item[3] === 'string'
      ) {
        return item[3];
      }
    }
    return null;
  }
}
