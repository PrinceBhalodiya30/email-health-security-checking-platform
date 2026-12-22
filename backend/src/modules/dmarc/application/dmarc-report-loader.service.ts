import { Inject, Injectable } from '@nestjs/common';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import {
  STORAGE_PORT,
  StoragePort,
} from '../../../infrastructure/storage/storage.port';
import {
  MAX_PTR_LOOKUPS_PER_IMPORT,
  PTR_TIMEOUT_MS,
} from '../domain/dmarc.constants';
import { isPrivateOrReservedIp } from '../domain/ip-safety';
import { recordMatchesDomain } from '../domain/dmarc-upload';
import {
  DmarcReportParserService,
  UnsafeDmarcReportError,
} from './dmarc-report-parser.service';

/** Reads a stored raw report, parses it safely and enriches it; shared by first-time processing and reprocessing. */
@Injectable()
export class DmarcReportLoaderService {
  constructor(
    private readonly parser: DmarcReportParserService,
    @Inject(STORAGE_PORT)
    private readonly storage: StoragePort,
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
  ) {}

  /** Reads the stored raw report, parses it safely and checks it belongs to the managed domain. */
  async loadParsedReport(
    importRow: { original_name: string; storage_key: string },
    domainName: string,
  ) {
    const raw = await this.storage.getObject(importRow.storage_key);
    if (!raw)
      throw new UnsafeDmarcReportError('Stored report content is unavailable.');

    const extracted = await this.parser.extractXmlBuffer(
      raw,
      importRow.original_name,
    );
    const parsed = this.parser.parseXml(extracted.xmlBuffer);

    const allMatchDomain =
      recordMatchesDomain(parsed.headerFromDomain, domainName) &&
      parsed.records.every((record) =>
        recordMatchesDomain(record.headerFrom, domainName),
      );
    if (!allMatchDomain) {
      throw new UnsafeDmarcReportError(
        'The report contains records for a domain that does not match this managed domain.',
      );
    }
    return parsed;
  }

  /**
   * Best-effort reverse DNS for report source IPs. Private and reserved
   * addresses are never looked up (SSRF guard), lookups are capped per import
   * and each is time-boxed.
   */
  async lookupReverseDns(
    sourceIps: string[],
  ): Promise<Map<string, string | null>> {
    const result = new Map<string, string | null>();
    if (!this.dnsResolver.resolvePtr) return result;

    const uniquePublicIps = [...new Set(sourceIps)]
      .filter((ip) => !isPrivateOrReservedIp(ip))
      .slice(0, MAX_PTR_LOOKUPS_PER_IMPORT);

    await Promise.all(
      uniquePublicIps.map(async (ip) => {
        try {
          const ptrs = await this.dnsResolver.resolvePtr!(ip, PTR_TIMEOUT_MS);
          result.set(ip, ptrs[0]?.replace(/\.$/, '').toLowerCase() ?? null);
        } catch {
          result.set(ip, null);
        }
      }),
    );

    return result;
  }
}
