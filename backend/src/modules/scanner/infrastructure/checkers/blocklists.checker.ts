import { Inject, Injectable } from '@nestjs/common';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../../infrastructure/dns/dns-resolver.interface';
import {
  BLOCKLIST_PROVIDER,
  BlocklistProvider,
} from '../../domain/blocklist-provider.interface';
import { DomainChecker } from '../../domain/checker.interface';
import { CheckerContext, CheckerResult } from '../../domain/scanner.types';
import {
  DOMAIN_CHECKER_VERSION,
  getDnsErrorMessage,
  isDnsNotFoundError,
} from './checker.constants';

type BlocklistTargetSource = 'MX' | 'SPF';

const MAX_MX_EXCHANGES = 3;
const MAX_BLOCKLIST_TARGETS = 8;
const PROVIDER_BATCH_SIZE = 3;

function isValidIpv4(ip: string): boolean {
  const parts = ip.split('.');
  if (parts.length !== 4) return false;
  return parts.every((part) => {
    if (!/^\d{1,3}$/.test(part)) return false;
    const num = Number(part);
    return num >= 0 && num <= 255;
  });
}

function extractDirectSpfIpv4s(txtRecords: string[][]): string[] {
  const spfRecords = txtRecords
    .map((parts) => parts.join('').trim())
    .filter((record) => /^v=spf1(?:\s|$)/i.test(record));
  if (spfRecords.length === 0) return [];

  const ips: string[] = [];
  const tokens = spfRecords[0].split(/\s+/).slice(1);
  for (const token of tokens) {
    const match = /^\+?ip4:(.+)$/i.exec(token);
    if (!match) continue;
    const raw = match[1].trim();
    let candidate = raw;
    if (raw.includes('/')) {
      if (!raw.endsWith('/32')) continue;
      candidate = raw.slice(0, -3);
    }
    if (isValidIpv4(candidate)) {
      ips.push(candidate);
    }
  }
  return ips;
}

function extractDirectSpfIp6s(txtRecords: string[][]): string[] {
  const spfRecords = txtRecords
    .map((parts) => parts.join('').trim())
    .filter((record) => /^v=spf1(?:\s|$)/i.test(record));
  if (spfRecords.length === 0) return [];

  const ips: string[] = [];
  const tokens = spfRecords[0].split(/\s+/).slice(1);
  for (const token of tokens) {
    const match = /^\+?ip6:(.+)$/i.exec(token);
    if (!match) continue;
    const raw = match[1].trim();
    let candidate = raw;
    if (raw.includes('/')) {
      if (!raw.endsWith('/128')) continue;
      candidate = raw.slice(0, -4);
    }
    if (candidate.includes(':')) {
      ips.push(candidate);
    }
  }
  return ips;
}

@Injectable()
export class BlocklistsChecker implements DomainChecker {
  readonly checkType = 'BLOCKLISTS' as const;

  constructor(
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
    @Inject(BLOCKLIST_PROVIDER)
    private readonly blocklistProvider: BlocklistProvider,
  ) {}

