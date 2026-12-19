import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DNS_RESOLVER,
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { RedisService } from '../../../infrastructure/redis/redis.service';
import { DOMAIN_CHECKER_VERSION } from '../infrastructure/checkers/checker.constants';
import { DomainChecker, SCANNER_CHECKERS } from '../domain/checker.interface';
import {
  CheckerContext,
  CheckerResult,
  INFORMATIONAL_CHECK_TYPES,
  NormalizedScoreReport,
} from '../domain/scanner.types';
import {
  DomainBasicsSummary,
  SCANNER_REPOSITORY,
  ScannerRepositoryPort,
} from '../domain/scanner-repository.port';
import { FindingGeneratorService } from './finding-generator.service';
import { ScoringService } from './scoring.service';

/**
 * Upper bound for ONE checker. The whole-job timeout (120s) does not cancel
 * anything, so a single slow external call (crt.sh, RDAP, MX STARTTLS) would
 * otherwise stall the whole scan. Overridable with SCANNER_CHECKER_TIMEOUT_MS.
 * The abandoned checker keeps running in the background until its own network
 * timeouts fire; its late result is discarded.
 */
export const DEFAULT_CHECKER_TIMEOUT_MS = 30_000;

export interface RunScanCommand {
  scanId: string;
  domain: string;
  domainId: string | null;
  expectedStartedAt: Date;
}

export interface RunScanOutcome {
  committed: boolean;
  scores: NormalizedScoreReport;
  checksCount: number;
  findingsCount: number;
}

@Injectable()
export class ScanOrchestratorService {
  private readonly logger = new Logger(ScanOrchestratorService.name);

  constructor(
    @Inject(SCANNER_CHECKERS)
    private readonly checkers: DomainChecker[],
    private readonly scoringService: ScoringService,
    private readonly findingGenerator: FindingGeneratorService,
    @Inject(SCANNER_REPOSITORY)
    private readonly scannerRepository: ScannerRepositoryPort,
    private readonly configService: ConfigService,
    @Optional()
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver?: DnsResolver,
    @Optional()
    private readonly redisService?: RedisService,
  ) {}

  async runScan(command: RunScanCommand): Promise<RunScanOutcome> {
    const rulesVersion = this.configService.get<string>(
      'SCANNER_RULES_VERSION',
      'v1.1.0',
    );
    const concurrency = this.configService.get<number>(
      'SCANNER_CONCURRENCY',
      4,
    );

    const configuredTimeout = Number(
      this.configService.get<number>(
        'SCANNER_CHECKER_TIMEOUT_MS',
        DEFAULT_CHECKER_TIMEOUT_MS,
      ),
    );
    const checkerTimeoutMs =
      Number.isFinite(configuredTimeout) && configuredTimeout > 0
        ? configuredTimeout
        : DEFAULT_CHECKER_TIMEOUT_MS;

    const context: CheckerContext = {
      scanId: command.scanId,
      domain: command.domain,
      rulesVersion,
    };

    const isNonexistent = await this.isDomainNxdomain(command.domain);
    const [rawResults, domainBasics] = isNonexistent
      ? [this.buildNxdomainResults(command.domain), undefined]
      : await Promise.all([
          this.executeWithConcurrency(
            this.checkers,
            concurrency,
            async (checker) => {
              const res = await this.runCheckerSafely(
                checker,
                context,
                checkerTimeoutMs,
              );
              await this.redisService?.recordScanCheckCompleted(
                command.scanId,
                checker.checkType,
              );
              return res;
            },
          ),
          this.collectDomainBasics(command.domain),
        ]);
    const results = isNonexistent
      ? rawResults
      : this.applyIntentionalNoEmailDomainRules(rawResults);

    const findings = isNonexistent
      ? []
      : this.findingGenerator.generate(results);
    const scores = this.scoringService.calculate(results, rulesVersion);
    const detectedProviders = isNonexistent
      ? {}
      : this.extractDetectedProviders(results);

    const committed = await this.scannerRepository.persistScanExecution({
      scanId: command.scanId,
      domainId: command.domainId,
      expectedStartedAt: command.expectedStartedAt,
      checks: results,
      findings,
      scores,
      detectedProviders,
      ...(domainBasics ? { domainBasics } : {}),
    });

    if (!committed) {
      this.logger.warn(
        `Scan persistence fenced out (stale worker lease) scanId=${command.scanId}`,
      );
    }

    return {
      committed,
      scores,
      checksCount: results.length,
      findingsCount: findings.length,
    };
  }

