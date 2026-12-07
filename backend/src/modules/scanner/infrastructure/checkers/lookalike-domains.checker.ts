import { Inject, Injectable, Optional } from '@nestjs/common';
import { registrableDomain } from '../../../../common/domain/registrable-domain';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../../infrastructure/dns/dns-resolver.interface';
import { DomainChecker } from '../../domain/checker.interface';
import {
  RDAP_PROVIDER,
  RdapProvider,
} from '../../domain/rdap-provider.interface';
import { CheckerContext, CheckerResult } from '../../domain/scanner.types';
import {
  DOMAIN_CHECKER_VERSION,
  getDnsErrorMessage,
  isDnsNotFoundError,
} from './checker.constants';

const MAX_LOOKALIKE_CANDIDATES = 24;
const MAX_RDAP_ENRICHMENTS = 6;

type LookalikeClassification = 'ACTIVE_VARIANT' | 'POTENTIAL_IMPERSONATION';

interface ActiveLookalikeSignal {
  candidate: string;
  kind: string;
  classification: LookalikeClassification;
  hasA: boolean;
  hasMx: boolean;
  sharedDnsInfrastructure: boolean;
  sharedHosts: string[];
  registeredAt: string | null;
  registrar: string | null;
  rdapStatus: string | null;
}

interface LookalikeCandidate {
  candidate: string;
  kind: string;
}

type LookalikeCandidatePools = Record<
  | 'TYPO'
  | 'OMISSION'
  | 'SWAP'
  | 'REPEAT'
  | 'HOMOGLYPH'
  | 'HYPHEN'
  | 'TLD_SWAP'
  | 'KEYWORD'
  | 'OTHER',
  LookalikeCandidate[]
>;

@Injectable()
export class LookalikeDomainsChecker implements DomainChecker {
  readonly checkType = 'LOOKALIKE_DOMAINS' as const;

  constructor(
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
    @Optional()
    @Inject(RDAP_PROVIDER)
    private readonly rdapProvider?: RdapProvider,
  ) {}

  async execute(context: CheckerContext): Promise<CheckerResult> {
    const observedAt = new Date();
    const candidates = this.generateBoundedCandidates(context.domain);
    const { hosts: targetInfraHosts, error: infraError } =
      await this.resolveInfraHosts(context.domain);
    const probeResults = await Promise.all(
      candidates.map((item) => this.probeCandidate(item, targetInfraHosts)),
    );
    const activeSignals = await this.enrichWithRdap(
      probeResults
        .map((p) => p.signal)
        .filter((signal): signal is ActiveLookalikeSignal => signal !== null),
    );
    const probeErrors = probeResults
      .map((p) => p.error)
      .filter((err): err is string => err !== null);

    if (
      activeSignals.length === 0 &&
      (probeErrors.length > 0 || infraError !== null)
    ) {
      const reason = probeErrors[0] ?? infraError ?? 'DNS resolver error';
      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: 'ERROR',
        severity: 'LOW',
        observedValue: null,
        expectedCondition:
          'Bounded typo/homoglyph sample checked for active DNS risk signals',
        evidence: { sampledCount: candidates.length, error: reason },
        source: 'bounded-lookalike-dns',
        observedAt,
        explanation:
          'Lookalike domains check failed due to a DNS resolver error or timeout.',
        recommendationCode: null,
        errorReason: reason,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [],
      };
    }

    const activeVariantCount = activeSignals.filter(
      (s) => s.classification === 'ACTIVE_VARIANT',
    ).length;
    const potentialImpersonationCount = activeSignals.filter(
      (s) => s.classification === 'POTENTIAL_IMPERSONATION',
    ).length;