  async execute(context: CheckerContext): Promise<CheckerResult> {
    const targetSources = new Map<string, BlocklistTargetSource>();
    let hasMxRecords = false;
    try {
      const mx = await this.dnsResolver.resolveMx(context.domain);
      const exchanges = mx
        .slice(0, MAX_MX_EXCHANGES)
        .map((r) => r.exchange)
        .filter((ex) => Boolean(ex) && ex !== '.');
      hasMxRecords = exchanges.length > 0;
      const [v4Lists, v6Lists] = await Promise.all([
        Promise.all(
          exchanges.map((ex) =>
            this.dnsResolver.resolveA(ex).catch(() => [] as string[]),
          ),
        ),
        Promise.all(
          exchanges.map((ex) =>
            (
              this.dnsResolver.resolveAaaa?.(ex) ??
              Promise.resolve([] as string[])
            ).catch(() => [] as string[]),
          ),
        ),
      ]);
      for (const v4 of v4Lists) {
        for (const ip of v4) {
          if (isValidIpv4(ip) && !targetSources.has(ip)) {
            targetSources.set(ip, 'MX');
          }
        }
      }
      for (const v6 of v6Lists) {
        for (const ip of v6) {
          if (ip.includes(':') && !targetSources.has(ip)) {
            targetSources.set(ip, 'MX');
          }
        }
      }
    } catch (error) {
      if (!isDnsNotFoundError(error)) {
        const reason = getDnsErrorMessage(error);
        return {
          checkType: this.checkType,
          category: 'DELIVERY',
          logicalStatus: 'ERROR',
          severity: 'LOW',
          observedValue: null,
          expectedCondition:
            'Mail-host IPs not listed on configured blocklists',
          evidence: { error: reason },
          source: 'blocklist-provider',
          observedAt: new Date(),
          explanation:
            'Blocklists check failed because MX DNS lookup failed due to a resolver error or timeout.',
          recommendationCode: null,
          errorReason: reason,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [],
        };
      }
      // No MX records resolved
    }

    const txtRecords = await (
      this.dnsResolver.resolveTxt?.(context.domain) ??
      Promise.resolve([] as string[][])
    ).catch(() => [] as string[][]);
    for (const spfIp of extractDirectSpfIpv4s(txtRecords)) {
      if (!targetSources.has(spfIp)) {
        targetSources.set(spfIp, 'SPF');
      }
    }
    for (const spfIp6 of extractDirectSpfIp6s(txtRecords)) {
      if (!targetSources.has(spfIp6)) {
        targetSources.set(spfIp6, 'SPF');
      }
    }

    if (!hasMxRecords && targetSources.size === 0) {
      return {
        checkType: this.checkType,
        category: 'DELIVERY',
        logicalStatus: 'NOT_ASSESSED',
        severity: 'LOW',
        observedValue: null,
        expectedCondition: 'Mail-host IPs not listed on configured blocklists',
        evidence: {
          checkedIps: [],
          limitation:
            'No MX records exist for this domain; mail-host blocklist check not applicable.',
        },
        source: 'blocklist-provider',
        observedAt: new Date(),
        explanation:
          'No MX records exist for this domain; mail-host blocklist check skipped.',
        recommendationCode: null,
        errorReason: 'No MX records exist for this domain',
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [],
      };
    }

    const uniqueIps = [...targetSources.keys()].slice(0, MAX_BLOCKLIST_TARGETS);
    const chunks: string[][] = [];
    if (uniqueIps.length <= PROVIDER_BATCH_SIZE) {
      chunks.push(uniqueIps);
    } else {
      for (let i = 0; i < uniqueIps.length; i += PROVIDER_BATCH_SIZE) {
        chunks.push(uniqueIps.slice(i, i + PROVIDER_BATCH_SIZE));
      }
    }

    const lookups = await Promise.all(
      chunks.map((chunk) =>
        this.blocklistProvider.checkDomain(context.domain, chunk),
      ),
    );
    const primaryLookup = lookups[0];
    const lookup = {
      configuredProviders: [
        ...new Set(lookups.flatMap((l) => l.configuredProviders)),
      ],
      results: lookups.flatMap((l) =>
        l.results.map((r) => {
          const source = targetSources.get(r.target);
          return source ? { ...r, source } : r;
        }),
      ),
      observedAt: primaryLookup.observedAt,
      limitationNote: primaryLookup.limitationNote,
    };

    if (
      lookup.configuredProviders.length === 0 ||
      lookup.results.length === 0
    ) {
      return {
        checkType: this.checkType,
        category: 'DELIVERY',
        logicalStatus: 'NOT_ASSESSED',
        severity: 'LOW',
        observedValue: null,
        expectedCondition: 'Mail-host IPs not listed on configured blocklists',
        evidence: {
          configuredProviders: lookup.configuredProviders,
          checkedIps: uniqueIps,
          limitation: lookup.limitationNote,
        },
        source: 'blocklist-provider',
        observedAt: lookup.observedAt,
        explanation: lookup.limitationNote,
        recommendationCode: null,
        errorReason: lookup.limitationNote,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [],
      };
    }

    const abuseListed = lookup.results.filter(
      (r) => r.status === 'ABUSE_LISTED' || r.status === 'LISTED',
    );
    const policyListed = lookup.results.filter(
      (r) => r.status === 'POLICY_LISTED',
    );
    const unavailable = lookup.results.filter(
      (r) => r.status === 'UNAVAILABLE',
    );
    const notListed = lookup.results.filter((r) => r.status === 'NOT_LISTED');

    const scopeLimitation = `Checks up to ${MAX_MX_EXCHANGES} MX server IPs (IPv4/IPv6), direct SPF IPs, and domain-based blocklists; unavailable or refused queries are reported as Unknown, never Clean.`;

    if (abuseListed.length > 0) {
      const limitationWithScope = `${lookup.limitationNote} ${scopeLimitation}`;

      return {
        checkType: this.checkType,
        category: 'DELIVERY',
        logicalStatus: 'FAIL',
        severity: 'CRITICAL',
        observedValue: `Listed on ${abuseListed.length} of ${lookup.results.length} checks`,
        expectedCondition: 'Not listed on configured DNSBLs',
        evidence: {
          configuredProviders: lookup.configuredProviders,
          results: lookup.results,
          limitation: limitationWithScope,
        },
        source: lookup.configuredProviders.join(','),
        observedAt: lookup.observedAt,
        explanation: `Mail-host IP(s) listed on ${abuseListed.length} configured blocklist check(s).`,
        recommendationCode: 'INVESTIGATE_BLOCKLIST_LISTING',
        errorReason: null,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [],
      };
    }

    if (
      notListed.length === 0 &&
      policyListed.length === 0 &&
      unavailable.length > 0
    ) {
      return {
        checkType: this.checkType,
        category: 'DELIVERY',
        logicalStatus: 'ERROR',
        severity: 'LOW',
        observedValue: null,
        expectedCondition: 'Configured blocklist providers reachable',
        evidence: {
          configuredProviders: lookup.configuredProviders,
          results: lookup.results,
        },
        source: lookup.configuredProviders.join(','),
        observedAt: lookup.observedAt,
        explanation:
          'All configured blocklist providers were unavailable at check time.',
        recommendationCode: null,
        errorReason: 'Blocklist providers unavailable',
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [],
      };
    }

    return {
      checkType: this.checkType,
      category: 'DELIVERY',
      logicalStatus: unavailable.length > 0 ? 'WARNING' : 'PASS',
      severity: 'LOW',
      observedValue:
        unavailable.length > 0
          ? `Not listed on ${notListed.length} of ${lookup.results.length} checks; ${unavailable.length} could not be checked (incomplete coverage)`
          : policyListed.length > 0
            ? `No abuse listing; ${policyListed.length} policy-list result(s)`
            : `Not listed on any of the ${notListed.length} checks`,
      expectedCondition: 'Not listed on configured blocklists',
      evidence: {
        configuredProviders: lookup.configuredProviders,
        results: lookup.results,
        unavailableCount: unavailable.length,
        coverage: unavailable.length > 0 ? 'PARTIAL' : 'COMPLETE',
        policyListedCount: policyListed.length,
        policyNote:
          policyListed.length > 0
            ? 'This address is in a range that is not supposed to send mail directly. That is normal if you send through a mail provider.'
            : null,
        limitation: `${lookup.limitationNote} ${scopeLimitation}`,
      },
      source: lookup.configuredProviders.join(','),
      observedAt: lookup.observedAt,
      explanation:
        policyListed.length > 0
          ? 'This address is in a range that is not supposed to send mail directly. That is normal if you send through a mail provider.'
          : unavailable.length > 0
            ? `Not listed on ${notListed.length} check(s). Note: ${unavailable.length} provider check(s) were unavailable, so coverage is incomplete and this is not reported as a clean pass. Re-run later to confirm.`
            : `Not listed on ${notListed.length} configured blocklist check(s). ${lookup.limitationNote}`,
      recommendationCode: null,
      errorReason: null,
      checkerVersion: DOMAIN_CHECKER_VERSION,
      dnsRecords: [],
    };
  }
}
