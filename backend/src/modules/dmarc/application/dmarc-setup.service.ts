import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { registrableDomain } from '../../../common/domain/registrable-domain';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import {
  buildVerificationInstructions,
  DNS_PROVIDER_OPTIONS,
  getProviderLabel,
  isDnsProviderId,
} from '../../remediation/application/dns-provider-guides';
import { isDnsNotFoundError } from '../../scanner/infrastructure/checkers/checker.constants';
import { evaluateDmarcLiveStatus } from '../domain/dmarc-live-status';
import { buildReplacementDmarcRecord } from '../domain/dmarc-record-tags';
import { validateDmarcRecordStrict } from '../domain/dmarc-record-validation';
import { DmarcDomainRepository } from '../infrastructure/dmarc-domain.repository';
import { DmarcImportRepository } from '../infrastructure/dmarc-import.repository';
import { DmarcReportingAddressRepository } from '../infrastructure/dmarc-reporting-address.repository';
import { DmarcAccessService } from './dmarc-access.service';
import { DmarcSettings } from './dmarc-settings';

/** Guided DMARC setup: the reporting address, the record to publish, and whether it is live yet. */
@Injectable()
export class DmarcSetupService {
  constructor(
    private readonly domains: DmarcDomainRepository,
    private readonly imports: DmarcImportRepository,
    private readonly reportingAddresses: DmarcReportingAddressRepository,
    private readonly access: DmarcAccessService,
    private readonly settings: DmarcSettings,
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
  ) {}

  async getReportingAddress(
    domainId: string,
    userId: string,
    requireWrite = false,
  ) {
    const domain = await this.access.assertDomain(
      domainId,
      userId,
      requireWrite,
    );
    const inboundDomain = this.settings.inboundDomain();
    if (!inboundDomain) {
      return {
        inboundConfigured: false,
        reportingAddress: null,
        localPart: null,
        domain: domain.name,
        instructions:
          'Automatic inbound DMARC email receiving is not configured in this environment. Upload XML, GZIP, ZIP, or EML aggregate reports manually below.',
      };
    }

    let address = await this.reportingAddresses.findByDomain(domainId);
    if (!requireWrite && !address) {
      return {
        inboundConfigured: true,
        reportingAddress: null,
        localPart: null,
        domain: domain.name,
        instructions:
          'Automatic inbound receiving is configured, but no reporting address has been generated. A workspace operator must generate the reporting address.',
      };
    }
    // Shared providers (e.g. Postmark) give one mailbox hash for the whole
    // server; per-domain routing is then done with a "+token" sub-address.
    const prefix = this.settings.inboundAddressPrefix();
    const prefixPart = prefix ? `${prefix}+` : '';
    const buildAddress = (token: string) =>
      `${prefixPart}${token}@${inboundDomain}`;
    if (
      requireWrite &&
      address?.reporting_address !== buildAddress(address?.local_part ?? '')
    ) {
      const localPart =
        address?.local_part ?? `dmarc-${randomBytes(9).toString('hex')}`;
      const reportingAddress = buildAddress(localPart);
      address = address
        ? await this.reportingAddresses.updateAddress(
            address.id,
            reportingAddress,
          )
        : await this.reportingAddresses.create({
            domainId,
            userId,
            localPart,
            reportingAddress,
          });
    }
    if (!address) {
      throw new BadRequestException(
        'The DMARC reporting address could not be resolved.',
      );
    }
    return {
      inboundConfigured: true,
      reportingAddress: address.reporting_address,
      localPart: address.local_part,
      domain: domain.name,
      instructions: `Add mailto:${address.reporting_address} to the rua= tag at _dmarc.${domain.name}. Preserve existing rua destinations and other DMARC tags.`,
    };
  }

  /**
   * Live "is it set up?" check for the guided setup. Reads public DNS right now and reports
   * a stable state code plus when the first and latest daily summaries arrived.
   */
  async getLiveStatus(domainId: string, userId: string) {
    const domain = await this.access.assertDomain(domainId, userId);
    const address = await this.reportingAddresses.findByDomain(domainId);
    const reportingAddress = address?.active ? address.reporting_address : null;
    let record: string | null = null;
    let lookupFailed = false;
    try {
      record = await this.fetchCurrentDmarcRecord(domain.name);
    } catch {
      lookupFailed = true;
    }
    const live = evaluateDmarcLiveStatus({
      record,
      reportingAddress,
      lookupFailed,
    });
    const reports = await this.imports.aggregateProcessed(domainId);
    return {
      domainId,
      state: live.state,
      currentPolicy: live.currentPolicy,
      includesReportingAddress: live.includesReportingAddress,
      reportingAddressExpected: reportingAddress !== null,
      reportsProcessed: reports._count._all,
      firstReportReceivedAt: reports._min.received_at?.toISOString() ?? null,
      lastReportReceivedAt: reports._max.received_at?.toISOString() ?? null,
      checkedAt: new Date().toISOString(),
    };
  }

