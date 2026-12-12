import { Inject, Injectable } from '@nestjs/common';
import {
  isRegistrable,
  registrableDomain,
} from '../../../../common/domain/registrable-domain';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../../infrastructure/dns/dns-resolver.interface';
import { DomainChecker } from '../../domain/checker.interface';
import {
  CheckerContext,
  CheckerResult,
  ObservedDnsRecord,
} from '../../domain/scanner.types';
import {
  DOMAIN_CHECKER_VERSION,
  getDnsErrorMessage,
  isDnsNotFoundError,
} from './checker.constants';

@Injectable()
export class DmarcChecker implements DomainChecker {
  readonly checkType = 'DMARC' as const;

  constructor(
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
  ) {}

  async execute(context: CheckerContext): Promise<CheckerResult> {
    const observedAt = new Date();
    const primaryName = `_dmarc.${context.domain}`;

    // A subdomain may not publish its own DMARC record; RFC 7489 §6.6.3 then
    // falls back to the registrable (organisational) domain. Only ever produce
    // a fallback name when the scanned name is not already the registrable one.
    const fallbackName = isRegistrable(context.domain)
      ? null
      : ((): string | null => {
          const registrable = registrableDomain(context.domain);
          return registrable ? `_dmarc.${registrable}` : null;
        })();

    let queryName = primaryName;
    let fallbackUsed = false;
    let notFound = false;
    let dmarcRecords: string[] = [];
    let dnsRecord: ObservedDnsRecord | null = null;

    try {
      const primary = await this.lookupDmarc(primaryName, observedAt);
      dmarcRecords = primary.dmarcRecords;
      dnsRecord = primary.dnsRecord;
    } catch (error) {
      if (!isDnsNotFoundError(error)) {
        return this.buildErrorResult(observedAt, error);
      }
      notFound = true;
    }

    if (dmarcRecords.length === 0 && fallbackName !== null) {
      queryName = fallbackName;
      fallbackUsed = true;
      notFound = false;
      try {
        const fallback = await this.lookupDmarc(fallbackName, observedAt);
        dmarcRecords = fallback.dmarcRecords;
        dnsRecord = fallback.dnsRecord;
      } catch (error) {
        if (!isDnsNotFoundError(error)) {
          return this.buildErrorResult(observedAt, error);
        }
        notFound = true;
        dmarcRecords = [];
        dnsRecord = null;
      }
    }

    if (notFound) {
      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: 'FAIL',
        severity: 'HIGH',
        observedValue: null,
        expectedCondition: 'Valid v=DMARC1 record',
        evidence: { dmarcRecords: [], queriedName: queryName, fallbackUsed },
        source: 'dns-txt-dmarc',
        observedAt,
        explanation: 'No DMARC record exists at _dmarc.',
        recommendationCode: 'ADD_DMARC_RECORD',
        errorReason: null,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [],
      };
    }

    const observedRecord = dnsRecord as ObservedDnsRecord;

