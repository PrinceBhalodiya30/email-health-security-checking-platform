import { Inject, Injectable } from '@nestjs/common';
import {
  isRegistrable,
  registrableDomain,
} from '../../../../common/domain/registrable-domain';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../../infrastructure/dns/dns-resolver.interface';
import { SafeHttpClientService } from '../../../../infrastructure/security/safe-http-client.service';
import { SsrfBlockedError } from '../../../../infrastructure/security/ssrf-guard.service';
import { DomainChecker } from '../../domain/checker.interface';
import {
  CheckerContext,
  CheckerResult,
  ObservedDnsRecord,
} from '../../domain/scanner.types';
import {
  analyseCertificate,
  analyseLogoSvg,
  assessDmarcForBimi,
  BimiSubCheck,
  isBimiRecord,
  LOGO_MAX_BYTES,
  parseBimiRecord,
  ParsedBimiRecord,
} from './bimi.logic';
import {
  DOMAIN_CHECKER_VERSION,
  getDnsErrorMessage,
  isDnsNotFoundError,
} from './checker.constants';

const FETCH_TIMEOUT_MS = 4_000;
/** A little over the 32 KB recommendation so oversize files are detected cheaply. */
const LOGO_FETCH_LIMIT_BYTES = LOGO_MAX_BYTES + 8 * 1024;
const CERT_FETCH_LIMIT_BYTES = 64 * 1024;

type Fetched =
  | {
      ok: true;
      statusCode: number;
      contentType: string;
      body: string;
      bytes: number;
    }
  | {
      ok: false;
      kind: 'blocked' | 'unreachable' | 'too_large';
      reason: string;
    };

/**
 * BIMI Readiness — INFORMATIONAL ONLY.
 *
 * Always resolves to logicalStatus 'INFO' (never PASS/WARNING/FAIL/ERROR), so
 * it can never affect the score, the grade, the scan status, findings, fix
 * recommendations or monitoring alerts. Per-item results live in
 * `evidence.subChecks`. Never throws: every failure becomes a sub-check.
 *
 * All outbound requests (logo, certificate) go through SafeHttpClientService
 * (SSRF guard, pinned IP, https only, size and time limits) because the URLs
 * are controlled by whoever owns the scanned domain.
 */
@Injectable()
export class BimiChecker implements DomainChecker {
  readonly checkType = 'BIMI' as const;

  constructor(
    @Inject(DNS_RESOLVER) private readonly dnsResolver: DnsResolver,
    private readonly httpClient: SafeHttpClientService,
  ) {}

  async execute(context: CheckerContext): Promise<CheckerResult> {
    const observedAt = new Date();
    try {
      return await this.run(context, observedAt);
    } catch {
      // Defensive: informational check must never turn into an ERROR.
      return this.build(observedAt, {
        subChecks: [
          {
            id: 'record',
            label: 'BIMI DNS record',
            status: 'NOT_ASSESSED',
            detail: 'The BIMI check could not be completed.',
          },
        ],
        record: null,
        readiness: 'not_assessed',
        explanation:
          'BIMI readiness could not be assessed. This is informational and does not affect your score.',
        observedValue: null,
        dnsRecords: [],
        extra: {},
      });
    }
  }