  private applyIntentionalNoEmailDomainRules(
    results: CheckerResult[],
  ): CheckerResult[] {
    const mx = results.find((r) => r.checkType === 'MX');
    const spf = results.find((r) => r.checkType === 'SPF');
    const dmarc = results.find((r) => r.checkType === 'DMARC');

    const isNullMx = mx?.evidence?.nullMx === true;
    const isStrictSpf =
      spf?.logicalStatus === 'PASS' &&
      (spf?.evidence?.allQualifier === '-' ||
        spf?.evidence?.allQualifier === '-all');
    const isRejectDmarc =
      dmarc?.logicalStatus === 'PASS' && dmarc?.evidence?.policy === 'reject';

    if (!isNullMx || !isStrictSpf || !isRejectDmarc) {
      return results;
    }

    return results.map((result) => {
      if (result.checkType === 'MX' && result.logicalStatus === 'WARNING') {
        return {
          ...result,
          logicalStatus: 'PASS',
          severity: 'LOW',
          recommendationCode: null,
          explanation:
            'Null MX (.) with SPF -all and DMARC p=reject confirms this domain is intentionally configured not to send or receive email.',
          evidence: {
            ...result.evidence,
            intentionalNoEmailDomain: true,
          },
        };
      }

      if (result.checkType === 'DKIM' && result.logicalStatus === 'WARNING') {
        const foundSelectors = Array.isArray(result.evidence?.foundSelectors)
          ? (result.evidence.foundSelectors as Array<{ validKey?: boolean }>)
          : [];
        const hasEmptyKey =
          foundSelectors.length > 0 &&
          foundSelectors.every((s) => s.validKey === false);

        const noSelectorsPublished = foundSelectors.length === 0;

        if (hasEmptyKey || noSelectorsPublished) {
          return {
            ...result,
            logicalStatus: 'PASS',
            severity: 'LOW',
            recommendationCode: null,
            explanation:
              hasEmptyKey
                ? 'Empty DKIM key (p=) is valid for an intentional no-email domain (Null MX + SPF -all + DMARC p=reject).'
                : 'No DKIM key is needed: this domain is intentionally configured not to send email (Null MX + SPF -all + DMARC p=reject), so there is nothing to sign.',
            evidence: {
              ...result.evidence,
              intentionalNoEmailDomain: true,
            },
          };
        }
      }

      return result;
    });
  }

  private async isDomainNxdomain(domain: string): Promise<boolean> {
    if (!this.dnsResolver) {
      return false;
    }

    try {
      await this.dnsResolver.resolveNs(domain);
      return false;
    } catch (error) {
      if (!(error instanceof DnsLookupError) || error.code !== 'NXDOMAIN') {
        return false;
      }
    }

    try {
      await this.dnsResolver.resolveA(domain);
      return false;
    } catch (error) {
      return error instanceof DnsLookupError && error.code === 'NXDOMAIN';
    }
  }

  private buildNxdomainResults(domain: string): CheckerResult[] {
    const observedAt = new Date();
    return this.checkers.map((checker) => ({
      checkType: checker.checkType,
      category:
        checker.checkType === 'MX' ||
        checker.checkType === 'BLOCKLISTS' ||
        checker.checkType === 'MTA_STS' ||
        checker.checkType === 'TLS_RPT'
          ? 'DELIVERY'
          : 'SECURITY',
      logicalStatus: 'NOT_ASSESSED',
      severity: 'LOW',
      observedValue: null,
      expectedCondition: 'Domain exists in public DNS',
      evidence: { domain, nxdomain: true },
      source: 'dns-nxdomain',
      observedAt,
      explanation: "This domain doesn't exist",
      recommendationCode: null,
      errorReason: "This domain doesn't exist",
      checkerVersion: DOMAIN_CHECKER_VERSION,
      dnsRecords: [],
    }));
  }

