import { ConfigService } from '@nestjs/config';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { isIP } from 'node:net';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../../infrastructure/dns/dns-resolver.interface';
import { SafeHttpClientService } from '../../../../infrastructure/security/safe-http-client.service';
import { DomainChecker } from '../../domain/checker.interface';
import { CheckerContext, CheckerResult } from '../../domain/scanner.types';
import {
  DOMAIN_CHECKER_VERSION,
  getDnsErrorMessage,
  isDnsNotFoundError,
} from './checker.constants';

const DEFAULT_DOH_FALLBACK_URL = 'https://cloudflare-dns.com/dns-query';

interface DohAddressResponse {
  Status?: number;
  Answer?: Array<{ type?: number; data?: string }>;
}

@Injectable()
export class MtaStsChecker implements DomainChecker {
  readonly checkType = 'MTA_STS' as const;

  constructor(
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
    private readonly httpClient: SafeHttpClientService,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  private async checkMxPresence(
    domain: string,
    observedAt: Date,
  ): Promise<{
    hasMx: boolean;
    mxHosts: string[];
    errorResult?: CheckerResult;
  }> {
    try {
      const mx = await this.dnsResolver.resolveMx(domain);
      const mxHosts = mx
        .filter((r) => Boolean(r.exchange) && r.exchange !== '.')
        .map((r) => r.exchange.replace(/\.$/, '').toLowerCase());
      return {
        hasMx: mx.some((r) => Boolean(r.exchange) && r.exchange !== '.'),
        mxHosts,
      };
    } catch (error) {
      if (isDnsNotFoundError(error)) {
        return { hasMx: false, mxHosts: [] };
      }
      const reason = getDnsErrorMessage(error);
      return {
        hasMx: false,
        mxHosts: [],
        errorResult: {
          checkType: this.checkType,
          category: 'DELIVERY',
          logicalStatus: 'ERROR',
          severity: 'LOW',
          observedValue: null,
          expectedCondition: 'Valid _mta-sts TXT record and HTTPS policy file',
          evidence: { error: reason },
          source: 'dns-txt-mta-sts',
          observedAt,
          explanation:
            'MTA-STS check failed because MX DNS lookup failed due to a resolver error or timeout.',
          recommendationCode: null,
          errorReason: reason,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [],
        },
      };
    }
  }

  private async resolveMtaStsTxt(
    txtName: string,
    observedAt: Date,
  ): Promise<{ dnsTxt: string | null; errorResult?: CheckerResult }> {
    try {
      const rows = await this.dnsResolver.resolveTxt(txtName);
      const strings = rows.map((c) => c.join(''));
      const validTxt = strings.find((record) => {
        const tags = record.split(';').map((part) => part.trim());
        const version = tags.find((tag) => /^v\s*=/i.test(tag));
        const id = tags.find((tag) => /^id\s*=/i.test(tag));
        const idValue = id?.slice(id.indexOf('=') + 1).trim() ?? '';
        return (
          /^v\s*=\s*STSv1$/i.test(version ?? '') &&
          /^[A-Za-z0-9]{1,32}$/.test(idValue)
        );
      });
      return {
        dnsTxt: validTxt ?? null,
      };
    } catch (error) {
      if (isDnsNotFoundError(error)) {
        return { dnsTxt: null };
      }
      const reason = getDnsErrorMessage(error);
      return {
        dnsTxt: null,
        errorResult: {
          checkType: this.checkType,
          category: 'DELIVERY',
          logicalStatus: 'ERROR',
          severity: 'LOW',
          observedValue: null,
          expectedCondition: 'Valid _mta-sts TXT record and HTTPS policy file',
          evidence: { error: reason },
          source: 'dns-txt-mta-sts',
          observedAt,
          explanation: 'MTA-STS DNS lookup failed due to a resolver error.',
          recommendationCode: null,
          errorReason: reason,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [],
        },
      };
    }
  }

  private buildPolicyResponseResult(
    txtName: string,
    dnsTxt: string,
    policyUrl: string,
    statusCode: number,
    observedAt: Date,
  ): CheckerResult {
    const isConfirmedMissing = statusCode === 404 || statusCode === 410;
    return {
      checkType: this.checkType,
      category: 'DELIVERY',
      logicalStatus: isConfirmedMissing ? 'FAIL' : 'ERROR',
      severity: isConfirmedMissing ? 'MEDIUM' : 'LOW',
      observedValue: dnsTxt,
      expectedCondition: 'HTTPS MTA-STS policy file returning HTTP 200',
      evidence: {
        dnsTxt,
        policyUrl,
        policyStatusCode: statusCode,
        policyFetched: false,
      },
      source: 'mta-sts-https',
      observedAt,
      explanation: isConfirmedMissing
        ? `MTA-STS DNS record exists, but fetching ${policyUrl} returned HTTP ${statusCode} (policy not found).`
        : `MTA-STS DNS record exists, but fetching ${policyUrl} returned HTTP ${statusCode}; policy validity could not be confirmed.`,
      recommendationCode: isConfirmedMissing ? 'FIX_MTA_STS_POLICY_HOST' : null,
      errorReason: `HTTP ${statusCode}`,
      checkerVersion: DOMAIN_CHECKER_VERSION,
      dnsRecords: [
        {
          queryName: txtName,
          recordType: 'TXT',
          rcode: 'NOERROR',
          answers: [dnsTxt],
          queriedAt: observedAt,
        },
      ],
    };
  }

  async execute(context: CheckerContext): Promise<CheckerResult> {
    const observedAt = new Date();
    const mxCheck = await this.checkMxPresence(context.domain, observedAt);
    if (mxCheck.errorResult) {
      return mxCheck.errorResult;
    }

    if (!mxCheck.hasMx) {
      return {
        checkType: this.checkType,
        category: 'DELIVERY',
        logicalStatus: 'NOT_ASSESSED',
        severity: 'LOW',
        observedValue: null,
        expectedCondition: 'Valid _mta-sts TXT record and HTTPS policy file',
        evidence: {
          limitation:
            'No MX records exist for this domain; MTA-STS check not applicable.',
        },
        source: 'dns-txt-mta-sts',
        observedAt,
        explanation:
          'No MX records exist for this domain; MTA-STS check skipped.',
        recommendationCode: null,
        errorReason: 'No MX records exist for this domain',
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [],
      };
    }

    const txtName = `_mta-sts.${context.domain}`;
    const policyUrl = `https://mta-sts.${context.domain}/.well-known/mta-sts.txt`;
    const txtResult = await this.resolveMtaStsTxt(txtName, observedAt);
    if (txtResult.errorResult) {
      return txtResult.errorResult;
    }

    const dnsTxt = txtResult.dnsTxt;
    if (!dnsTxt) {
      return {
        checkType: this.checkType,
        category: 'DELIVERY',
        logicalStatus: 'WARNING',
        severity: 'LOW',
        observedValue: null,
        expectedCondition:
          '_mta-sts TXT record and /.well-known/mta-sts.txt policy',
        evidence: { dnsTxt: null, policyFetched: false },
        source: 'dns-txt-mta-sts',
        observedAt,
        explanation: 'No MTA-STS DNS TXT record (v=STSv1) was found.',
        recommendationCode: 'ADD_MTA_STS',
        errorReason: null,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [],
      };
    }

    return this.fetchAndEvaluatePolicy(
      txtName,
      dnsTxt,
      policyUrl,
      mxCheck.mxHosts,
      observedAt,
    );
  }

  private async fetchAndEvaluatePolicy(
    txtName: string,
    dnsTxt: string,
    policyUrl: string,
    mxHosts: string[],
    observedAt: Date,
  ): Promise<CheckerResult> {
    try {
      const response = await this.httpClient.get(policyUrl, {
        allowHttp: false,
        maxRedirects: 0,
        timeoutMs: 5_000,
        maxResponseBytes: 65_536,
      });

      if (response.statusCode >= 300 && response.statusCode < 400) {
        return {
          checkType: this.checkType,
          category: 'DELIVERY',
          logicalStatus: 'WARNING',
          severity: 'MEDIUM',
          observedValue: dnsTxt,
          expectedCondition: 'Direct HTTPS MTA-STS policy without redirects',
          evidence: {
            dnsTxt,
            policyUrl,
            policyStatusCode: response.statusCode,
            policyFetched: false,
            redirect: response.headers.location ?? null,
          },
          source: 'mta-sts-https',
          observedAt,
          explanation:
            'MTA-STS policy retrieval used an HTTP redirect; redirects make the policy invalid.',
          recommendationCode: 'FIX_MTA_STS_POLICY_HOST',
          errorReason: 'HTTP redirect',
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [],
        };
      }

      if (response.statusCode !== 200) {
        return this.buildPolicyResponseResult(
          txtName,
          dnsTxt,
          policyUrl,
          response.statusCode,
          observedAt,
        );
      }

      const policy = this.parsePolicy(response.body);
      const contentType =
        typeof response.headers['content-type'] === 'string'
          ? response.headers['content-type']
          : null;
      const contentTypeWarning =
        contentType !== null && !/^text\/plain(?:;|$)/i.test(contentType.trim())
          ? 'Policy content type is not text/plain.'
          : null;
      const valid =
        policy.version === 'STSv1' &&
        (policy.mode === 'none' ||
          policy.mode === 'enforce' ||
          policy.mode === 'testing') &&
        (policy.mode === 'none' || policy.mx.length > 0) &&
        policy.mx.every((pattern) => this.isValidMxPattern(pattern)) &&
        policy.maxAge !== null;

      if (!valid) {
        return {
          checkType: this.checkType,
          category: 'DELIVERY',
          logicalStatus: 'FAIL',
          severity: 'MEDIUM',
          observedValue: dnsTxt,
          expectedCondition: 'Valid STSv1 policy with mode, mx, and max_age',
          evidence: {
            dnsTxt,
            policyUrl,
            policy,
            policyFetched: true,
            contentType,
          },
          source: 'mta-sts-https',
          observedAt,
          explanation:
            'MTA-STS policy file was retrieved but is missing required fields (version, mode, mx, max_age).',
          recommendationCode: 'FIX_MTA_STS_POLICY_SYNTAX',
          errorReason: null,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [
            {
              queryName: txtName,
              recordType: 'TXT',
              rcode: 'NOERROR',
              answers: [dnsTxt],
              queriedAt: observedAt,
            },
          ],
        };
      }

      const isDisabled = policy.mode === 'none';
      const isTesting = policy.mode === 'testing';
      const mismatchedMxHosts = mxHosts.filter(
        (host) =>
          policy.mode !== 'none' &&
          !policy.mx.some((pattern) => this.matchesMxPattern(host, pattern)),
      );
      const hasWarning =
        isDisabled ||
        isTesting ||
        contentTypeWarning !== null ||
        mismatchedMxHosts.length > 0;
      const explanation = isDisabled
        ? "Your MTA-STS policy is switched off (mode: none), so it doesn't protect your mail."
        : mismatchedMxHosts.length > 0
          ? 'Your policy lists different mail servers from your real ones.'
          : (contentTypeWarning ??
            `A valid MTA-STS policy file was found (mode: ${policy.mode}).`);
      return {
        checkType: this.checkType,
        category: 'DELIVERY',
        logicalStatus: hasWarning ? 'WARNING' : 'PASS',
        severity: 'LOW',
        observedValue: `${dnsTxt} (mode=${policy.mode})`,
        expectedCondition: 'Valid MTA-STS policy in enforce mode',
        evidence: {
          dnsTxt,
          policyUrl,
          policy,
          policyFetched: true,
          // Scoring reads this flag (not the explanation text) so a recheck
          // rebuilt from stored evidence scores identically.
          mxMismatch: mismatchedMxHosts.length > 0,
        },
        source: 'mta-sts-https',
        observedAt,
        explanation,
        recommendationCode: isTesting ? 'ENFORCE_MTA_STS' : null,
        errorReason: null,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [
          {
            queryName: txtName,
            recordType: 'TXT',
            rcode: 'NOERROR',
            answers: [dnsTxt],
            queriedAt: observedAt,
          },
        ],
      };
    } catch (error) {
      if (this.isPotentialPolicyHostResolutionError(error)) {
        const host = new URL(policyUrl).hostname;
        const resolution = await this.confirmPolicyHostResolution(host);
        if (resolution.status === 'NO_ADDRESS') {
          return this.buildMissingPolicyHostResult(
            txtName,
            dnsTxt,
            policyUrl,
            observedAt,
          );
        }
        return this.buildPolicyRetrievalErrorResult(
          resolution.reason ? new Error(resolution.reason) : error,
          txtName,
          dnsTxt,
          policyUrl,
          observedAt,
        );
      }

      return this.buildPolicyRetrievalErrorResult(
        error,
        txtName,
        dnsTxt,
        policyUrl,
        observedAt,
      );
    }
  }

  private isPotentialPolicyHostResolutionError(error: unknown): boolean {
    const reason = error instanceof Error ? error.message : '';
    return (
      isDnsNotFoundError(error) ||
      /\b(ENOTFOUND|ENODATA|NXDOMAIN)\b/i.test(reason) ||
      /did not resolve to any public IP address/i.test(reason)
    );
  }

  private async confirmPolicyHostResolution(
    hostname: string,
  ): Promise<{ status: 'NO_ADDRESS' | 'ERROR'; reason?: string }> {
    const systemResults = await Promise.allSettled([
      this.dnsResolver.resolveA(hostname),
      this.dnsResolver.resolveAaaa(hostname),
    ]);

    if (
      systemResults.some(
        (result) => result.status === 'fulfilled' && result.value.length > 0,
      )
    ) {
      return {
        status: 'ERROR',
        reason: 'Policy host resolved in system DNS, but retrieval failed',
      };
    }

    const systemConfirmsNoAddress = systemResults.every((result) => {
      if (result.status === 'fulfilled') return true;
      return this.isSystemDnsNotFoundError(result.reason);
    });
    if (!systemConfirmsNoAddress) {
      return {
        status: 'ERROR',
        reason: 'System DNS returned a transient policy-host resolution error',
      };
    }

    try {
      const configuredUrl =
        this.configService
          ?.get<string>('DNS_DOH_FALLBACK_URL', DEFAULT_DOH_FALLBACK_URL)
          ?.trim() ?? DEFAULT_DOH_FALLBACK_URL;
      if (!configuredUrl.startsWith('https://')) {
        throw new Error('Configured DNS DoH fallback URL must use HTTPS');
      }

      const results = await Promise.allSettled(
        (
          [
            { type: 'A', recordType: 1 },
            { type: 'AAAA', recordType: 28 },
          ] as const
        ).map(async ({ type, recordType }) => {
          const separator = configuredUrl.includes('?') ? '&' : '?';
          const url = `${configuredUrl}${separator}name=${encodeURIComponent(hostname)}&type=${type}`;
          const response = await this.httpClient.get(url, {
            allowHttp: false,
            maxRedirects: 0,
            timeoutMs: 5_000,
            maxResponseBytes: 65_536,
            headers: {
              Accept: 'application/dns-json',
              'User-Agent': 'EmailHealthSecurityPlatform/1.0',
            },
          });
          if (response.statusCode !== 200) {
            throw new Error(
              `DoH resolver returned HTTP ${response.statusCode}`,
            );
          }

          const parsed = JSON.parse(response.body) as DohAddressResponse;
          if (parsed.Status !== 0 && parsed.Status !== 3) {
            throw new Error(
              `DoH resolver returned DNS status ${String(parsed.Status)}`,
            );
          }

          const hasAddress = (parsed.Answer ?? []).some(
            (answer) =>
              answer.type === recordType &&
              typeof answer.data === 'string' &&
              isIP(answer.data) === (recordType === 1 ? 4 : 6),
          );
          return { hasAddress };
        }),
      );

      if (
        results.some(
          (result) => result.status === 'fulfilled' && result.value.hasAddress,
        )
      ) {
        return {
          status: 'ERROR',
          reason:
            'DoH found a policy-host address despite the system-DNS error',
        };
      }
      if (results.every((result) => result.status === 'fulfilled')) {
        return { status: 'NO_ADDRESS' };
      }
      const failedResult = results.find(
        (result) => result.status === 'rejected',
      );
      return {
        status: 'ERROR',
        reason:
          failedResult?.status === 'rejected' &&
          failedResult.reason instanceof Error
            ? failedResult.reason.message
            : 'DoH policy-host lookup failed',
      };
    } catch (error) {
      return {
        status: 'ERROR',
        reason: error instanceof Error ? error.message : 'DoH lookup failed',
      };
    }
  }

  private isSystemDnsNotFoundError(error: unknown): boolean {
    if (isDnsNotFoundError(error)) return true;
    const reason = error instanceof Error ? error.message : '';
    return /\b(ENOTFOUND|ENODATA|NXDOMAIN)\b/i.test(reason);
  }

  private buildMissingPolicyHostResult(
    txtName: string,
    dnsTxt: string,
    policyUrl: string,
    observedAt: Date,
  ): CheckerResult {
    const host = new URL(policyUrl).hostname;
    return {
      checkType: this.checkType,
      category: 'DELIVERY',
      logicalStatus: 'FAIL',
      severity: 'MEDIUM',
      observedValue: dnsTxt,
      expectedCondition: 'Reachable HTTPS MTA-STS policy file',
      evidence: {
        dnsTxt,
        policyUrl,
        policyFetched: false,
        policyHostHasAddress: false,
      },
      source: 'mta-sts-https',
      observedAt,
      explanation: `MTA-STS is announced in DNS, but we couldn't reach the policy file (${host} has no address). Senders ignore a policy they can't fetch, so it isn't protecting your mail.`,
      recommendationCode: 'FIX_MTA_STS_POLICY_HOST',
      errorReason: 'Policy host has no A or AAAA address in system DNS or DoH',
      checkerVersion: DOMAIN_CHECKER_VERSION,
      dnsRecords: [
        {
          queryName: txtName,
          recordType: 'TXT',
          rcode: 'NOERROR',
          answers: [dnsTxt],
          queriedAt: observedAt,
        },
      ],
    };
  }

  private buildPolicyRetrievalErrorResult(
    error: unknown,
    txtName: string,
    dnsTxt: string,
    policyUrl: string,
    observedAt: Date,
  ): CheckerResult {
    const reason =
      error instanceof Error ? error.message : 'Policy retrieval failed';
    return {
      checkType: this.checkType,
      category: 'DELIVERY',
      logicalStatus: 'ERROR',
      severity: 'LOW',
      observedValue: dnsTxt,
      expectedCondition: 'Reachable HTTPS MTA-STS policy file',
      evidence: { dnsTxt, policyUrl, policyFetched: false, error: reason },
      source: 'mta-sts-https',
      observedAt,
      explanation: `MTA-STS DNS record exists, but we couldn't check the policy file due to a transient or network error: ${reason}`,
      recommendationCode: null,
      errorReason: reason,
      checkerVersion: DOMAIN_CHECKER_VERSION,
      dnsRecords: [
        {
          queryName: txtName,
          recordType: 'TXT',
          rcode: 'NOERROR',
          answers: [dnsTxt],
          queriedAt: observedAt,
        },
      ],
    };
  }

  private isValidMxPattern(pattern: string): boolean {
    return /^(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(pattern);
  }

  private matchesMxPattern(host: string, pattern: string): boolean {
    const normalizedHost = host.toLowerCase().replace(/\.$/, '');
    const normalizedPattern = pattern.toLowerCase().replace(/\.$/, '');
    if (normalizedPattern.startsWith('*.')) {
      const suffix = normalizedPattern.slice(2);
      if (!normalizedHost.endsWith(`.${suffix}`)) return false;
      const prefix = normalizedHost.slice(
        0,
        normalizedHost.length - suffix.length - 1,
      );
      return prefix.length > 0 && !prefix.includes('.');
    }
    return normalizedHost === normalizedPattern;
  }

  private parsePolicy(body: string): {
    version: string | null;
    mode: string | null;
    mx: string[];
    maxAge: number | null;
  } {
    const policy: {
      version: string | null;
      mode: string | null;
      mx: string[];
      maxAge: number | null;
    } = {
      version: null,
      mode: null,
      mx: [],
      maxAge: null,
    };

    for (const rawLine of body.split(/\r?\n/)) {
      const parsedLine = this.parsePolicyLine(rawLine);
      if (parsedLine) {
        this.applyPolicyField(policy, parsedLine.key, parsedLine.val);
      }
    }

    return policy;
  }

  private parsePolicyLine(
    rawLine: string,
  ): { key: string; val: string } | null {
    const line = rawLine.trim();
    const idx = line.indexOf(':');
    if (idx <= 0) return null;
    return {
      key: line.slice(0, idx).trim().toLowerCase(),
      val: line.slice(idx + 1).trim(),
    };
  }

  private applyPolicyField(
    policy: {
      version: string | null;
      mode: string | null;
      mx: string[];
      maxAge: number | null;
    },
    key: string,
    val: string,
  ): void {
    switch (key) {
      case 'version':
        policy.version = val;
        break;
      case 'mode':
        policy.mode = val.toLowerCase();
        break;
      case 'mx':
        policy.mx.push(val);
        break;
      case 'max_age': {
        const parsed = Number(val);
        if (Number.isInteger(parsed) && parsed >= 0) {
          policy.maxAge = parsed;
        }
        break;
      }
      default:
        break;
    }
  }
}