  async getSetupHelper(
    domainId: string,
    userId: string,
    providerOverride?: string,
  ) {
    if (providerOverride !== undefined && !isDnsProviderId(providerOverride)) {
      throw new BadRequestException('Unknown DNS provider.');
    }
    const domain = await this.access.assertDomain(domainId, userId);
    // A GET must not write for read-only roles: only operators may generate
    // or refresh the reporting address; a VIEWER just sees the current state.
    const canWrite = await this.access
      .assertDomain(domainId, userId, true)
      .then(
        () => true,
        (error: unknown) => {
          if (error instanceof ForbiddenException) return false;
          throw error;
        },
      );
    // Generating an inbound reporting address only makes sense with continuous processing (Protect);
    // on Free, inbound reports are ignored, so do not create an address that would never be used.
    const mayGenerateAddress =
      canWrite && (await this.access.isContinuousDmarcEntitled(domainId));
    const address = await this.getReportingAddress(
      domainId,
      userId,
      mayGenerateAddress,
    );
    const currentRecord = await this.fetchCurrentDmarcRecord(domain.name);
    const targetRua = address.reportingAddress
      ? `mailto:${address.reportingAddress}`
      : null;

    let { newRecord, malformedRecord, warning } = buildReplacementDmarcRecord(
      currentRecord,
      targetRua,
    );
    let validation = validateDmarcRecordStrict(newRecord, targetRua);
    if (!validation.valid && currentRecord && !malformedRecord) {
      // The existing record passed the loose check but carries values we would
      // not republish (e.g. pct=abc). Offer a clean record instead.
      const fallback = buildReplacementDmarcRecord(null, targetRua);
      newRecord = fallback.newRecord;
      malformedRecord = true;
      warning = `Existing DMARC record has invalid values (${validation.errors.join(' ')}). Replaced with a clean record.`;
      validation = validateDmarcRecordStrict(newRecord, targetRua);
    }
    const authorization = await this.checkReportAuthorization(
      domain.name,
      address.reportingAddress,
    );

    const detection = await this.domains.detectDnsProvider(domain.id);
    const selected = providerOverride ?? detection.providerId;
    const host = `_dmarc.${domain.name}`;
    return {
      guidance: {
        detected: detection.providerId,
        detectedLabel: detection.label,
        detectionSource: detection.source,
        selected,
        selectedLabel: getProviderLabel(selected),
        options: DNS_PROVIDER_OPTIONS,
        steps: buildVerificationInstructions(selected, {
          host,
          domain: domain.name,
          replaceExisting: currentRecord !== null,
        }),
      },
      inboundConfigured: address.inboundConfigured,
      recordType: 'TXT',
      host,
      reportingAddress: address.reportingAddress,
      currentRecord,
      newRecord,
      malformedRecord,
      warning,
      validation,
      // The UI only enables "Copy" when the generated record is valid.
      copyAllowed: validation.valid,
      reportingAddressIncluded: targetRua !== null && validation.valid,
      externalReportAuthorization: authorization,
      instructions: address.inboundConfigured
        ? 'Publish the replacement TXT record with your DNS provider. Sendora does not publish DNS changes automatically.'
        : 'Automatic inbound DMARC receiving is not configured. Preserve or publish a valid DMARC record below and upload aggregate reports manually.',
    };
  }

  /**
   * RFC 7489 section 7.1: when rua points at a different domain, receivers
   * look for `<your-domain>._report._dmarc.<reporting-domain>` TXT "v=DMARC1"
   * before sending reports. The operator publishes it (a wildcard works); we
   * report whether it resolves so missing reports are explainable.
   */
  private async checkReportAuthorization(
    domainName: string,
    reportingAddress: string | null,
  ): Promise<{ required: boolean; verified: boolean | null }> {
    const reportingDomain = reportingAddress?.split('@')[1]?.toLowerCase();
    if (!reportingDomain) return { required: false, verified: null };
    const mine = registrableDomain(domainName);
    if (mine && mine === registrableDomain(reportingDomain)) {
      return { required: false, verified: null };
    }
    try {
      const rows = await this.dnsResolver.resolveTxt(
        `${domainName}._report._dmarc.${reportingDomain}`,
      );
      return {
        required: true,
        verified: rows.some((row) =>
          /^v\s*=\s*dmarc1/i.test(row.join('').trim()),
        ),
      };
    } catch (error) {
      return {
        required: true,
        verified: isDnsNotFoundError(error) ? false : null,
      };
    }
  }

  private async fetchCurrentDmarcRecord(
    domainName: string,
  ): Promise<string | null> {
    try {
      const rows = await this.dnsResolver.resolveTxt(`_dmarc.${domainName}`);
      return (
        rows
          .map((row) => row.join(''))
          .find((record) => /^v\s*=\s*dmarc1/i.test(record.trim())) ?? null
      );
    } catch (error) {
      if (!isDnsNotFoundError(error)) throw error;
      return null;
    }
  }
}