  private async runCheckerSafely(
    checker: DomainChecker,
    context: CheckerContext,
    timeoutMs: number = DEFAULT_CHECKER_TIMEOUT_MS,
  ): Promise<CheckerResult> {
    let timer: NodeJS.Timeout | undefined;
    try {
      const execution = checker.execute(context);
      // If the timeout wins, the late outcome (including a late rejection) must
      // not surface as an unhandled rejection.
      execution.catch(() => undefined);
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `${checker.checkType} check timed out after ${Math.round(timeoutMs / 1000)}s`,
              ),
            ),
          timeoutMs,
        );
      });
      return await Promise.race([execution, timeout]);
    } catch (error) {
      const reason =
        error instanceof Error ? error.message : 'Unexpected checker error';
      this.logger.warn(
        `Checker ${checker.checkType} failed for domain=${context.domain}: ${reason}`,
      );
      if (INFORMATIONAL_CHECK_TYPES.has(checker.checkType)) {
        // Informational checks must never turn a scan PARTIAL or FAILED: degrade to INFO.
        return {
          checkType: checker.checkType,
          category: 'DELIVERY',
          logicalStatus: 'INFO',
          severity: 'LOW',
          observedValue: null,
          expectedCondition: 'Informational check',
          evidence: {
            informational: true,
            readiness: 'not_assessed',
            subChecks: [],
            limitations: ['This informational check could not be completed.'],
          },
          source: 'scanner-orchestrator',
          observedAt: new Date(),
          explanation: `${checker.checkType} could not be assessed this time. This is informational and does not affect your score.`,
          recommendationCode: null,
          errorReason: null,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [],
        };
      }
      return {
        checkType: checker.checkType,
        category:
          checker.checkType === 'MX' ||
          checker.checkType === 'BLOCKLISTS' ||
          checker.checkType === 'MTA_STS' ||
          checker.checkType === 'TLS_RPT'
            ? 'DELIVERY'
            : 'SECURITY',
        logicalStatus: 'ERROR',
        severity: 'LOW',
        observedValue: null,
        expectedCondition:
          'Checker execution completes without technical error',
        evidence: { error: reason },
        source: 'scanner-orchestrator',
        observedAt: new Date(),
        explanation: `${checker.checkType} check could not complete due to a technical error.`,
        recommendationCode: null,
        errorReason: reason,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [],
      };
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  private async executeWithConcurrency<TItem, TResult>(
    items: TItem[],
    concurrency: number,
    workerFn: (item: TItem) => Promise<TResult>,
  ): Promise<TResult[]> {
    const results: TResult[] = new Array<TResult>(items.length);
    let nextIndex = 0;

    const runNext = async (): Promise<void> => {
      if (nextIndex >= items.length) {
        return;
      }
      const currentIndex = nextIndex;
      nextIndex += 1;
      results[currentIndex] = await workerFn(items[currentIndex]);
      await runNext();
    };

    const runners = Array.from(
      { length: Math.min(concurrency, Math.max(1, items.length)) },
      () => runNext(),
    );

    await Promise.all(runners);
    return results;
  }

  private async safeResolveList(
    fn: ((hostname: string) => Promise<string[]>) | undefined,
    domain: string,
  ): Promise<string[]> {
    if (typeof fn !== 'function') {
      return [];
    }
    try {
      return await fn(domain);
    } catch {
      return [];
    }
  }

  private async collectDomainBasics(
    domain: string,
  ): Promise<DomainBasicsSummary | undefined> {
    if (!this.dnsResolver) {
      return undefined;
    }

    const resolver = this.dnsResolver;
    const [nameservers, ipv4, ipv6] = await Promise.all([
      this.safeResolveList((h) => resolver.resolveNs(h), domain),
      this.safeResolveList((h) => resolver.resolveA(h), domain),
      this.safeResolveList(
        typeof resolver.resolveAaaa === 'function'
          ? (h) => resolver.resolveAaaa(h)
          : undefined,
        domain,
      ),
    ]);

    return { nameservers, ipv4, ipv6 };
  }

  private extractDetectedProviders(
    results: CheckerResult[],
  ): Record<string, string | string[] | boolean | number | null> {
    const providers: Record<
      string,
      string | string[] | boolean | number | null
    > = {};
    for (const r of results) {
      if (
        r.checkType === 'MX' &&
        typeof r.evidence.detectedMailProvider === 'string'
      ) {
        providers.mail = r.evidence.detectedMailProvider;
      }
      if (r.checkType === 'SPF' && Array.isArray(r.evidence.detectedSenders)) {
        providers.spfSenders = r.evidence.detectedSenders.filter(
          (s): s is string => typeof s === 'string',
        );
      }
    }
    return providers;
  }
}