    return {
      checkType: this.checkType,
      category: 'SECURITY',
      logicalStatus: activeSignals.length > 0 ? 'INFO' : 'PASS',
      severity: 'LOW',
      observedValue:
        activeSignals.length > 0
          ? activeSignals.map((s) => s.candidate).join(', ')
          : '0 active signals in bounded sample',
      expectedCondition:
        'Bounded typo/homoglyph sample checked for active DNS risk signals',
      evidence: {
        sampledCount: candidates.length,
        activeSignals,
        activeVariantCount,
        potentialImpersonationCount,
        limitation:
          'Checks a bounded deterministic sample of typo/TLD variants; not an exhaustive domain-registry scan. Active DNS or shared NS/MX infrastructure is supporting observation only; domain ownership and malicious intent are unconfirmed.',
      },
      source: 'bounded-lookalike-dns',
      observedAt,
      explanation:
        activeSignals.length > 0
          ? 'We found similar domains. Check you own them.'
          : `No active DNS records found across ${candidates.length} sampled typo/lookalike variants.`,
      recommendationCode:
        activeSignals.length > 0 ? 'MONITOR_LOOKALIKE_DOMAINS' : null,
      errorReason: null,
      checkerVersion: DOMAIN_CHECKER_VERSION,
      dnsRecords: [],
    };
  }

  private generateBoundedCandidates(domain: string): LookalikeCandidate[] {
    const baseDomain = registrableDomain(domain);
    if (!baseDomain) {
      return [];
    }
    const firstDot = baseDomain.indexOf('.');
    if (firstDot <= 0 || firstDot === baseDomain.length - 1) {
      return [];
    }
    const sld = baseDomain.slice(0, firstDot);
    const tld = baseDomain.slice(firstDot + 1);
    const pools = this.createCandidatePools(sld, tld);
    return this.selectBoundedCandidates(domain, baseDomain, sld, pools);
  }

  private createCandidatePools(
    sld: string,
    tld: string,
  ): LookalikeCandidatePools {
    const pools: LookalikeCandidatePools = {
      TYPO: [],
      OMISSION: [],
      SWAP: [],
      REPEAT: [],
      HOMOGLYPH: [],
      HYPHEN: [],
      TLD_SWAP: [],
      KEYWORD: [],
      OTHER: [],
    };
    if (sld.length >= 3) {
      pools.TYPO.push({ candidate: `${sld}s.${tld}`, kind: 'TYPO' });
      pools.OMISSION.push(
        { candidate: `${sld.slice(0, -1)}.${tld}`, kind: 'TYPO' },
        { candidate: `${sld.slice(1)}.${tld}`, kind: 'TYPO' },
      );
      pools.REPEAT.push({
        candidate: `${sld}${sld.at(-1) ?? ''}.${tld}`,
        kind: 'TYPO',
      });
    }
    if (sld.length >= 2) {
      pools.SWAP.push({
        candidate: `${sld.slice(0, -2)}${sld.at(-1) ?? ''}${sld.at(-2) ?? ''}.${tld}`,
        kind: 'TYPO',
      });
    }
    this.addHomoglyphCandidates(sld, tld, pools);
    this.addHyphenCandidate(sld, tld, pools);
    this.addKeywordCandidates(sld, tld, pools);
    this.addTldSwapCandidates(sld, tld, pools);
    pools.OTHER.push(
      { candidate: `${sld}s.${tld}`, kind: 'OTHER' },
      { candidate: `my${sld}.${tld}`, kind: 'OTHER' },
    );
    return pools;
  }

  private addHomoglyphCandidates(
    sld: string,
    tld: string,
    pools: LookalikeCandidatePools,
  ): void {
    const homoglyphReplacements: Array<[string, string]> = [
      ['o', '0'],
      ['l', '1'],
      ['i', '1'],
      ['e', '3'],
      ['s', '5'],
      ['a', '4'],
    ];
    for (const [from, to] of homoglyphReplacements) {
      if (sld.includes(from)) {
        pools.HOMOGLYPH.push({
          candidate: `${sld.replace(from, to)}.${tld}`,
          kind: 'HOMOGLYPH',
        });
      }
    }
    if (sld.includes('m')) {
      pools.HOMOGLYPH.push({
        candidate: `${sld.replace('m', 'rn')}.${tld}`,
        kind: 'HOMOGLYPH',
      });
    }
  }

  private addHyphenCandidate(
    sld: string,
    tld: string,
    pools: LookalikeCandidatePools,
  ): void {
    if (sld.length >= 3 && !sld.includes('-')) {
      const split = Math.max(1, Math.floor(sld.length / 2));
      pools.HYPHEN.push({
        candidate: `${sld.slice(0, split)}-${sld.slice(split)}.${tld}`,
        kind: 'HYPHEN',
      });
    }
  }

  private addKeywordCandidates(
    sld: string,
    tld: string,
    pools: LookalikeCandidatePools,
  ): void {
    for (const suffix of ['shop', 'store', 'online', 'support', 'verify']) {
      pools.KEYWORD.push({
        candidate: `${sld}-${suffix}.${tld}`,
        kind: 'KEYWORD',
      });
    }
    if (tld !== 'com') {
      pools.KEYWORD.push(
        { candidate: `${sld}-shop.com`, kind: 'KEYWORD' },
        { candidate: `${sld}-online.com`, kind: 'KEYWORD' },
      );
    }
  }

  private addTldSwapCandidates(
    sld: string,
    tld: string,
    pools: LookalikeCandidatePools,
  ): void {
    const tldCandidates =
      tld === 'com'
        ? ['net', 'co', 'org', 'shop', 'online']
        : ['com', 'net', 'org', 'shop', 'online'];
    for (const candidateTld of tldCandidates) {
      pools.TLD_SWAP.push({
        candidate: `${sld}.${candidateTld}`,
        kind: 'TLD_SWAP',
      });
    }
  }

  private selectBoundedCandidates(
    domain: string,
    baseDomain: string,
    sld: string,
    pools: LookalikeCandidatePools,
  ): LookalikeCandidate[] {
    const seen = new Set<string>([
      domain.toLowerCase(),
      baseDomain.toLowerCase(),
    ]);
    const selected: LookalikeCandidate[] = [];
    const methodCounts = new Map<string, number>();
    const methodOrder: Array<keyof LookalikeCandidatePools> = [
      'TYPO',
      'OMISSION',
      'HYPHEN',
      'TLD_SWAP',
      'KEYWORD',
      'HOMOGLYPH',
      'SWAP',
      'REPEAT',
      'OTHER',
    ];
    while (selected.length < MAX_LOOKALIKE_CANDIDATES) {
      let added = false;
      for (const method of methodOrder) {
        if (selected.length >= MAX_LOOKALIKE_CANDIDATES) break;
        if ((methodCounts.get(method) ?? 0) >= 4) continue;
        const item = pools[method].shift();
        if (!item) continue;
        if (
          seen.has(item.candidate.toLowerCase()) ||
          !/^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i.test(
            item.candidate,
          )
        ) {
          continue;
        }
        seen.add(item.candidate.toLowerCase());
        selected.push(item);
        methodCounts.set(method, (methodCounts.get(method) ?? 0) + 1);
        added = true;
      }
      if (!added) break;
    }
    return selected;
  }

  private async resolveInfraHosts(
    domain: string,
  ): Promise<{ hosts: Set<string>; error: string | null }> {
    let error: string | null = null;
    const [nsRecords, mxRecords] = await Promise.all([
      this.dnsResolver.resolveNs(domain).catch((err) => {
        if (!isDnsNotFoundError(err) && !error) {
          error = getDnsErrorMessage(err);
        }
        return [];
      }),
      this.dnsResolver.resolveMx(domain).catch((err) => {
        if (!isDnsNotFoundError(err) && !error) {
          error = getDnsErrorMessage(err);
        }
        return [];
      }),
    ]);

    const hosts = new Set<string>();
    for (const ns of nsRecords) {
      const normalized = ns.trim().toLowerCase().replace(/\.$/, '');
      if (normalized) {
        hosts.add(normalized);
      }
    }
    for (const mx of mxRecords) {
      const normalized = mx.exchange.trim().toLowerCase().replace(/\.$/, '');
      if (normalized) {
        hosts.add(normalized);
      }
    }
    return { hosts, error };
  }

  private async probeCandidate(
    item: {
      candidate: string;
      kind: string;
    },
    targetInfraHosts: Set<string>,
  ): Promise<{ signal: ActiveLookalikeSignal | null; error: string | null }> {
    let transientError: string | null = null;
    const [aRecords, mxRecords, nsRecords] = await Promise.all([
      this.dnsResolver.resolveA(item.candidate).catch((err) => {
        if (!isDnsNotFoundError(err) && !transientError) {
          transientError = getDnsErrorMessage(err);
        }
        return [];
      }),
      this.dnsResolver.resolveMx(item.candidate).catch((err) => {
        if (!isDnsNotFoundError(err) && !transientError) {
          transientError = getDnsErrorMessage(err);
        }
        return [];
      }),
      this.dnsResolver.resolveNs(item.candidate).catch((err) => {
        if (!isDnsNotFoundError(err) && !transientError) {
          transientError = getDnsErrorMessage(err);
        }
        return [];
      }),
    ]);
    const hasA = aRecords.length > 0;
    const hasMx = mxRecords.length > 0;

    if (!hasA && !hasMx) {
      return { signal: null, error: transientError };
    }

    const candidateHosts = [
      ...nsRecords.map((ns) => ns.trim().toLowerCase().replace(/\.$/, '')),
      ...mxRecords.map((mx) =>
        mx.exchange.trim().toLowerCase().replace(/\.$/, ''),
      ),
    ].filter((host) => host.length > 0);

    const sharedHosts = Array.from(
      new Set(candidateHosts.filter((host) => targetInfraHosts.has(host))),
    );
    const sharedDnsInfrastructure = sharedHosts.length > 0;
    const classification: LookalikeClassification =
      item.kind === 'TLD_SWAP' || sharedDnsInfrastructure
        ? 'ACTIVE_VARIANT'
        : 'POTENTIAL_IMPERSONATION';

    return {
      signal: {
        candidate: item.candidate,
        kind: item.kind,
        classification,
        hasA,
        hasMx,
        sharedDnsInfrastructure,
        sharedHosts,
        registeredAt: null,
        registrar: null,
        rdapStatus: null,
      },
      error: null,
    };
  }

  private async enrichWithRdap(
    signals: ActiveLookalikeSignal[],
  ): Promise<ActiveLookalikeSignal[]> {
    if (!this.rdapProvider || signals.length === 0) {
      return signals;
    }

    const toEnrich = signals.slice(0, MAX_RDAP_ENRICHMENTS);
    const enriched = await Promise.all(
      toEnrich.map(async (sig) => {
        try {
          const rdap = await this.rdapProvider!.lookupDomain(sig.candidate);
          return {
            ...sig,
            registeredAt: rdap.registeredAt ?? null,
            registrar: rdap.registrar ?? null,
            rdapStatus: rdap.status,
          };
        } catch {
          return sig;
        }
      }),
    );

    return [...enriched, ...signals.slice(MAX_RDAP_ENRICHMENTS)];
  }
}