  private async run(
    context: CheckerContext,
    observedAt: Date,
  ): Promise<CheckerResult> {
    const domain = context.domain;
    const orgDomain = registrableDomain(domain);
    const lookup = await this.lookupRecord(domain, orgDomain);

    const subChecks: BimiSubCheck[] = [];
    const extra: Record<string, unknown> = {};
    let readiness: string;
    let record: ParsedBimiRecord | null = null;

    // ---- 1. DNS record
    if (lookup.kind === 'error') {
      subChecks.push({
        id: 'record',
        label: 'BIMI DNS record',
        status: 'NOT_ASSESSED',
        detail: `The BIMI record could not be looked up (${lookup.reason}).`,
      });
      readiness = 'not_assessed';
    } else if (lookup.kind === 'none') {
      subChecks.push({
        id: 'record',
        label: 'BIMI DNS record',
        status: 'WARNING',
        detail: `No BIMI record is published at ${lookup.queriedName}. BIMI is optional.`,
      });
      readiness = 'not_published';
    } else if (lookup.records.length > 1) {
      subChecks.push({
        id: 'record',
        label: 'BIMI DNS record',
        status: 'FAIL',
        detail: `${lookup.records.length} BIMI records were found at ${lookup.queriedName}. Only one is allowed.`,
      });
      readiness = 'issues_found';
    } else {
      record = parseBimiRecord(lookup.records[0]);
      if (record.problems.length > 0) {
        subChecks.push({
          id: 'record',
          label: 'BIMI DNS record',
          status: 'FAIL',
          detail: record.problems.join(' '),
        });
      } else if (record.declined) {
        subChecks.push({
          id: 'record',
          label: 'BIMI DNS record',
          status: 'PASS',
          detail:
            'A valid BIMI record is published that explicitly declines BIMI (empty l=).',
        });
      } else {
        subChecks.push({
          id: 'record',
          label: 'BIMI DNS record',
          status: 'PASS',
          detail: `A BIMI record is published at ${lookup.queriedName}${
            lookup.fallbackUsed ? ' (found on the organisational domain)' : ''
          }.`,
        });
      }
      readiness = 'pending';
    }

    // ---- 2/3. Logo and certificate (only for a published, non-declined record)
    const publishable =
      record !== null && !record.declined && record.problems.length === 0;
    if (publishable && record) {
      const [logo, cert] = await Promise.all([
        record.logoUrl
          ? this.fetchText(record.logoUrl, LOGO_FETCH_LIMIT_BYTES)
          : Promise.resolve(null),
        record.authorityUrl
          ? this.fetchText(record.authorityUrl, CERT_FETCH_LIMIT_BYTES)
          : Promise.resolve(null),
      ]);
      this.addLogoChecks(subChecks, extra, record, logo);
      this.addCertificateChecks(
        subChecks,
        extra,
        record,
        cert,
        domain,
        orgDomain,
      );
    } else {
      const reason = record?.declined
        ? 'The domain declines BIMI, so there is no logo to check.'
        : 'There is no usable BIMI record to check.';
      for (const [id, label] of [
        ['logo_access', 'Logo reachable'],
        ['logo_format', 'Logo format'],
        ['certificate_present', 'Logo certificate (VMC/CMC)'],
        ['certificate_validity', 'Certificate validity'],
        ['certificate_trust', 'Certificate trust chain'],
        ['logo_certificate_match', 'Logo matches certificate'],
      ] as const) {
        subChecks.push({ id, label, status: 'NOT_ASSESSED', detail: reason });
      }
    }

    // ---- 4. DMARC eligibility (always assessed: tells owners what to fix first)
    subChecks.push(await this.dmarcSubCheck(domain, orgDomain, extra));

    // ---- readiness summary (never a promise that a logo will display)
    if (readiness === 'pending') {
      if (record?.declined) readiness = 'declined';
      else {
        const bad = subChecks.some(
          (s) => s.status === 'FAIL' || s.status === 'WARNING',
        );
        readiness = bad ? 'issues_found' : 'no_issues_found';
      }
    }

    const dnsRecords: ObservedDnsRecord[] =
      lookup.kind === 'found'
        ? [
            {
              queryName: lookup.queriedName,
              recordType: 'TXT',
              rcode: 'NOERROR',
              answers: lookup.records,
              queriedAt: observedAt,
            },
          ]
        : [];

    return this.build(observedAt, {
      subChecks,
      record,
      readiness,
      explanation: this.explain(readiness, subChecks),
      observedValue:
        lookup.kind === 'found' ? lookup.records.join(' | ') : null,
      dnsRecords,
      extra: {
        ...extra,
        queriedName:
          lookup.kind === 'error' ? lookup.queriedName : lookup.queriedName,
        fallbackUsed: lookup.kind === 'found' ? lookup.fallbackUsed : false,
      },
    });
  }

  // ------------------------------------------------------------------ DNS

