import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  DNS_RESOLVER,
  DnsLookupError,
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

const MAX_CT_SUBDOMAINS = 25;
const MAX_PROBED_SUBDOMAINS = 30;
const CT_TIMEOUT_MS = 4000;
const CT_MAX_RESPONSE_BYTES = 512 * 1024;

const SUBDOMAINS_TO_CHECK = [
  'www',
  'mail',
  'autodiscover',
  'autoconfig',
  'email',
  'newsletter',
  'shop',
  'store',
  'blog',
  'support',
  'help',
  'portal',
  'app',
  'cdn',
  'status',
];

const THIRD_PARTY_SERVICE_PATTERNS: Array<{
  suffix: string;
  service: string;
}> = [
  { suffix: '.github.io', service: 'GitHub Pages' },
  { suffix: '.herokuapp.com', service: 'Heroku' },
  { suffix: '.azurewebsites.net', service: 'Azure App Service' },
  { suffix: '.cloudapp.net', service: 'Azure CloudApp' },
  { suffix: '.s3.amazonaws.com', service: 'AWS S3' },
  { suffix: '.pantheonsite.io', service: 'Pantheon' },
  { suffix: '.myshopify.com', service: 'Shopify' },
  { suffix: '.fastly.net', service: 'Fastly' },
  { suffix: '.zendesk.com', service: 'Zendesk' },
];

function matchThirdPartyService(target: string): string | null {
  const lower = target.toLowerCase().replace(/\.$/, '');
  const hit = THIRD_PARTY_SERVICE_PATTERNS.find((p) =>
    lower.endsWith(p.suffix),
  );
  return hit ? hit.service : null;
}

function isSameDomainTarget(target: string, rootDomain: string): boolean {
  const normalizedTarget = target.trim().toLowerCase().replace(/\.$/, '');
  const normalizedRoot = rootDomain.trim().toLowerCase().replace(/\.$/, '');
  return (
    normalizedTarget === normalizedRoot ||
    normalizedTarget.endsWith(`.${normalizedRoot}`)
  );
}

function extractCandidateNames(entry: unknown): string[] {
  if (!entry || typeof entry !== 'object') {
    return [];
  }
  const record = entry as { name_value?: unknown; common_name?: unknown };
  const rawNames: string[] = [];
  if (typeof record.name_value === 'string') {
    rawNames.push(...record.name_value.split(/\r?\n/));
  }
  if (typeof record.common_name === 'string') {
    rawNames.push(record.common_name);
  }
  return rawNames;
}

function normalizeCtSubdomain(
  raw: string,
  normalizedRoot: string,
): string | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^\*\./, '')
    .replace(/\.$/, '');
  const isStrictSubdomain =
    cleaned !== normalizedRoot &&
    cleaned.endsWith(`.${normalizedRoot}`) &&
    /^[a-z0-9.-]+$/.test(cleaned) &&
    !cleaned.includes('..');
  return isStrictSubdomain ? cleaned : null;
}

function parseCtSubdomains(body: string, normalizedRoot: string): string[] {
  const parsed: unknown = JSON.parse(body);
  if (!Array.isArray(parsed)) {
    return [];
  }

  const found = new Set<string>();
  for (const entry of parsed) {
    for (const raw of extractCandidateNames(entry)) {
      const subdomain = normalizeCtSubdomain(raw, normalizedRoot);
      if (subdomain) {
        found.add(subdomain);
        if (found.size >= MAX_CT_SUBDOMAINS) {
          return Array.from(found);
        }
      }
    }
  }
  return Array.from(found);
}

@Injectable()
export class DanglingDnsChecker implements DomainChecker {
  readonly checkType = 'FORGOTTEN_SERVICES' as const;

  constructor(
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
    @Optional()
    private readonly httpClient?: SafeHttpClientService,
  ) {}

