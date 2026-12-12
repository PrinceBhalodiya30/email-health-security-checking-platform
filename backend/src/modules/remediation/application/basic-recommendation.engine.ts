import { Injectable } from '@nestjs/common';
import {
  BasicRecommendation,
  BasicRecommendationCheckInput,
  BasicRecommendationFindingInput,
} from '../domain/basic-recommendation.types';

interface RecommendationTemplate {
  title: string;
  severity: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  suggestedAction: string;
  expectedBenefit: string;
  limitationsOrPrerequisites: string;
}

const CHECK_RECOMMENDATION_RULES: Record<string, RecommendationTemplate> = {
  MX: {
    title: 'Publish or add redundant MX records',
    severity: 'HIGH',
    suggestedAction:
      'Ensure at least one valid MX record points to your active mail provider (and add a backup MX if supported by your provider). Never remove existing MX records without verifying mail routing.',
    expectedBenefit:
      'Prevents inbound email delivery failures and improves mail routing resilience.',
    limitationsOrPrerequisites:
      'MX existence confirms routing configuration only, not inbox placement.',
  },
  SPF: {
    title: 'Review and strengthen your SPF TXT record',
    severity: 'HIGH',
    suggestedAction:
      'Publish a single v=spf1 TXT record at the apex domain that accounts for all legitimate sending services, stays within the 10-DNS-lookup limit (RFC 7208), and ends with ~all or -all. Do not blindly replace an existing SPF record or remove active senders.',
    expectedBenefit:
      'Reduces unauthorized spoofing and helps receiving servers authenticate legitimate senders.',
    limitationsOrPrerequisites:
      'Requires an inventory of every legitimate third-party sender (e.g., store platform, CRM, transactional mailer) before tightening to -all.',
  },
  DKIM: {
    title: 'Verify DKIM signing and DNS public key publication',
    severity: 'MEDIUM',
    suggestedAction:
      'Confirm in your mail provider admin console that outbound DKIM signing is enabled and that the exact selector TXT record containing a non-empty public key (p=...) is published in DNS. Never invent or reuse private keys.',
    expectedBenefit:
      'Cryptographically signs outgoing emails so receivers can verify message integrity and sender identity.',
    limitationsOrPrerequisites:
      'DNS publication and mail-server signing are separate steps; both must be active for DKIM to pass.',
  },
  DMARC: {
    title: 'Publish and safely phase in a DMARC policy',
    severity: 'HIGH',
    suggestedAction:
      'Publish a _dmarc TXT record starting with p=none and a valid rua= aggregate reporting address. Only move to p=quarantine and eventually p=reject after reviewing aggregate reports and confirming all legitimate senders pass SPF or DKIM alignment.',
    expectedBenefit:
      'Gives visibility into who sends mail as your domain and blocks unauthorized domain spoofing once enforced.',
    limitationsOrPrerequisites:
      'Jumping directly to p=reject without reviewing legitimate senders can block valid order confirmations and transactional emails.',
  },
  MTA_STS: {
    title: 'Configure MTA-STS DNS record and HTTPS policy',
    severity: 'LOW',
    suggestedAction:
      'Publish a _mta-sts TXT record (v=STSv1) and serve a valid HTTPS policy file at https://mta-sts.<domain>/.well-known/mta-sts.txt listing your MX hostnames, mode (testing first, then enforce), and max_age.',
    expectedBenefit:
      'Enforces TLS encryption for inbound SMTP connections and protects against downgrade attacks.',
    limitationsOrPrerequisites:
      'Requires an HTTPS endpoint with a valid TLS certificate for mta-sts.<domain> and accurate MX host patterns.',
  },
  TLS_RPT: {
    title: 'Publish a TLS-RPT reporting record',
    severity: 'LOW',
    suggestedAction:
      'Publish a _smtp._tls TXT record with v=TLSRPTv1 and a valid rua= mailto: or https:// reporting URI.',
    expectedBenefit:
      'Enables receiving TLS connectivity failure reports from external mail servers.',
    limitationsOrPrerequisites:
      'Record presence enables reporting requests only; ensure the target mailbox or endpoint accepts JSON TLS-RPT reports.',
  },
  CAA: {
    title: 'Publish CAA records to restrict certificate issuance',
    severity: 'LOW',
    suggestedAction:
      'Publish CAA DNS records authorizing only the Certificate Authorities you use (for example, 0 issue "letsencrypt.org").',
    expectedBenefit:
      'Limits which Certificate Authorities can issue TLS certificates for your domain.',
    limitationsOrPrerequisites:
      'Verify all CAs used by your hosting, CDN, and mail subdomains before publishing CAA records.',
  },
  DNSSEC: {
    title: 'Enable DNSSEC signing at your DNS provider',
    severity: 'LOW',
    suggestedAction:
      'Enable DNSSEC at your DNS host and ensure the DS record is published with your domain registrar.',
    expectedBenefit:
      'Protects DNS responses (including MX, SPF, and DMARC) from cache poisoning and spoofing.',
    limitationsOrPrerequisites:
      'Both your authoritative DNS host and domain registrar must support DNSSEC.',
  },
  LOOKALIKE_DOMAINS: {
    title: 'Monitor active lookalike domain signals',
    severity: 'LOW',
    suggestedAction:
      'Review the detected active typo/homoglyph variants and monitor for brand impersonation or phishing infrastructure.',
    expectedBenefit: 'Helps detect potential brand impersonation early.',
    limitationsOrPrerequisites:
      'Active DNS on a similar domain does not prove malicious intent; confirm ownership before taking action.',
  },
  FORGOTTEN_SERVICES: {
    title: 'Remove suspected dangling CNAME records',
    severity: 'HIGH',
    suggestedAction:
      'Inspect subdomains whose CNAME targets resolve to NXDOMAIN and remove unused DNS records or re-provision the target service.',
    expectedBenefit: 'Reduces subdomain takeover risk.',
    limitationsOrPrerequisites:
      'Verify no active service depends on the subdomain before deleting the CNAME.',
  },
  BLOCKLISTS: {
    title: 'Investigate mail-host IP blocklist listings',
    severity: 'CRITICAL',
    suggestedAction:
      'Review the listed IP and DNSBL provider, resolve any compromised account or spam source, and request delisting per the provider process.',
    expectedBenefit:
      'Restores inbox deliverability and prevents bounces from receiving mail servers.',
    limitationsOrPrerequisites:
      'Delisting requests will fail unless the underlying sending issue is resolved first.',
  },
  TLS_CERTIFICATE: {
    title: 'Fix website HTTPS and mail-server TLS',
    severity: 'MEDIUM',
    suggestedAction:
      'Review the website certificate, HTTP-to-HTTPS redirect, HSTS header and mail-server STARTTLS results in the evidence, then correct the issue shown.',
    expectedBenefit:
      'Keeps customers on a trusted HTTPS site and lets mail servers deliver your email encrypted.',
    limitationsOrPrerequisites:
      'These changes are made in your hosting, storefront platform or mail provider, not in DNS. Mail-server TLS results marked Skipped could not be assessed from our network and are not failures.',
  },
  DOMAIN_EXPIRY: {
    title: 'Renew domain registration and enable auto-renew',
    severity: 'HIGH',
    suggestedAction:
      'Renew the domain at your registrar immediately and enable registrar lock and auto-renewal.',
    expectedBenefit:
      'Prevents domain expiration outages across email and web services.',
    limitationsOrPrerequisites: 'Requires registrar account access.',
  },
};