  private async lookupRecord(
    domain: string,
    orgDomain: string | null,
  ): Promise<
    | {
        kind: 'found';
        records: string[];
        queriedName: string;
        fallbackUsed: boolean;
      }
    | { kind: 'none'; queriedName: string }
    | { kind: 'error'; queriedName: string; reason: string }
  > {
    const primary = `default._bimi.${domain}`;
    const names = [primary];
    if (orgDomain && !isRegistrable(domain))
      names.push(`default._bimi.${orgDomain}`);
    let lastName = primary;
    for (const [index, name] of names.entries()) {
      lastName = name;
      try {
        const rows = await this.dnsResolver.resolveTxt(name);
        const records = rows.map((r) => r.join('')).filter(isBimiRecord);
        if (records.length > 0) {
          return {
            kind: 'found',
            records,
            queriedName: name,
            fallbackUsed: index > 0,
          };
        }
      } catch (error) {
        if (!isDnsNotFoundError(error)) {
          return {
            kind: 'error',
            queriedName: name,
            reason: getDnsErrorMessage(error).slice(0, 120),
          };
        }
      }
    }
    return { kind: 'none', queriedName: lastName };
  }

  private async dmarcSubCheck(
    domain: string,
    orgDomain: string | null,
    extra: Record<string, unknown>,
  ): Promise<BimiSubCheck> {
    const label = 'DMARC policy eligibility';
    const names = [`_dmarc.${domain}`];
    const fallback =
      orgDomain && !isRegistrable(domain) ? `_dmarc.${orgDomain}` : null;
    if (fallback) names.push(fallback);
    for (const name of names) {
      try {
        const rows = await this.dnsResolver.resolveTxt(name);
        const dmarc = rows
          .map((r) => r.join(''))
          .filter((t) => /^\s*v\s*=\s*DMARC1\s*(;|$)/i.test(t));
        if (dmarc.length === 1) {
          const result = assessDmarcForBimi(dmarc[0], {
            fromParentDomain: name === fallback,
          });
          extra.dmarc = {
            policy: result.policy,
            pct: result.pct,
            queriedName: name,
          };
          return {
            id: 'dmarc',
            label,
            status: result.status,
            detail: result.detail,
          };
        }
        if (dmarc.length > 1) {
          return {
            id: 'dmarc',
            label,
            status: 'FAIL',
            detail: 'Multiple DMARC records exist, so receivers ignore DMARC.',
          };
        }
      } catch (error) {
        if (!isDnsNotFoundError(error)) {
          return {
            id: 'dmarc',
            label,
            status: 'NOT_ASSESSED',
            detail: `The DMARC record could not be looked up (${getDnsErrorMessage(error).slice(0, 120)}).`,
          };
        }
      }
    }
    const result = assessDmarcForBimi(null, { fromParentDomain: false });
    return { id: 'dmarc', label, status: result.status, detail: result.detail };
  }

  // ----------------------------------------------------------------- HTTP

  private async fetchText(url: string, limit: number): Promise<Fetched> {
    try {
      const res = await this.httpClient.get(url, {
        timeoutMs: FETCH_TIMEOUT_MS,
        maxResponseBytes: limit,
        maxRedirects: 2,
        headers: { Accept: '*/*', 'User-Agent': 'SendoraBimiCheck/1.0' },
      });
      return {
        ok: true,
        statusCode: res.statusCode,
        contentType: String(res.headers['content-type'] ?? '').toLowerCase(),
        body: res.body,
        bytes: Buffer.byteLength(res.body, 'utf8'),
      };
    } catch (error) {
      if (error instanceof SsrfBlockedError) {
        if (/byte limit/i.test(error.message)) {
          return {
            ok: false,
            kind: 'too_large',
            reason: 'The file is larger than the size we allow.',
          };
        }
        return {
          ok: false,
          kind: 'blocked',
          reason: 'The URL is not allowed (it must be https on a public host).',
        };
      }
      return {
        ok: false,
        kind: 'unreachable',
        reason: 'The file could not be fetched (network error or timeout).',
      };
    }
  }

