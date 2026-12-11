import { Injectable } from '@nestjs/common';
import { SENDER_PLATFORMS } from '../domain/sender-platforms';

export type PlatformAuthStatus =
  'FULLY_SET_UP' | 'PARTLY_SET_UP' | 'NOT_AUTHENTICATED';

export interface DetectedPlatformAssessment {
  platform: string;
  evidence: string[];
  authStatus: PlatformAuthStatus;
  missingAuth: string | null;
  setupSteps: string;
}

export type SenderRuleStatus = 'PASS' | 'FAIL' | 'UNKNOWN' | 'PLATFORM_CHECK';

export interface SenderRuleChecklistItem {
  id: string;
  rule: string;
  status: SenderRuleStatus;
  statusLabel: string;
  detail: string;
  verifiableViaDns: boolean;
}

export interface SenderComplianceInputCheck {
  checkType: string;
  status: string;
  observedValue: string | null;
  evidenceSummary: Record<string, unknown> | null;
}

const PLATFORM_SETUP_STEPS: Record<string, string> = {
  Shopify:
    'In Shopify Admin → Settings → Notifications → Sender email, click "Authenticate your domain" and publish the 4 CNAME records Shopify provides in your DNS host.',
  Klaviyo:
    'In Klaviyo → Settings → Domains & Hosting → Branded Sending Domain, generate your custom sending domain DNS records (CNAMEs for DKIM & SPF) and publish them in your DNS host.',
  Mailchimp:
    'In Mailchimp → Website → Domains → Verify & Authenticate, publish the CNAME DKIM records (k2/k3._domainkey) in your DNS host and complete domain verification.',
  SendGrid:
    'In SendGrid → Settings → Sender Authentication → Authenticate Your Domain, publish the automated security CNAME records (s1/s2._domainkey and em*) in your DNS host.',
  'Google Workspace':
    'In Google Admin Console → Apps → Google Workspace → Gmail → Authenticate email, generate a 2048-bit DKIM key, publish the TXT record at google._domainkey, and click Start authentication.',
  'Microsoft 365':
    'In Microsoft 365 Defender → Email & collaboration → Policies → Threat policies → DKIM, enable DKIM signing and publish the selector1 and selector2 CNAME records in your DNS host.',
  Brevo:
    'In Brevo → Senders, Domains & Dedicated IPs → Domains → Add a domain, publish the Brevo DKIM TXT record and SPF include in your DNS host.',
  Postmark:
    'In Postmark → Sender Signatures → Add Domain, publish the generated DKIM TXT and Return-Path CNAME records in your DNS host.',
  'Amazon SES':
    'In AWS SES → Verified identities → Create identity (Domain), enable Easy DKIM and publish the 3 DKIM CNAME records in your DNS host.',
  Mailgun:
    'In Mailgun → Sending → Domains, publish the Mailgun SPF TXT and DKIM TXT records in your DNS host and click Verify DNS Settings.',
  HubSpot:
    'In HubSpot → Settings → Website → Domains & URLs → Connect a domain (Email Sending), publish the 2 DKIM CNAME records in your DNS host.',
  Zendesk:
    'In Zendesk Admin Center → Channels → Email → DKIM, enable custom DKIM signing and publish the zendesk1/zendesk2 CNAME records in your DNS host.',
};

/** Selector names used by more than one known platform. */
const AMBIGUOUS_SELECTORS: ReadonlySet<string> = (() => {
  const counts = new Map<string, number>();
  for (const platform of SENDER_PLATFORMS) {
    for (const sel of new Set(platform.selectors.map((x) => x.toLowerCase()))) {
      counts.set(sel, (counts.get(sel) ?? 0) + 1);
    }
  }
  return new Set(
    [...counts.entries()].filter(([, n]) => n > 1).map(([sel]) => sel),
  );
})();

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function extractFoundSelectors(
  dkimEvidence: Record<string, unknown> | null,
): Set<string> {
  const result = new Set<string>();
  const foundSelectors = dkimEvidence?.foundSelectors;
  if (Array.isArray(foundSelectors)) {
    for (const item of foundSelectors) {
      if (typeof item === 'string') {
        result.add(item.toLowerCase());
      } else if (
        item &&
        typeof item === 'object' &&
        typeof (item as Record<string, unknown>).selector === 'string'
      ) {
        result.add(
          String((item as Record<string, unknown>).selector).toLowerCase(),
        );
      }
    }
  }
  return result;
}

