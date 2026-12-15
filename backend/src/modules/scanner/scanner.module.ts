import { RateLimitModule } from '../../infrastructure/rate-limit/rate-limit.module';
import { Module } from '@nestjs/common';
import { FindingGeneratorService } from './application/finding-generator.service';
import { ScanOrchestratorService } from './application/scan-orchestrator.service';
import { ScoringService } from './application/scoring.service';
import { ScanRecheckService } from './application/scan-recheck.service';
import { SenderComplianceService } from './application/sender-compliance.service';
import { BLOCKLIST_PROVIDER } from './domain/blocklist-provider.interface';
import { DomainChecker, SCANNER_CHECKERS } from './domain/checker.interface';
import { DNSSEC_PROVIDER } from './domain/dnssec-provider.interface';
import { RDAP_PROVIDER } from './domain/rdap-provider.interface';
import { SCANNER_REPOSITORY } from './domain/scanner-repository.port';
import { BimiChecker } from './infrastructure/checkers/bimi.checker';
import { BlocklistsChecker } from './infrastructure/checkers/blocklists.checker';
import { CaaChecker } from './infrastructure/checkers/caa.checker';
import { DanglingDnsChecker } from './infrastructure/checkers/dangling-dns.checker';
import { DkimChecker } from './infrastructure/checkers/dkim.checker';
import { DmarcChecker } from './infrastructure/checkers/dmarc.checker';
import { DnssecChecker } from './infrastructure/checkers/dnssec.checker';
import { DomainExpiryChecker } from './infrastructure/checkers/domain-expiry.checker';
import { LookalikeDomainsChecker } from './infrastructure/checkers/lookalike-domains.checker';
import { MtaStsChecker } from './infrastructure/checkers/mta-sts.checker';
import { MxChecker } from './infrastructure/checkers/mx.checker';
import { SpfChecker } from './infrastructure/checkers/spf.checker';
import { TlsRptChecker } from './infrastructure/checkers/tls-rpt.checker';
import { TlsCertificateChecker } from './infrastructure/checkers/tls-certificate.checker';
import { PrismaScannerRepository } from './infrastructure/prisma-scanner.repository';
import { ConfigurableBlocklistProvider } from './infrastructure/providers/configurable-blocklist.provider';
import { DnsOverHttpsDnssecAdapter } from './infrastructure/providers/dns-over-https-dnssec.adapter';
import { HttpRdapProvider } from './infrastructure/providers/http-rdap.provider';

const CHECKER_CLASSES = [
  MxChecker,
  SpfChecker,
  DkimChecker,
  DmarcChecker,
  MtaStsChecker,
  TlsRptChecker,
  TlsCertificateChecker,
  DnssecChecker,
  CaaChecker,
  BlocklistsChecker,
  LookalikeDomainsChecker,
  DanglingDnsChecker,
  DomainExpiryChecker,
  BimiChecker,
];

@Module({
  imports: [RateLimitModule],
  providers: [
    ...CHECKER_CLASSES,
    {
      provide: SCANNER_CHECKERS,
      useFactory: (...checkers: DomainChecker[]) => checkers,
      inject: CHECKER_CLASSES,
    },
    {
      provide: RDAP_PROVIDER,
      useClass: HttpRdapProvider,
    },
    {
      provide: BLOCKLIST_PROVIDER,
      useClass: ConfigurableBlocklistProvider,
    },
    {
      provide: DNSSEC_PROVIDER,
      useClass: DnsOverHttpsDnssecAdapter,
    },
    {
      provide: SCANNER_REPOSITORY,
      useClass: PrismaScannerRepository,
    },
    ScoringService,
    FindingGeneratorService,
    ScanOrchestratorService,
    SenderComplianceService,
    ScanRecheckService,
  ],
  exports: [
    ScanOrchestratorService,
    ScoringService,
    SenderComplianceService,
    ScanRecheckService,
    DkimChecker,
    SpfChecker,
    SCANNER_CHECKERS,
  ],
})
export class ScannerModule {}