  private addLogoChecks(
    out: BimiSubCheck[],
    extra: Record<string, unknown>,
    record: ParsedBimiRecord,
    logo: Fetched | null,
  ): void {
    if (!logo) return;
    if (!logo.ok) {
      const status =
        logo.kind === 'unreachable'
          ? 'NOT_ASSESSED'
          : logo.kind === 'too_large'
            ? 'WARNING'
            : 'FAIL';
      out.push({
        id: 'logo_access',
        label: 'Logo reachable',
        status,
        detail: logo.reason,
      });
      out.push({
        id: 'logo_format',
        label: 'Logo format',
        status: 'NOT_ASSESSED',
        detail:
          'The logo could not be downloaded, so its format was not checked.',
      });
      extra.logo = { url: record.logoUrl, reachable: false };
      return;
    }
    const problems: string[] = [];
    let status: BimiSubCheck['status'] = 'PASS';
    if (logo.statusCode !== 200) {
      status = 'FAIL';
      problems.push(`The server answered HTTP ${logo.statusCode}.`);
    } else {
      if (!logo.contentType.includes('image/svg+xml')) {
        status = 'WARNING';
        problems.push(
          `It is served as "${logo.contentType.split(';')[0] || 'unknown'}" instead of image/svg+xml.`,
        );
      }
      if (logo.bytes > LOGO_MAX_BYTES) {
        status = 'WARNING';
        problems.push(
          `It is ${Math.round(logo.bytes / 1024)} KB; BIMI recommends 32 KB or less.`,
        );
      }
    }
    out.push({
      id: 'logo_access',
      label: 'Logo reachable',
      status,
      detail: problems.length
        ? problems.join(' ')
        : `The logo downloaded over HTTPS (${logo.bytes} bytes).`,
    });
    if (logo.statusCode === 200) {
      const format = analyseLogoSvg(logo.body);
      out.push({
        id: 'logo_format',
        label: 'Logo format',
        status: format.status,
        detail: format.detail,
      });
      extra.logo = {
        url: record.logoUrl,
        reachable: true,
        bytes: logo.bytes,
        contentType: logo.contentType.split(';')[0],
        issues: format.issues,
      };
    } else {
      out.push({
        id: 'logo_format',
        label: 'Logo format',
        status: 'NOT_ASSESSED',
        detail:
          'The logo was not downloaded successfully, so its format was not checked.',
      });
      extra.logo = {
        url: record.logoUrl,
        reachable: false,
        statusCode: logo.statusCode,
      };
    }
  }

  private addCertificateChecks(
    out: BimiSubCheck[],
    extra: Record<string, unknown>,
    record: ParsedBimiRecord,
    cert: Fetched | null,
    domain: string,
    orgDomain: string | null,
  ): void {
    if (!record.authorityUrl || !cert) {
      out.push({
        id: 'certificate_present',
        label: 'Logo certificate (VMC/CMC)',
        status: 'WARNING',
        detail:
          'No certificate is published (a= is empty). Major mailbox providers generally require a Verified Mark Certificate (VMC) or Common Mark Certificate (CMC) before showing a logo.',
      });
      for (const [id, label] of [
        ['certificate_validity', 'Certificate validity'],
        ['certificate_trust', 'Certificate trust chain'],
        ['logo_certificate_match', 'Logo matches certificate'],
      ] as const) {
        out.push({
          id,
          label,
          status: 'NOT_ASSESSED',
          detail: 'No certificate was published to check.',
        });
      }
      return;
    }
    if (!cert.ok) {
      const status = cert.kind === 'unreachable' ? 'NOT_ASSESSED' : 'FAIL';
      out.push({
        id: 'certificate_present',
        label: 'Logo certificate (VMC/CMC)',
        status,
        detail: `The certificate file could not be retrieved. ${cert.reason}`,
      });
      for (const [id, label] of [
        ['certificate_validity', 'Certificate validity'],
        ['certificate_trust', 'Certificate trust chain'],
        ['logo_certificate_match', 'Logo matches certificate'],
      ] as const) {
        out.push({
          id,
          label,
          status: 'NOT_ASSESSED',
          detail: 'The certificate could not be retrieved.',
        });
      }
      return;
    }
    if (cert.statusCode !== 200) {
      out.push({
        id: 'certificate_present',
        label: 'Logo certificate (VMC/CMC)',
        status: 'FAIL',
        detail: `The certificate URL answered HTTP ${cert.statusCode}.`,
      });
      for (const [id, label] of [
        ['certificate_validity', 'Certificate validity'],
        ['certificate_trust', 'Certificate trust chain'],
        ['logo_certificate_match', 'Logo matches certificate'],
      ] as const) {
        out.push({
          id,
          label,
          status: 'NOT_ASSESSED',
          detail: 'The certificate could not be retrieved.',
        });
      }
      return;
    }
    const analysis = analyseCertificate(cert.body, domain, orgDomain);
    extra.certificate = {
      url: record.authorityUrl,
      parsed: analysis.parsed,
      subject: analysis.subject,
      issuer: analysis.issuer,
      notBefore: analysis.notBefore,
      notAfter: analysis.notAfter,
      daysRemaining: analysis.daysRemaining,
      domainMatch: analysis.domainMatch,
      hasBimiEku: analysis.hasBimiEku,
      hasLogotypeExtension: analysis.hasLogotypeExtension,
    };
    out.push({
      id: 'certificate_present',
      label: 'Logo certificate (VMC/CMC)',
      status: analysis.parsed ? 'PASS' : 'WARNING',
      detail: analysis.parsed
        ? 'A certificate file was published and downloaded.'
        : analysis.validity.detail,
    });
    out.push({
      id: 'certificate_validity',
      label: 'Certificate validity',
      status: analysis.parsed ? analysis.validity.status : 'NOT_ASSESSED',
      detail: analysis.parsed
        ? analysis.validity.detail
        : 'The certificate could not be read.',
    });
    out.push({
      id: 'certificate_trust',
      label: 'Certificate trust chain',
      status: 'NOT_ASSESSED',
      detail:
        'The certificate chain was NOT validated against the Mark Verifying Authority roots. Mailbox providers do this themselves; a passing validity check here does not mean the certificate is trusted.',
    });
    out.push({
      id: 'logo_certificate_match',
      label: 'Logo matches certificate',
      status: 'NOT_ASSESSED',
      detail:
        'We did not compare the logo embedded in the certificate with the logo at l=. They must be identical for mailbox providers to accept the certificate.',
    });
  }

