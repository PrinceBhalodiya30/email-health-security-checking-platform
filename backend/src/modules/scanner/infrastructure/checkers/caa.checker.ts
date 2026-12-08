import { Inject, Injectable } from '@nestjs/common';
import {
  labelsAbove,
  registrableDomain,
} from '../../../../common/domain/registrable-domain';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../../infrastructure/dns/dns-resolver.interface';
import { DomainChecker } from '../../domain/checker.interface';
import { CheckerContext, CheckerResult } from '../../domain/scanner.types';
import {
  DOMAIN_CHECKER_VERSION,
  getDnsErrorMessage,
  isDnsNotFoundError,
} from './checker.constants';

@Injectable()
export class CaaChecker implements DomainChecker {
  readonly checkType = 'CAA' as const;

  constructor(
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
  ) {}

  async execute(context: CheckerContext): Promise<CheckerResult> {
    const observedAt = new Date();
    try {
      const lookup = await this.resolveCaaWithInheritance(context.domain);
      const records = lookup.records;
      if (records.length === 0) {
        return {
          checkType: this.checkType,
          category: 'SECURITY',
          logicalStatus: 'WARNING',
          severity: 'LOW',
          observedValue: null,
          expectedCondition: 'CAA record(s) restricting certificate issuance',
          evidence: { records: [], queriedDomain: context.domain },
          source: 'dns-caa',
          observedAt,
          explanation:
            'No CAA records found; any publicly trusted CA may issue certificates for this domain.',
          recommendationCode: 'ADD_CAA_RECORDS',
          errorReason: null,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [
            {
              queryName: context.domain,
              recordType: 'CAA',
              rcode: 'NODATA',
              answers: [],
              queriedAt: observedAt,
            },
          ],
        };
      }

      const issuers = records
        .map((r) => r.issue || r.issuewild || r.iodef)
        .filter((v): v is string => typeof v === 'string');

      const inheritedNote = lookup.inheritedFrom
        ? ` (inherited from ${lookup.inheritedFrom})`
        : '';
      const noIssuanceRecords = records.filter((r) => r.issue?.trim() === ';');
      const iodefOnly =
        records.length > 0 &&
        records.every(
          (r) =>
            typeof r.iodef === 'string' &&
            r.issue === undefined &&
            r.issuewild === undefined &&
            r.tag !== 'issue',
        );
      const issueWildValues = records
        .map((r) => r.issuewild)
        .filter((v): v is string => typeof v === 'string');
      const criticalUnknownTags = records
        .filter(
          (r) =>
            r.critical === 128 &&
            r.tag !== undefined &&
            !['issue', 'issuewild', 'iodef'].includes(r.tag.toLowerCase()),
        )
        .map((r) => r.tag as string);
      const plainExplanation =
        noIssuanceRecords.length > 0
          ? 'No certificate authority is allowed to issue certificates.'
          : iodefOnly
            ? 'CAA contains iodef reporting only, with no certificate issuance restriction.'
            : `Found ${records.length} CAA record(s)${inheritedNote} specifying authorised certificate issuer policies.`;

      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: iodefOnly ? 'WARNING' : 'PASS',
        severity: 'LOW',
        observedValue: issuers.join(', ') || `${records.length} CAA record(s)`,
        expectedCondition: 'CAA records restricting certificate issuance',
        evidence: {
          records,
          issuers,
          inheritedFrom: lookup.inheritedFrom,
          noIssuance: noIssuanceRecords.length > 0,
          iodefOnly,
          issueWildValues,
          criticalUnknownTags,
        },
        source: 'dns-caa',
        observedAt,
        explanation: iodefOnly
          ? "Your CAA record only gives a reporting address. It doesn't limit which companies can issue certificates for your domain."
          : plainExplanation,
        recommendationCode: null,
        errorReason: null,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [
          {
            queryName: lookup.inheritedFrom ?? context.domain,
            recordType: 'CAA',
            rcode: 'NOERROR',
            answers: records,
            queriedAt: observedAt,
          },
        ],
      };
    } catch (error) {
      if (isDnsNotFoundError(error)) {
        return {
          checkType: this.checkType,
          category: 'SECURITY',
          logicalStatus: 'WARNING',
          severity: 'LOW',
          observedValue: null,
          expectedCondition: 'CAA record(s) restricting certificate issuance',
          evidence: { records: [] },
          source: 'dns-caa',
          observedAt,
          explanation: 'No CAA records exist for this domain.',
          recommendationCode: 'ADD_CAA_RECORDS',
          errorReason: null,
          checkerVersion: DOMAIN_CHECKER_VERSION,
          dnsRecords: [],
        };
      }

      const reason = getDnsErrorMessage(error);
      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: 'ERROR',
        severity: 'LOW',
        observedValue: null,
        expectedCondition: 'CAA record lookup completes',
        evidence: { error: reason },
        source: 'dns-caa',
        observedAt,
        explanation: 'CAA DNS lookup failed due to a resolver error.',
        recommendationCode: null,
        errorReason: reason,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [],
      };
    }
  }

  private async resolveCaaWithInheritance(
    domain: string,
    depth = 0,
  ): Promise<{
    records: Awaited<ReturnType<DnsResolver['resolveCaa']>>;
    inheritedFrom: string | null;
  }> {
    try {
      const records = await this.dnsResolver.resolveCaa(domain);
      if (records.length > 0) {
        return {
          records,
          inheritedFrom: depth > 0 ? domain : null,
        };
      }
    } catch (error) {
      if (!isDnsNotFoundError(error)) {
        throw error;
      }
    }

    const registrable = registrableDomain(domain);
    if (!registrable) {
      return { records: [], inheritedFrom: null };
    }
    const above = labelsAbove(domain);
    if (above === null || depth >= above) {
      return { records: [], inheritedFrom: null };
    }

    const parent = domain.split('.').slice(1).join('.');
    return this.resolveCaaWithInheritance(parent, depth + 1);
  }
}