const TLS_CODE_ACTIONS: Record<
  string,
  { title: string; suggestedAction: string }
> = {
  RENEW_TLS_CERTIFICATE: {
    title: 'Renew your website HTTPS certificate',
    suggestedAction:
      'Renew or replace the HTTPS certificate with your host or storefront platform (most platforms, including Shopify, renew automatically once the domain points to them) and confirm the new certificate is served for the domain and its www variant.',
  },
  FIX_TLS_CERTIFICATE: {
    title: 'Fix your website HTTPS certificate',
    suggestedAction:
      'The certificate is not trusted or does not match the domain. Install a certificate from a public authority that covers the domain name, including its full chain, with your host or storefront platform.',
  },
  ENABLE_HTTPS_REDIRECT: {
    title: 'Redirect HTTP visitors to HTTPS',
    suggestedAction:
      'Turn on "redirect HTTP to HTTPS" (a permanent 301) in your hosting or storefront settings so http:// links never serve the site unencrypted.',
  },
  ENABLE_HSTS: {
    title: 'Enable HSTS on your website',
    suggestedAction:
      'Send the header Strict-Transport-Security: max-age=31536000 from your HTTPS site once the HTTP-to-HTTPS redirect works. Add includeSubDomains only if every subdomain supports HTTPS.',
  },
  FIX_MX_STARTTLS: {
    title: 'Enable modern TLS (STARTTLS) on your mail servers',
    suggestedAction:
      'Ask your mail provider to enable STARTTLS with TLS 1.2 or newer and a valid certificate on the mail servers listed in your MX records. If you use a hosted provider such as Google Workspace or Microsoft 365 this is normally already on, so confirm with their support.',
  },
};