    if (dmarcRecords.length === 0) {
      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: 'FAIL',
        severity: 'HIGH',
        observedValue: null,
        expectedCondition:
          'Exactly one valid v=DMARC1 record with p=quarantine or p=reject',
        evidence: { dmarcRecords: [], queriedName: queryName, fallbackUsed },
        source: 'dns-txt-dmarc',
        observedAt,
        explanation: 'No DMARC record found at _dmarc.',
        recommendationCode: 'ADD_DMARC_RECORD',
        errorReason: null,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [observedRecord],
      };
    }

    if (dmarcRecords.length > 1) {
      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: 'FAIL',
        severity: 'HIGH',
        observedValue: dmarcRecords.join(' | '),
        expectedCondition: 'Only one DMARC record (RFC 7489)',
        evidence: { dmarcRecords, queriedName: queryName, fallbackUsed },
        source: 'dns-txt-dmarc',
        observedAt,
        explanation: `Multiple DMARC records (${dmarcRecords.length}) found; receivers ignore DMARC when multiple records exist.`,
        recommendationCode: 'DEDUPLICATE_DMARC_RECORD',
        errorReason: null,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [observedRecord],
      };
    }

    const raw = dmarcRecords[0].trim();
    const tags = this.parseTags(raw);
    // Which policy applies to the scanned name?
    //  - Record found at the scanned name itself: the "p" tag applies; RFC 7489
    //    §6.3 states that "sp" applies only to subdomains of the domain queried,
    //    not to the domain itself.
    //  - Record found at the registrable (Organizational) domain while scanning
    //    a subdomain (fallbackUsed): RFC 7489 §6.6.3 policy discovery applies
    //    the parent record to the subdomain, and §6.3 then applies that
    //    record's "sp" tag to the subdomain, falling back to "p" when "sp" is
    //    absent (or not one of none/quarantine/reject).
    const validPolicies = ['none', 'quarantine', 'reject'];
    const topLevelPolicy = tags.p?.toLowerCase();
    const subdomainPolicy = tags.sp?.toLowerCase();
    const subdomainPolicyApplies =
      fallbackUsed &&
      subdomainPolicy !== undefined &&
      validPolicies.includes(subdomainPolicy);
    const policy = subdomainPolicyApplies ? subdomainPolicy : topLevelPolicy;
    const policySource: 'p' | 'sp' = subdomainPolicyApplies ? 'sp' : 'p';
    const reportingAuthorisation = await this.checkReportingAuthorisation(
      context.domain,
      tags,
    );
    const { pct, pctInvalid } = this.parsePct(tags.pct);

    if (!policy || !validPolicies.includes(policy)) {
      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: 'FAIL',
        severity: 'HIGH',
        observedValue: raw,
        expectedCondition: 'Valid DMARC p= tag (none, quarantine, or reject)',
        evidence: { raw, tags, queriedName: queryName, fallbackUsed },
        source: 'dns-txt-dmarc',
        observedAt,
        explanation:
          'DMARC record is malformed or missing a valid p= policy tag.',
        recommendationCode: 'FIX_DMARC_SYNTAX',
        errorReason: null,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [observedRecord],
      };
    }

    if (policy === 'none') {
      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: 'WARNING',
        severity: 'MEDIUM',
        observedValue: raw,
        expectedCondition:
          'DMARC policy p=quarantine or p=reject for spoofing enforcement',
        evidence: {
          raw,
          tags,
          pct,
          ...(pctInvalid ? { pctInvalid: true } : {}),
          reportingAuthorisation,
          policy,
          policySource,
          enforced: false,
          queriedName: queryName,
          fallbackUsed,
        },
        source: 'dns-txt-dmarc',
        observedAt,
        explanation:
          policySource === 'sp'
            ? 'The main domain sets monitoring-only DMARC for its subdomains (sp=none). Unauthenticated spoofed emails are not blocked.'
            : 'DMARC is configured in monitoring-only mode (p=none). Unauthenticated spoofed emails are not blocked.',
        recommendationCode: 'ENFORCE_DMARC_POLICY',
        errorReason: null,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [observedRecord],
      };
    }

    const policyLabel = policySource === 'sp' ? `sp=${policy}` : `p=${policy}`;
    // pct < 100 means the policy is only applied to a sample of failing mail,
    // so spoofed mail still reaches inboxes. That is partial enforcement, not
    // a pass (scoring awards partial credit and caps the overall grade).
    if (pct < 100) {
      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: 'WARNING',
        severity: 'MEDIUM',
        observedValue: raw,
        expectedCondition:
          'DMARC enforcement policy (p=quarantine or p=reject) applied to 100% of mail',
        evidence: {
          raw,
          tags,
          pct,
          reportingAuthorisation,
          policy,
          policySource,
          enforced: true,
          partialEnforcement: true,
          queriedName: queryName,
          fallbackUsed,
        },
        source: 'dns-txt-dmarc',
        observedAt,
        explanation: `DMARC policy ${policyLabel} is only applied to ${pct}% of failing mail (pct=${pct}). The remaining ${100 - pct}% of spoofed mail is treated as if the policy were p=none. Raise pct to 100 once your reports are clean.`,
        recommendationCode: 'RAISE_DMARC_PCT',
        errorReason: null,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [observedRecord],
      };
    }

    return {
      checkType: this.checkType,
      category: 'SECURITY',
      logicalStatus: 'PASS',
      severity: 'LOW',
      observedValue: raw,
      expectedCondition: 'DMARC enforcement policy (p=quarantine or p=reject)',
      evidence: {
        raw,
        tags,
        pct,
        ...(pctInvalid ? { pctInvalid: true } : {}),
        reportingAuthorisation,
        policy,
        policySource,
        enforced: true,
        queriedName: queryName,
        fallbackUsed,
      },
      source: 'dns-txt-dmarc',
      observedAt,
      explanation:
        policySource === 'sp'
          ? `DMARC enforcement for this subdomain is active with policy sp=${policy}.`
          : `DMARC enforcement is active with policy p=${policy}.`,
      recommendationCode: tags.rua ? null : 'ADD_DMARC_RUA',
      errorReason: null,
      checkerVersion: DOMAIN_CHECKER_VERSION,
      dnsRecords: [observedRecord],
    };
  }

  /**
   * pct (RFC 7489 section 6.3): integer 0-100, default 100. A missing tag means
   * 100. A malformed or out-of-range value is not trusted to lower the score
   * (receivers disagree on handling it), so it is treated as 100 and flagged.
   */
  private parsePct(value: string | undefined): {
    pct: number;
    pctInvalid: boolean;
  } {
    if (value === undefined) {
      return { pct: 100, pctInvalid: false };
    }
    const trimmed = value.trim();
    if (/^\d{1,3}$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (parsed >= 0 && parsed <= 100) {
        return { pct: parsed, pctInvalid: false };
      }
    }
    return { pct: 100, pctInvalid: true };
  }

  private async lookupDmarc(
    queryName: string,
    observedAt: Date,
  ): Promise<{
    dmarcRecords: string[];
    dnsRecord: ObservedDnsRecord;
  }> {
    const txtRows = await this.dnsResolver.resolveTxt(queryName);
    const txtStrings = txtRows.map((c) => c.join(''));
    const dmarcRecords = txtStrings.filter((s) => {
      const firstTag =
        s
          .split(';')
          .map((part) => part.trim())
          .find((part) => part.length > 0) ?? '';
      return /^v\s*=\s*dmarc1$/i.test(firstTag);
    });

    return {
      dmarcRecords,
      dnsRecord: {
        queryName,
        recordType: 'TXT',
        rcode: 'NOERROR',
        answers: txtStrings,
        queriedAt: observedAt,
      },
    };
  }

  private buildErrorResult(observedAt: Date, error: unknown): CheckerResult {
    const reason = getDnsErrorMessage(error);
    return {
      checkType: this.checkType,
      category: 'SECURITY',
      logicalStatus: 'ERROR',
      severity: 'LOW',
      observedValue: null,
      expectedCondition: 'Valid DMARC record',
      evidence: { error: reason },
      source: 'dns-txt-dmarc',
      observedAt,
      explanation:
        'DMARC DNS lookup failed due to a resolver error or timeout.',
      recommendationCode: null,
      errorReason: reason,
      checkerVersion: DOMAIN_CHECKER_VERSION,
      dnsRecords: [],
    };
  }

  private parseTags(raw: string): Record<string, string> {
    const result: Record<string, string> = {};
    for (const part of raw.split(';')) {
      const idx = part.indexOf('=');
      if (idx > 0) {
        const key = part.slice(0, idx).trim().toLowerCase();
        const val = part.slice(idx + 1).trim();
        result[key] = val;
      }
    }
    return result;
  }

  private async checkReportingAuthorisation(
    domain: string,
    tags: Record<string, string>,
  ): Promise<
    Array<{
      externalDomain: string;
      authorised: boolean;
      lookupError: boolean;
      queryName: string;
      note: string;
    }>
  > {
    const externalDomains: string[] = [];
    const scannedRegistrable = registrableDomain(domain);
    for (const tagValue of [tags.rua, tags.ruf]) {
      if (!tagValue) continue;
      for (const uri of tagValue.split(',')) {
        const match = /^mailto:([^@]+)@([^!;]+)/i.exec(uri.trim());
        if (!match) continue;
        const externalDomain = match[2].trim().toLowerCase();
        const externalRegistrable = registrableDomain(externalDomain);
        if (
          externalRegistrable &&
          scannedRegistrable &&
          externalRegistrable !== scannedRegistrable &&
          !externalDomains.includes(externalDomain)
        ) {
          externalDomains.push(externalDomain);
        }
        if (externalDomains.length >= 2) break;
      }
      if (externalDomains.length >= 2) break;
    }

    const results = [];
    for (const externalDomain of externalDomains) {
      const queryName = `${domain}._report._dmarc.${externalDomain}`;
      try {
        const txtRows = await this.dnsResolver.resolveTxt(queryName);
        const records = txtRows
          .map((chunks) => chunks.join('').trim())
          .filter((record) => {
            const firstTag =
              record
                .split(';')
                .map((part) => part.trim())
                .find((part) => part.length > 0) ?? '';
            return /^v\s*=\s*dmarc1$/i.test(firstTag);
          });
        const authorised = records.length > 0;
        results.push({
          externalDomain,
          authorised,
          lookupError: false,
          queryName,
          note: authorised
            ? `External reporting to ${externalDomain} is authorised.`
            : `Reports may not be delivered to ${externalDomain}`,
        });
      } catch (error) {
        if (isDnsNotFoundError(error)) {
          results.push({
            externalDomain,
            authorised: false,
            lookupError: false,
            queryName,
            note: `Reports may not be delivered to ${externalDomain}`,
          });
        } else {
          results.push({
            externalDomain,
            authorised: false,
            lookupError: true,
            queryName,
            note: `External reporting authorisation for ${externalDomain} could not be checked.`,
          });
        }
      }
    }
    return results;
  }
}