  private async discoverSubdomainsFromCt(rootDomain: string): Promise<{
    names: string[];
    fallbackUsed: boolean;
    /** true when crt.sh was unreachable, timed out, errored or unparseable. */
    discoveryFailed: boolean;
  }> {
    if (!this.httpClient) {
      return { names: [], fallbackUsed: true, discoveryFailed: true };
    }

    const normalizedRoot = rootDomain.trim().toLowerCase().replace(/\.$/, '');
    const query = encodeURIComponent(`%.${normalizedRoot}`);
    const url = `https://crt.sh/?q=${query}&output=json`;
    try {
      const response = await this.httpClient.get(url, {
        allowHttp: false,
        timeoutMs: CT_TIMEOUT_MS,
        maxRedirects: 2,
        maxResponseBytes: CT_MAX_RESPONSE_BYTES,
        headers: { Accept: 'application/json' },
      });
      if (response.statusCode < 200 || response.statusCode >= 300) {
        return { names: [], fallbackUsed: true, discoveryFailed: true };
      }
      const names = parseCtSubdomains(response.body, normalizedRoot);
      return {
        names,
        fallbackUsed: names.length === 0,
        discoveryFailed: false,
      };
    } catch {
      return { names: [], fallbackUsed: true, discoveryFailed: true };
    }
  }

  async execute(context: CheckerContext): Promise<CheckerResult> {
    const observedAt = new Date();
    const ctDiscovery = await this.discoverSubdomainsFromCt(context.domain);
    const ctSubdomains = ctDiscovery.names;
    const standardSubdomains = SUBDOMAINS_TO_CHECK.map(
      (sub) => `${sub}.${context.domain}`,
    );
    const subdomainsToProbe = Array.from(
      new Set([...ctSubdomains, ...standardSubdomains]),
    ).slice(0, MAX_PROBED_SUBDOMAINS);

    const perSubdomainResults = await Promise.all(
      subdomainsToProbe.map((fqdn) =>
        this.findDanglingCnamesForSubdomain(fqdn, context.domain),
      ),
    );
    const suspectedDangling = perSubdomainResults.flatMap((r) => r.findings);
    const activeCnames = perSubdomainResults.flatMap((r) => r.activeCnames);
    const discoveredSubdomains = Array.from(
      new Set([...ctSubdomains, ...activeCnames.map((item) => item.subdomain)]),
    );
    const transientErrors = perSubdomainResults
      .map((r) => r.error)
      .filter((e): e is string => e !== null);

    if (suspectedDangling.length === 0 && transientErrors.length > 0) {
      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: 'ERROR',
        severity: 'LOW',
        observedValue: null,
        expectedCondition: 'No CNAME records pointing to NXDOMAIN targets',
        evidence: {
          checkedCount: subdomainsToProbe.length,
          discoveredSubdomains,
          error: transientErrors[0],
        },
        source: 'dns-cname-dangling',
        observedAt,
        explanation:
          'Forgotten services check failed due to a DNS resolver error or timeout.',
        recommendationCode: null,
        errorReason: transientErrors[0],
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [],
      };
    }