  // ---------------------------------------------------------------- result

  private explain(readiness: string, subChecks: BimiSubCheck[]): string {
    const suffix =
      ' This check is informational and does not affect your score.';
    switch (readiness) {
      case 'not_published':
        return `No BIMI record is published. BIMI lets supporting mailbox providers show your logo next to your emails.${suffix}`;
      case 'declined':
        return `The domain publishes a BIMI record that declines BIMI.${suffix}`;
      case 'not_assessed':
        return `BIMI readiness could not be assessed because the DNS lookup failed.${suffix}`;
      case 'issues_found': {
        const n = subChecks.filter(
          (s) => s.status === 'FAIL' || s.status === 'WARNING',
        ).length;
        return `BIMI is published but ${n} item(s) need attention before logos are likely to display.${suffix}`;
      }
      default:
        return `No issues were found in the BIMI checks we can perform. Display is still decided by each mailbox provider, and certificate trust was not verified.${suffix}`;
    }
  }

  private build(
    observedAt: Date,
    input: {
      subChecks: BimiSubCheck[];
      record: ParsedBimiRecord | null;
      readiness: string;
      explanation: string;
      observedValue: string | null;
      dnsRecords: ObservedDnsRecord[];
      extra: Record<string, unknown>;
    },
  ): CheckerResult {
    return {
      checkType: this.checkType,
      category: 'DELIVERY',
      logicalStatus: 'INFO',
      severity: 'LOW',
      observedValue: input.observedValue,
      expectedCondition:
        'Informational: optional BIMI record, reachable SVG logo, optional VMC/CMC certificate and an enforcing DMARC policy',
      evidence: {
        informational: true,
        readiness: input.readiness,
        record: input.record
          ? {
              logoUrl: input.record.logoUrl,
              authorityUrl: input.record.authorityUrl,
              declined: input.record.declined,
            }
          : null,
        subChecks: input.subChecks,
        limitations: [
          'SVG Tiny-PS compliance is checked with basic structural heuristics only.',
          'The certificate chain is not validated against Mark Verifying Authority roots.',
          'Whether a mailbox provider shows the logo is decided by that provider.',
        ],
        ...input.extra,
      },
      source: 'dns-txt-bimi',
      observedAt,
      explanation: input.explanation,
      recommendationCode: null,
      errorReason: null,
      checkerVersion: DOMAIN_CHECKER_VERSION,
      dnsRecords: input.dnsRecords,
    };
  }
}