function extractMxExchanges(
  mxCheck: SenderComplianceInputCheck | undefined,
): string[] {
  const ev = mxCheck?.evidenceSummary;
  const exchanges = asStringArray(ev?.exchanges);
  if (exchanges.length > 0) return exchanges;
  if (Array.isArray(ev?.records)) {
    return ev.records
      .map((r) =>
        r &&
        typeof r === 'object' &&
        typeof (r as Record<string, unknown>).exchange === 'string'
          ? String((r as Record<string, unknown>).exchange)
          : null,
      )
      .filter((v): v is string => v !== null);
  }
  if (mxCheck?.observedValue) {
    return mxCheck.observedValue
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

@Injectable()
export class SenderComplianceService {
  detectSendingPlatforms(
    checks: SenderComplianceInputCheck[],
  ): DetectedPlatformAssessment[] {
    const spfCheck = checks.find((c) => c.checkType === 'SPF');
    const dkimCheck = checks.find((c) => c.checkType === 'DKIM');
    const mxCheck = checks.find((c) => c.checkType === 'MX');

    const spfIncludes = asStringArray(
      spfCheck?.evidenceSummary?.includeMechanisms,
    );
    const spfRecords = asStringArray(spfCheck?.evidenceSummary?.spfRecords);
    const foundSelectors = extractFoundSelectors(
      dkimCheck?.evidenceSummary ?? null,
    );
    const mxExchanges = extractMxExchanges(mxCheck);

    const detected = new Map<
      string,
      {
        evidence: Set<string>;
        hasSpf: boolean;
        hasMx: boolean;
        hasDkim: boolean;
        expectedSelectors: string[];
      }
    >();

    const ensureEntry = (platform: string, selectors: string[]) => {
      let entry = detected.get(platform);
      if (!entry) {
        entry = {
          evidence: new Set<string>(),
          hasSpf: false,
          hasMx: false,
          hasDkim: false,
          expectedSelectors: selectors,
        };
        detected.set(platform, entry);
      }
      return entry;
    };

    for (const inc of spfIncludes) {
      for (const p of SENDER_PLATFORMS) {
        if (p.pattern.test(inc)) {
          const entry = ensureEntry(p.platform, p.selectors);
          entry.hasSpf = true;
          entry.evidence.add(`SPF include: ${inc}`);
        }
      }
    }

    // Also inspect raw SPF record tokens if includeMechanisms wasn't populated
    if (spfIncludes.length === 0 && spfRecords.length > 0) {
      for (const p of SENDER_PLATFORMS) {
        if (spfRecords.some((rec) => p.pattern.test(rec))) {
          const entry = ensureEntry(p.platform, p.selectors);
          entry.hasSpf = true;
          entry.evidence.add('Detected in SPF TXT record');
        }
      }
    }

    for (const exchange of mxExchanges) {
      for (const p of SENDER_PLATFORMS) {
        if (p.pattern.test(exchange)) {
          const entry = ensureEntry(p.platform, p.selectors);
          entry.hasMx = true;
          entry.evidence.add(`MX host: ${exchange}`);
        }
      }
    }

    // Check DKIM selectors found. Selector names shared by several platforms
    // (for example s1/s2) cannot identify a platform on their own, so they are
    // only counted for platforms already evidenced by SPF or MX.
    for (const p of SENDER_PLATFORMS) {
      if (p.selectors.length === 0) continue;
      const matchedSelectors = p.selectors.filter((sel) =>
        foundSelectors.has(sel.toLowerCase()),
      );
      const uniqueMatches = matchedSelectors.filter(
        (sel) => !AMBIGUOUS_SELECTORS.has(sel.toLowerCase()),
      );
      const alreadyDetected = detected.has(p.platform);
      const usable = alreadyDetected ? matchedSelectors : uniqueMatches;
      if (usable.length > 0) {
        const entry = ensureEntry(p.platform, p.selectors);
        entry.hasDkim = true;
        entry.evidence.add(`DKIM selector(s): ${usable.join(', ')}`);
      }
    }

    const assessments: DetectedPlatformAssessment[] = [];
    for (const [platform, info] of detected.entries()) {
      const spfPasses = spfCheck?.status === 'PASS';

      let authStatus: PlatformAuthStatus = 'NOT_AUTHENTICATED';
      let missingAuth: string | null = null;

      if (info.hasDkim && info.hasSpf && spfPasses) {
        authStatus = 'FULLY_SET_UP';
      } else if (info.hasDkim && !info.hasSpf) {
        authStatus = 'PARTLY_SET_UP';
        missingAuth = `${platform} DKIM key was found, but its SPF include is missing from your SPF record.`;
      } else if (info.hasSpf && !info.hasDkim) {
        authStatus = 'PARTLY_SET_UP';
        missingAuth =
          info.expectedSelectors.length > 0
            ? `${platform} appears in SPF, but no matching DKIM public key was found (checked: ${info.expectedSelectors.join(', ')}).`
            : `${platform} appears in SPF, but DKIM signing for this platform could not be confirmed automatically.`;
      } else if (info.hasMx && !info.hasSpf && !info.hasDkim) {
        authStatus = 'NOT_AUTHENTICATED';
        missingAuth = `${platform} handles inbound mail (MX), but neither SPF authorization nor DKIM signing is confirmed.`;
      } else if (info.hasDkim) {
        authStatus = 'PARTLY_SET_UP';
        missingAuth = `DKIM is present, but SPF authorization for ${platform} is incomplete.`;
      }

      assessments.push({
        platform,
        evidence: [...info.evidence],
        authStatus,
        missingAuth,
        setupSteps:
          PLATFORM_SETUP_STEPS[platform] ??
          `In your ${platform} domain authentication settings, enable custom DKIM signing and publish the exact DNS records provided by ${platform}.`,
      });
    }

    return assessments;
  }

  evaluateBulkSenderRules(
    checks: SenderComplianceInputCheck[],
  ): SenderRuleChecklistItem[] {
    const spf = checks.find((c) => c.checkType === 'SPF');
    const dkim = checks.find((c) => c.checkType === 'DKIM');
    const dmarc = checks.find((c) => c.checkType === 'DMARC');

    const spfStatus: SenderRuleStatus =
      spf?.status === 'PASS'
        ? 'PASS'
        : spf?.status === 'FAIL' || spf?.status === 'WARN'
          ? 'FAIL'
          : 'UNKNOWN';

    const dkimStatus: SenderRuleStatus =
      dkim?.status === 'PASS'
        ? 'PASS'
        : dkim?.status === 'FAIL'
          ? 'FAIL'
          : 'UNKNOWN';

    const dmarcPolicy =
      typeof dmarc?.evidenceSummary?.policy === 'string'
        ? dmarc.evidenceSummary.policy.toLowerCase()
        : null;
    const dmarcStatus: SenderRuleStatus =
      dmarc?.status === 'FAIL'
        ? 'FAIL'
        : dmarc?.status === 'PASS' ||
            (dmarc?.status === 'WARN' && Boolean(dmarcPolicy))
          ? 'PASS'
          : 'UNKNOWN';

    const alignmentStatus: SenderRuleStatus = 'PLATFORM_CHECK';
    const alignmentDetail =
      'Public DNS cannot confirm whether SPF or DKIM aligns with the visible From domain for actual messages. Verify alignment using message headers or DMARC reports in your email platform.';

    return [
      {
        id: 'spf',
        rule: 'SPF record published and valid',
        status: spfStatus,
        statusLabel:
          spfStatus === 'PASS'
            ? 'Pass'
            : spfStatus === 'FAIL'
              ? 'Fail'
              : 'Unknown',
        detail:
          spfStatus === 'PASS'
            ? 'A valid SPF record is published for your sending domain.'
            : spfStatus === 'FAIL'
              ? 'SPF is missing or misconfigured; bulk senders must publish a valid SPF record.'
              : 'SPF could not be verified due to a DNS lookup error.',
        verifiableViaDns: true,
      },
      {
        id: 'dkim',
        rule: 'DKIM signing enabled with valid public key',
        status: dkimStatus,
        statusLabel:
          dkimStatus === 'PASS'
            ? 'Pass'
            : dkimStatus === 'FAIL'
              ? 'Fail'
              : 'Unknown',
        detail:
          dkimStatus === 'PASS'
            ? 'At least one valid DKIM public key was found in DNS.'
            : dkimStatus === 'FAIL'
              ? 'DKIM key is invalid or revoked.'
              : 'No common DKIM selector was found automatically; enter your custom selector above to verify.',
        verifiableViaDns: true,
      },
      {
        id: 'dmarc',
        rule: 'DMARC record published (minimum p=none)',
        status: dmarcStatus,
        statusLabel:
          dmarcStatus === 'PASS'
            ? 'Pass'
            : dmarcStatus === 'FAIL'
              ? 'Fail'
              : 'Unknown',
        detail:
          dmarcStatus === 'PASS'
            ? `DMARC record is published (policy: ${dmarcPolicy ?? 'configured'}).`
            : dmarcStatus === 'FAIL'
              ? 'No DMARC record found — Gmail, Yahoo, and Outlook require DMARC for bulk senders.'
              : 'DMARC could not be verified due to a DNS lookup error.',
        verifiableViaDns: true,
      },
      {
        id: 'alignment',
        rule: 'SPF or DKIM aligned with the visible From domain',
        status: alignmentStatus,
        statusLabel: 'Check in your email platform',
        detail: alignmentDetail,
        verifiableViaDns: false,
      },
      {
        id: 'one-click-unsubscribe',
        rule: 'One-click unsubscribe (List-Unsubscribe-Post header)',
        status: 'PLATFORM_CHECK',
        statusLabel: 'Check in your email platform',
        detail:
          'Cannot be verified via public DNS. Confirm your marketing mailer (e.g., Klaviyo, Mailchimp, Shopify) includes RFC 8058 one-click unsubscribe headers.',
        verifiableViaDns: false,
      },
      {
        id: 'spam-complaint-rate',
        rule: 'Spam complaint rate below 0.3% (ideally < 0.1%)',
        status: 'PLATFORM_CHECK',
        statusLabel: 'Check in your email platform',
        detail:
          'Cannot be verified via public DNS. Monitor complaint rates in Google Postmaster Tools, Yahoo Sender Hub, and your email platform.',
        verifiableViaDns: false,
      },
    ];
  }
}