    // Certificate Transparency discovery is what finds non-standard subdomains.
    // If it did not run, a clean standard-name sample must not be reported as a
    // PASS for the whole domain. (A real dangling finding is still reported.)
    if (suspectedDangling.length === 0 && ctDiscovery.discoveryFailed) {
      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: 'NOT_ASSESSED',
        severity: 'LOW',
        observedValue: null,
        expectedCondition: 'No CNAME records pointing to NXDOMAIN targets',
        evidence: {
          checkedCount: subdomainsToProbe.length,
          discoveredSubdomains,
          activeCnames,
          suspectedDangling,
          discoverySource: 'standard',
          ctFallbackUsed: true,
          ctDiscoveryFailed: true,
          ctSource: 'crt.sh',
          ctTimeoutMs: CT_TIMEOUT_MS,
          limitation:
            'Certificate Transparency subdomain discovery (crt.sh) was unavailable, so only a small list of common subdomain names was checked.',
        },
        source: 'dns-cname-dangling',
        observedAt,
        explanation: `Subdomain discovery via Certificate Transparency (crt.sh) was unavailable, so we could not fully assess forgotten services. The ${subdomainsToProbe.length} common subdomain names we did check showed no dangling CNAME targets, but this is not a complete result. Re-run the scan later.`,
        recommendationCode: null,
        errorReason:
          'Certificate Transparency discovery (crt.sh) unavailable or timed out',
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [],
      };
    }

    const hasThirdPartyTakeoverRisk = suspectedDangling.some(
      (s) => s.classification !== 'BROKEN_RECORD',
    );
    const severity =
      suspectedDangling.length > 0 && hasThirdPartyTakeoverRisk
        ? 'HIGH'
        : 'LOW';

    let explanation =
      discoveredSubdomains.length > 0
        ? `Checked ${subdomainsToProbe.length} subdomains (${discoveredSubdomains.length} real subdomain(s) discovered); no dangling CNAME targets were found.`
        : `Checked ${subdomainsToProbe.length} standard subdomains; no dangling CNAME targets were found.`;
    if (suspectedDangling.length > 0) {
      explanation = hasThirdPartyTakeoverRisk
        ? `Found ${suspectedDangling.length} subdomain CNAME(s) pointing to an external NXDOMAIN target (takeover risk).`
        : `Found ${suspectedDangling.length} subdomain CNAME(s) pointing to a nonexistent hostname inside your own domain (broken record).`;
    }

    return {
      checkType: this.checkType,
      category: 'SECURITY',
      logicalStatus: suspectedDangling.length > 0 ? 'WARNING' : 'PASS',
      severity,
      observedValue:
        suspectedDangling.length > 0
          ? suspectedDangling
              .map((s) => `${s.subdomain} -> ${s.cnameTarget}`)
              .join(', ')
          : `No dangling CNAME targets were found in the sample we checked (${subdomainsToProbe.length} names)`,
      expectedCondition: 'No CNAME records pointing to NXDOMAIN targets',
      evidence: {
        checkedCount: subdomainsToProbe.length,
        discoveredSubdomains,
        activeCnames,
        suspectedDangling,
        discoverySource: ctSubdomains.length > 0 ? 'ct+standard' : 'standard',
        ctFallbackUsed: ctDiscovery.fallbackUsed,
        ctDiscoveryFailed: ctDiscovery.discoveryFailed,
        ctSource: 'crt.sh',
        ctTimeoutMs: CT_TIMEOUT_MS,
        limitation:
          'No HTTP pages of existing services are checked; this is DNS evidence in the sample we checked.',
        note: 'Indicates suspected dangling DNS configuration only; no resource claim or takeover attempt is performed.',
      },
      source: 'dns-cname-dangling',
      observedAt,
      explanation,
      recommendationCode:
        suspectedDangling.length > 0 ? 'REMOVE_DANGLING_CNAME' : null,
      errorReason: null,
      checkerVersion: DOMAIN_CHECKER_VERSION,
      dnsRecords: [],
    };
  }

  private async findDanglingCnamesForSubdomain(
    fqdn: string,
    rootDomain: string,
  ): Promise<{
    activeCnames: Array<{ subdomain: string; cnameTarget: string }>;
    findings: Array<{
      subdomain: string;
      cnameTarget: string;
      classification: string;
      serviceHint: string | null;
      takeoverConfirmed: boolean;
      reason: string;
    }>;
    error: string | null;
  }> {
    let cnames: string[];
    try {
      cnames = await this.dnsResolver.resolveCname(fqdn);
    } catch (error) {
      return {
        activeCnames: [],
        findings: [],
        error: isDnsNotFoundError(error) ? null : getDnsErrorMessage(error),
      };
    }

    const activeCnames = cnames.slice(0, 2).map((cnameTarget) => ({
      subdomain: fqdn,
      cnameTarget,
    }));

    const checks = await Promise.all(
      cnames.slice(0, 2).map(async (target) => {
        const nxResult = await this.isTargetNxDomain(target);
        if (nxResult.error) {
          return { finding: null, error: nxResult.error };
        }
        if (!nxResult.nxdomain) {
          return { finding: null, error: null };
        }
        const sameDomain = isSameDomainTarget(target, rootDomain);
        if (sameDomain) {
          return {
            finding: {
              subdomain: fqdn,
              cnameTarget: target,
              classification: 'BROKEN_RECORD',
              serviceHint: null,
              takeoverConfirmed: false,
              reason:
                'CNAME target is inside the same domain and returns NXDOMAIN (broken record; no external takeover risk)',
            },
            error: null,
          };
        }
        const serviceHint = matchThirdPartyService(target);
        return {
          finding: {
            subdomain: fqdn,
            cnameTarget: target,
            classification: serviceHint
              ? 'THIRD_PARTY_UNCLAIMED_CANDIDATE'
              : 'THIRD_PARTY_TAKEOVER_RISK',
            serviceHint,
            takeoverConfirmed: false,
            reason: serviceHint
              ? `CNAME points to ${serviceHint} target returning NXDOMAIN (takeover risk; takeover not confirmed)`
              : 'CNAME target points to an external host returning NXDOMAIN (takeover risk; takeover not confirmed)',
          },
          error: null,
        };
      }),
    );

    return {
      activeCnames,
      findings: checks
        .map((c) => c.finding)
        .filter((item): item is NonNullable<typeof item> => item !== null),
      error: checks.find((c) => c.error !== null)?.error ?? null,
    };
  }

  private classifyNxError(err: unknown): {
    nxdomain: boolean;
    error: string | null;
  } {
    if (err instanceof DnsLookupError && err.code === 'NXDOMAIN') {
      return { nxdomain: true, error: null };
    }
    if (isDnsNotFoundError(err)) {
      return { nxdomain: false, error: null };
    }
    return { nxdomain: false, error: getDnsErrorMessage(err) };
  }

  private async resolveNextCnameHop(host: string): Promise<{
    nextTarget: string | null;
    terminal?: { nxdomain: boolean; error: string | null };
  }> {
    try {
      const cnames = await this.dnsResolver.resolveCname(host);
      if (cnames.length > 0) {
        return {
          nextTarget: cnames[0].trim().toLowerCase().replace(/\.$/, ''),
        };
      }
      return { nextTarget: null };
    } catch (err) {
      if (err instanceof DnsLookupError && err.code === 'NODATA') {
        return { nextTarget: null };
      }
      return { nextTarget: null, terminal: this.classifyNxError(err) };
    }
  }

  private async checkTerminalARecord(
    host: string,
  ): Promise<{ nxdomain: boolean; error: string | null }> {
    try {
      await this.dnsResolver.resolveA(host);
      return { nxdomain: false, error: null };
    } catch (err) {
      return this.classifyNxError(err);
    }
  }

  private async isTargetNxDomain(
    target: string,
  ): Promise<{ nxdomain: boolean; error: string | null }> {
    const visited = new Set<string>();
    let current = target.trim().toLowerCase().replace(/\.$/, '');
    for (let hop = 0; hop < 8; hop += 1) {
      if (!current || visited.has(current)) {
        return { nxdomain: false, error: 'CNAME chain loop detected' };
      }
      visited.add(current);

      const cnameStep = await this.resolveNextCnameHop(current);
      if (cnameStep.terminal) {
        return cnameStep.terminal;
      }
      if (cnameStep.nextTarget) {
        current = cnameStep.nextTarget;
        continue;
      }
      return this.checkTerminalARecord(current);
    }
    return { nxdomain: false, error: 'CNAME chain exceeded 8 hops' };
  }
}
