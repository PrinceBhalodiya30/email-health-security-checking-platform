import { Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../../infrastructure/dns/dns-resolver.interface';
import { DomainChecker } from '../../domain/checker.interface';
import {
  CheckerContext,
  CheckerResult,
  FindingSeverity,
  LogicalCheckStatus,
} from '../../domain/scanner.types';
import {
  MxStartTlsHostResult,
  MxStartTlsSummary,
  probeMxStartTls,
  summariseMxProbes,
} from '../probes/mx-starttls.probe';
import {
  probeWebsiteHttps,
  WebsiteHttpsProbeResult,
} from '../probes/website-https.probe';
import { DOMAIN_CHECKER_VERSION } from './checker.constants';

/** Never probe more than this many mail servers (lowest preference first). */
const MAX_MX_HOSTS_PROBED = 3;

export type TlsProbeOverrides = {
  website?: (domain: string) => Promise<WebsiteHttpsProbeResult>;
  mxHost?: (host: string) => Promise<MxStartTlsHostResult>;
};

/**
 * TLS_CERTIFICATE covers the two TLS surfaces a seller depends on:
 *  - the website (certificate trust and expiry, HTTP→HTTPS redirect, HSTS)
 *  - the mail servers named in MX (STARTTLS on port 25, negotiated TLS version,
 *    certificate)
 * The persisted check type is unchanged (no schema change). Per-surface results
 * live in `evidence.website` and `evidence.mailServers`. A mail-server probe that
 * is blocked is reported as SKIPPED and never lowers the check status.
 */
@Injectable()
export class TlsCertificateChecker implements DomainChecker {
  readonly checkType = 'TLS_CERTIFICATE' as const;

  constructor(
    @Optional()
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver?: DnsResolver,
    @Optional() private readonly configService?: ConfigService,
  ) {}

  /** Test seam: replaces the network probes with controlled fixtures. */
  overrides: TlsProbeOverrides = {};

  async execute(context: CheckerContext): Promise<CheckerResult> {
    const observedAt = new Date();
    const [website, mail] = await Promise.all([
      this.runWebsiteProbe(context.domain),
      this.runMailProbes(context.domain),
    ]);

    const cert = website.certificate;
    const problems: Array<{
      status: 'WARNING' | 'FAIL';
      severity: FindingSeverity;
      code: string;
      text: string;
    }> = [];

    if (cert.status === 'FAIL') {
      const expired = cert.daysRemaining !== null && cert.daysRemaining < 0;
      problems.push({
        status: 'FAIL',
        severity: expired ? 'CRITICAL' : 'HIGH',
        code: expired ? 'RENEW_TLS_CERTIFICATE' : 'FIX_TLS_CERTIFICATE',
        text: expired
          ? 'The HTTPS certificate has expired.'
          : `The HTTPS certificate is not currently valid or trusted: ${cert.authorizationError ?? 'validity check failed'}.`,
      });
    } else if (cert.status === 'WARNING') {
      problems.push({
        status: 'WARNING',
        severity: (cert.daysRemaining ?? 30) <= 7 ? 'HIGH' : 'MEDIUM',
        code: 'RENEW_TLS_CERTIFICATE',
        text: `The HTTPS certificate expires in ${cert.daysRemaining} day(s).`,
      });
    }
    if (website.redirect.status === 'WARNING') {
      problems.push({
        status: 'WARNING',
        severity: 'MEDIUM',
        code: 'ENABLE_HTTPS_REDIRECT',
        text: website.redirect.detail,
      });
    }
    if (mail.overall === 'FAIL' || mail.overall === 'WARNING') {
      problems.push({
        status: 'WARNING',
        severity: mail.overall === 'FAIL' ? 'HIGH' : 'MEDIUM',
        code: 'FIX_MX_STARTTLS',
        text: mail.hosts
          .filter((h) => h.status === 'FAIL' || h.status === 'WARNING')
          .map((h) => `${h.host}: ${h.detail}`)
          .join(' '),
      });
    }
    if (website.hsts.status === 'WARNING') {
      problems.push({
        status: 'WARNING',
        severity: 'LOW',
        code: 'ENABLE_HSTS',
        text: website.hsts.detail,
      });
    }

    const websiteAssessed =
      cert.status !== 'NOT_ASSESSED' ||
      website.redirect.status !== 'NOT_ASSESSED' ||
      website.hsts.status !== 'NOT_ASSESSED';
    const mailAssessed = mail.overall !== 'SKIPPED';

    const evidence: Record<string, unknown> = {
      // Fields consumed by monitoring and the report: certificate expiry.
      validFrom: cert.validFrom,
      validTo: cert.validTo,
      expiresAt: cert.validTo,
      daysRemaining: cert.daysRemaining,
      subject: cert.subject,
      authorizationError: cert.authorizationError,
      selfSigned: cert.selfSigned,
      website: {
        host: website.host,
        reachable: website.reachable,
        certificate: cert,
        httpToHttpsRedirect: website.redirect,
        hsts: website.hsts,
      },
      mailServers: {
        overall: mail.overall,
        probedHostCount: mail.probedHostCount,
        note: mail.note,
        hosts: mail.hosts,
      },
    };

    if (!websiteAssessed && !mailAssessed) {
      return {
        checkType: this.checkType,
        category: 'SECURITY',
        logicalStatus: 'NOT_ASSESSED',
        severity: 'LOW',
        observedValue: null,
        expectedCondition: 'HTTPS certificate connection completes',
        evidence: {
          ...evidence,
          unavailable: true,
          reason: cert.detail,
        },
        source: 'https-tls',
        observedAt,
        explanation:
          'TLS could not be assessed: the website connection was unavailable and no mail server could be probed.',
        recommendationCode: null,
        errorReason: cert.detail,
        checkerVersion: DOMAIN_CHECKER_VERSION,
        dnsRecords: [],
      };
    }

    const statusRank = { PASS: 0, WARNING: 1, FAIL: 2 } as const;
    const worst = problems.reduce<'PASS' | 'WARNING' | 'FAIL'>(
      (acc, p) => (statusRank[p.status] > statusRank[acc] ? p.status : acc),
      'PASS',
    );
    const severityRank: Record<FindingSeverity, number> = {
      LOW: 0,
      MEDIUM: 1,
      HIGH: 2,
      CRITICAL: 3,
    };
    const topSeverity = problems.reduce<FindingSeverity>(
      (acc, p) =>
        severityRank[p.severity] > severityRank[acc] ? p.severity : acc,
      'LOW',
    );

    const assessedParts = [
      websiteAssessed ? 'website certificate, HTTPS redirect and HSTS' : null,
      mailAssessed ? 'mail-server STARTTLS' : null,
    ].filter((part): part is string => part !== null);
    const skippedMailHosts = mail.hosts.filter(
      (h) => h.status === 'SKIPPED',
    ).length;
    // Website sub-checks that could not be assessed (for example a redirect check
    // answered with 403 by a WAF) must be listed too, not only a wholly dead site.
    const websiteNotAssessed = websiteAssessed
      ? [
          cert.status === 'NOT_ASSESSED' ? 'website certificate' : null,
          website.redirect.status === 'NOT_ASSESSED'
            ? 'HTTP-to-HTTPS redirect'
            : null,
          website.hsts.status === 'NOT_ASSESSED' ? 'HSTS' : null,
        ].filter((part): part is string => part !== null)
      : [];
    const skippedParts = [
      websiteAssessed ? null : 'website HTTPS (unreachable)',
      ...websiteNotAssessed.map((part) => `${part} (not assessed)`),
      mailAssessed
        ? skippedMailHosts > 0
          ? `mail-server STARTTLS for ${skippedMailHosts} of ${mail.hosts.length} mail server(s) (skipped)`
          : null
        : 'mail-server STARTTLS (skipped)',
    ].filter((part): part is string => part !== null);

    const explanation =
      problems.length > 0
        ? problems.map((p) => p.text).join(' ')
        : `No problems found in the assessed TLS checks (${assessedParts.join(' and ')}).`;

    return {
      checkType: this.checkType,
      category: 'SECURITY',
      logicalStatus: worst as LogicalCheckStatus,
      severity: topSeverity,
      observedValue: cert.validTo,
      expectedCondition:
        'Trusted website certificate with expiry > 30 days, HTTP redirects to HTTPS, HSTS enabled, and mail servers offering STARTTLS with TLS 1.2+',
      evidence: {
        ...evidence,
        assessedParts,
        skippedParts,
        // FULL only when every part was assessed; PASS with PARTIAL coverage means
        // "nothing assessed was wrong", never "everything was verified".
        coverage: skippedParts.length === 0 ? 'FULL' : 'PARTIAL',
      },
      source: 'https-tls',
      observedAt,
      explanation:
        skippedParts.length > 0 && problems.length === 0
          ? `${explanation} Not assessed: ${skippedParts.join(', ')}.`
          : explanation,
      recommendationCode: problems[0]?.code ?? null,
      errorReason: null,
      checkerVersion: DOMAIN_CHECKER_VERSION,
      dnsRecords: [],
    };
  }

  private async runWebsiteProbe(
    domain: string,
  ): Promise<WebsiteHttpsProbeResult> {
    try {
      return await (this.overrides.website ?? probeWebsiteHttps)(domain);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'probe failed';
      return {
        host: null,
        reachable: false,
        certificate: {
          status: 'NOT_ASSESSED',
          detail: `The website HTTPS certificate could not be assessed (${reason}).`,
          subject: null,
          issuer: null,
          validFrom: null,
          validTo: null,
          daysRemaining: null,
          trusted: null,
          authorizationError: null,
          selfSigned: false,
          tlsVersion: null,
        },
        redirect: {
          status: 'NOT_ASSESSED',
          detail: 'Redirect not assessed.',
          httpStatus: null,
          location: null,
          permanent: null,
        },
        hsts: {
          status: 'NOT_ASSESSED',
          detail: 'HSTS not assessed.',
          present: null,
          maxAgeSeconds: null,
          includeSubDomains: null,
          preload: null,
          header: null,
        },
      };
    }
  }

  private async runMailProbes(domain: string): Promise<MxStartTlsSummary> {
    const enabledRaw = this.configService?.get<string | boolean>(
      'SCAN_MX_STARTTLS_ENABLED',
      true,
    );
    if (enabledRaw === false || String(enabledRaw).toLowerCase() === 'false') {
      return {
        ...summariseMxProbes([]),
        note: 'Mail-server TLS probing is disabled by the operator.',
      };
    }
    if (!this.dnsResolver) {
      return {
        ...summariseMxProbes([]),
        note: 'Mail-server TLS was not assessed: no DNS resolver is available.',
      };
    }

    let hosts: string[];
    try {
      const records = await this.dnsResolver.resolveMx(domain);
      hosts = [...records]
        .sort((a, b) => a.priority - b.priority)
        .map((r) => r.exchange.trim().replace(/\.$/, '').toLowerCase())
        .filter((host) => host.length > 0 && host !== '.')
        .filter((host, index, all) => all.indexOf(host) === index)
        .slice(0, MAX_MX_HOSTS_PROBED);
    } catch {
      return {
        ...summariseMxProbes([]),
        note: 'Mail-server TLS was not assessed: the domain has no resolvable MX records.',
      };
    }
    if (hosts.length === 0) {
      return {
        ...summariseMxProbes([]),
        note: 'The domain publishes no mail servers to probe (null MX or none).',
      };
    }

    const ehloHostname = this.configService?.get<string>(
      'SCAN_MX_PROBE_EHLO_HOSTNAME',
      'domainpulse-scanner.local',
    );
    const probe =
      this.overrides.mxHost ??
      ((host: string) => probeMxStartTls(host, { ehloHostname }));
    const results = await Promise.all(
      hosts.map((host) =>
        probe(host).catch((error): MxStartTlsHostResult => ({
          host,
          status: 'SKIPPED',
          detail: `Skipped: ${error instanceof Error ? error.message : 'probe error'}`,
          skippedReason: error instanceof Error ? error.message : 'probe error',
          startTlsOffered: null,
          tlsVersion: null,
          cipher: null,
          certificate: null,
        })),
      ),
    );
    return summariseMxProbes(results);
  }
}