const MAIN_FIX_CHECKS = new Set<string>([
  'TLS_CERTIFICATE',
  'SPF',
  'DKIM',
  'DMARC',
  'MX',
  'DOMAIN_EXPIRY',
  'BLOCKLISTS',
  'FORGOTTEN_SERVICES',
]);

const OPTIONAL_EXTRA_CHECKS = new Set<string>([
  'MTA_STS',
  'TLS_RPT',
  'CAA',
  'DNSSEC',
]);

const SEVERITY_PRIORITY_ORDER: Record<string, number> = {
  CRITICAL: 1,
  HIGH: 2,
  MEDIUM: 3,
  LOW: 4,
};

const FIX_PRIORITY_ORDER: Record<string, number> = {
  SPF: 1,
  DKIM: 2,
  DMARC: 3,
  MX: 4,
  DOMAIN_EXPIRY: 5,
  TLS_CERTIFICATE: 5,
  BLOCKLISTS: 6,
  FORGOTTEN_SERVICES: 7,
  LOOKALIKE_DOMAINS: 8,
  MTA_STS: 9,
  TLS_RPT: 10,
  DNSSEC: 11,
  CAA: 12,
};

@Injectable()
export class BasicRecommendationEngine {
  generate(
    checks: BasicRecommendationCheckInput[],
    findings: BasicRecommendationFindingInput[] = [],
  ): BasicRecommendation[] {
    const recommendations: BasicRecommendation[] = [];
    const findingByCheck = new Map<string, BasicRecommendationFindingInput>();
    for (const f of findings) {
      if (f.checkType && !findingByCheck.has(f.checkType)) {
        findingByCheck.set(f.checkType, f);
      }
    }

    for (const check of checks) {
      const recommendation = this.buildRecommendation(check, findingByCheck);
      if (recommendation) {
        recommendations.push(recommendation);
      }
      const dmarcRuaTip = this.buildDmarcRuaOptionalTip(check);
      if (dmarcRuaTip) {
        recommendations.push(dmarcRuaTip);
      }
    }

    const mxFailed = checks.some(
      (c) => c.checkType === 'MX' && c.status === 'FAIL',
    );
    return this.sortRecommendations(recommendations, mxFailed);
  }

  private buildRecommendation(
    check: BasicRecommendationCheckInput,
    findingByCheck: Map<string, BasicRecommendationFindingInput>,
  ): BasicRecommendation | null {
    if (check.status !== 'WARN' && check.status !== 'FAIL') {
      return null;
    }
    if (check.checkType === 'BLOCKLISTS' && check.status === 'WARN') {
      return null;
    }
    const template = CHECK_RECOMMENDATION_RULES[check.checkType];
    if (!template) {
      return null;
    }

    const linkedFinding = findingByCheck.get(check.checkType);
    const customAction = this.customizeSafeAction(check, template);
    const severity = this.resolveSeverity(
      check.status,
      linkedFinding?.severity ?? template.severity,
    );

    return {
      title: customAction.title,
      affectedCheck: check.checkType,
      reason:
        check.summary ??
        linkedFinding?.detail ??
        `${check.checkType} check returned ${check.status}.`,
      observedEvidence: check.observedValue,
      severity,
      suggestedAction: customAction.suggestedAction,
      expectedBenefit: template.expectedBenefit,
      limitationsOrPrerequisites: customAction.limitationsOrPrerequisites,
      assessmentRequired: false,
    };
  }

  private buildDmarcRuaOptionalTip(
    check: BasicRecommendationCheckInput,
  ): BasicRecommendation | null {
    if (check.checkType !== 'DMARC') {
      return null;
    }
    if (check.status !== 'PASS' && check.status !== 'WARN') {
      return null;
    }
    const tags =
      check.evidence &&
      typeof check.evidence.tags === 'object' &&
      check.evidence.tags !== null
        ? (check.evidence.tags as Record<string, unknown>)
        : null;
    const hasRua = typeof tags?.rua === 'string' && tags.rua.trim().length > 0;
    const needsRuaTip =
      check.recommendationCode === 'ADD_DMARC_RUA' ||
      (tags !== null && !hasRua);

    if (!needsRuaTip) {
      return null;
    }

    return {
      title: 'Add a DMARC reporting address (optional)',
      affectedCheck: 'DMARC',
      reason:
        'Without a reporting address (rua=), you will not receive reports showing who is sending email as your domain.',
      observedEvidence: check.observedValue,
      severity: 'LOW',
      suggestedAction:
        'Add rua=mailto:dmarc@yourdomain.com to your _dmarc TXT record if you want reports about who is sending email as your domain. Adding one is optional.',
      expectedBenefit:
        'Lets inbox providers send you reports about who is sending email using your domain.',
      limitationsOrPrerequisites:
        'Optional — your DMARC protection still works without a reporting address.',
      assessmentRequired: false,
    };
  }

  private sortRecommendations(
    recommendations: BasicRecommendation[],
    mxFailed: boolean,
  ): BasicRecommendation[] {
    return recommendations.sort((a, b) => {
      const severityDiff =
        (SEVERITY_PRIORITY_ORDER[a.severity] ?? 99) -
        (SEVERITY_PRIORITY_ORDER[b.severity] ?? 99);
      if (severityDiff !== 0) {
        return severityDiff;
      }
      const priorityA =
        mxFailed && a.affectedCheck === 'MX'
          ? 0
          : (FIX_PRIORITY_ORDER[a.affectedCheck] ?? 99);
      const priorityB =
        mxFailed && b.affectedCheck === 'MX'
          ? 0
          : (FIX_PRIORITY_ORDER[b.affectedCheck] ?? 99);
      return priorityA - priorityB;
    });
  }

  generateSplit(
    checks: BasicRecommendationCheckInput[],
    findings: BasicRecommendationFindingInput[] = [],
  ): {
    mainFixes: BasicRecommendation[];
    optionalExtras: BasicRecommendation[];
  } {
    const all = this.generate(checks, findings);
    const isDmarcRuaTip = (r: BasicRecommendation) =>
      r.affectedCheck === 'DMARC' &&
      r.title === 'Add a DMARC reporting address (optional)';
    return {
      mainFixes: all.filter(
        (r) => MAIN_FIX_CHECKS.has(r.affectedCheck) && !isDmarcRuaTip(r),
      ),
      optionalExtras: all.filter(
        (r) => OPTIONAL_EXTRA_CHECKS.has(r.affectedCheck) || isDmarcRuaTip(r),
      ),
    };
  }

  private customizeSafeAction(
    check: BasicRecommendationCheckInput,
    template: RecommendationTemplate,
  ): {
    title: string;
    suggestedAction: string;
    limitationsOrPrerequisites: string;
  } {
    if (
      check.checkType === 'SPF' &&
      check.recommendationCode === 'MERGE_SPF_RECORDS'
    ) {
      return {
        title: 'Merge multiple SPF TXT records into a single record',
        suggestedAction:
          'Multiple v=spf1 records were observed (RFC 7208 PermError). Combine all authorized mechanisms from every legitimate sending service into one v=spf1 record rather than deleting one blindly. Keep total DNS lookups <= 10.',
        limitationsOrPrerequisites:
          'Removing an existing include: mechanism without checking which service uses it can break legitimate email delivery.',
      };
    }

    if (check.checkType === 'TLS_CERTIFICATE') {
      const tls = TLS_CODE_ACTIONS[check.recommendationCode ?? ''];
      if (tls) {
        return {
          ...tls,
          limitationsOrPrerequisites: template.limitationsOrPrerequisites,
        };
      }
    }

    if (
      check.checkType === 'DMARC' &&
      check.recommendationCode === 'RAISE_DMARC_PCT'
    ) {
      return {
        title: 'Raise your DMARC pct to 100',
        suggestedAction:
          'Your DMARC policy is enforcing, but the pct= tag applies it to only part of your mail, so the rest of any spoofed mail is treated as p=none. If your aggregate (rua) reports are clean, raise pct gradually (for example 25, 50, 100) or remove the pct tag, which defaults to 100.',
        limitationsOrPrerequisites:
          'Raise pct in stages and check your aggregate reports between steps so legitimate senders are not quarantined or rejected.',
      };
    }

    if (
      check.checkType === 'DMARC' &&
      check.observedValue?.includes('p=none')
    ) {
      return {
        title: 'Review DMARC reports before moving beyond p=none',
        suggestedAction:
          'Your DMARC record is currently in monitoring mode (p=none). Review aggregate (rua) reports to verify all legitimate senders pass SPF/DKIM alignment, then stage to p=quarantine before p=reject.',
        limitationsOrPrerequisites: template.limitationsOrPrerequisites,
      };
    }

    return {
      title: template.title,
      suggestedAction: template.suggestedAction,
      limitationsOrPrerequisites: template.limitationsOrPrerequisites,
    };
  }

  private resolveSeverity(
    checkStatus: string,
    candidate: string,
  ): 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL' {
    if (
      candidate === 'CRITICAL' ||
      candidate === 'HIGH' ||
      candidate === 'MEDIUM' ||
      candidate === 'LOW'
    ) {
      return candidate;
    }
    return checkStatus === 'FAIL' ? 'HIGH' : 'MEDIUM';
  }
}
