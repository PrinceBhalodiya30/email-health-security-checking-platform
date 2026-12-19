import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  BasicRecommendationCheckInput,
  BasicRecommendationFindingInput,
} from '../domain/basic-recommendation.types';
import {
  buildProviderInstructions,
  DnsProviderId,
} from './dns-provider-guides';
import {
  caaIdentifierForIssuer,
  mxRecordForSenders,
} from './derived-dns-values';
import { proposeDmarcFix, proposeSpfFix } from './record-generators';
import {
  assertValidFixStepTransition,
  FixPlanDomain,
  FixPlanStepDomain,
  FixStepLifecycleStatus,
  FixTiming,
} from '../domain/fix-wizard.types';

export interface GenerateFixPlanInput {
  scanId: string;
  domain: string;
  checks: BasicRecommendationCheckInput[];
  findings: Array<BasicRecommendationFindingInput & { id?: string }>;
  knownSenders?: string[];
  /** When set, steps that publish a DNS record get provider-specific instructions. */
  providerId?: DnsProviderId;
}

@Injectable()
export class FixWizardGeneratorService {
  generateFromScan(input: GenerateFixPlanInput): FixPlanDomain {
    const now = new Date();
    const findingByCheck = new Map<
      string,
      BasicRecommendationFindingInput & { id?: string }
    >();
    for (const f of input.findings) {
      if (f.checkType && !findingByCheck.has(f.checkType)) {
        findingByCheck.set(f.checkType, f);
      }
    }

    const actionableChecks = input.checks.filter(
      (c) => c.status === 'FAIL' || c.status === 'WARN',
    );

    const spfEvidence = input.checks.find(
      (c) => c.checkType === 'SPF',
    )?.evidence;
    const detectedSenders = Array.isArray(spfEvidence?.detectedSenders)
      ? spfEvidence.detectedSenders.filter(
          (v): v is string => typeof v === 'string',
        )
      : [];
    const certIssuer = this.websiteCertificateIssuer(
      input.checks.find((c) => c.checkType === 'TLS_CERTIFICATE')?.evidence,
    );

    const steps: FixPlanStepDomain[] = [];
    let order = 1;
    for (const check of actionableChecks) {
      const finding = findingByCheck.get(check.checkType);
      const step = this.buildStep(
        order++,
        input.domain,
        check,
        finding?.id ?? null,
        input.knownSenders ?? [],
        { detectedSenders, certIssuer },
      );
      if (input.providerId && step.recordType) {
        step.providerInstructions = buildProviderInstructions(
          input.providerId,
          {
            checkType: step.checkType,
            recordType: step.recordType,
            host: step.host,
            domain: input.domain,
          },
        );
      }
      steps.push(step);
    }

    const headline =
      steps.length > 0
        ? `${steps.length} guided remediation step(s) for ${input.domain}`
        : `No actionable DNS remediation steps required for ${input.domain}`;

    return {
      id: randomUUID(),
      sourceScanId: input.scanId,
      domain: input.domain,
      headline,
      steps,
      createdAt: now,
      updatedAt: now,
    };
  }

  applyStepTransition(
    step: FixPlanStepDomain,
    nextStatus: FixStepLifecycleStatus,
    options: {
      verificationScanId?: string;
      verificationScanConfirmed?: boolean;
      now?: Date;
    } = {},
  ): FixPlanStepDomain {
    assertValidFixStepTransition(step.status, nextStatus, {
      verificationScanConfirmed: options.verificationScanConfirmed,
    });

    const timestamp = options.now ?? new Date();
    return {
      ...step,
      status: nextStatus,
      userConfirmedAt:
        nextStatus === 'USER_CONFIRMED' ? timestamp : step.userConfirmedAt,
      verifiedResolvedAt:
        nextStatus === 'VERIFIED_RESOLVED'
          ? timestamp
          : step.verifiedResolvedAt,
      verificationScanId:
        nextStatus === 'VERIFIED_RESOLVED' ||
        nextStatus === 'VERIFICATION_FAILED'
          ? (options.verificationScanId ?? step.verificationScanId)
          : step.verificationScanId,
    };
  }

  private resolveTiming(check: BasicRecommendationCheckInput): FixTiming {
    if (check.status === 'FAIL') return 'NOW';
    if (check.checkType === 'SPF' || check.checkType === 'DMARC') {
      return 'THIS_WEEK';
    }
    return 'LATER';
  }

  private websiteCertificateIssuer(
    evidence: Record<string, unknown> | null | undefined,
  ): unknown {
    const website = evidence?.website as
      { certificate?: { issuer?: unknown } } | undefined;
    return website?.certificate?.issuer ?? null;
  }

  private defaultCheckMetadata(
    checkType: string,
    domain: string,
    derived: { detectedSenders: string[]; certIssuer: unknown } = {
      detectedSenders: [],
      certIssuer: null,
    },
  ): Partial<
    Pick<
      FixPlanStepDomain,
      | 'location'
      | 'recordType'
      | 'host'
      | 'recommendedValue'
      | 'ttl'
      | 'copyValue'
      | 'recordText'
    >
  > {
    switch (checkType) {
      // MTA-STS and TLS-RPT deliberately get NO pre-filled value: publishing
      // either record before its prerequisite exists is harmful (it advertises
      // a policy that is not served / reporting to a mailbox that bounces).
      // Placement is shown; the value comes from the record generators once
      // the prerequisite step is confirmed.
      case 'MTA_STS':
        return {
          location: `DNS (TXT at _mta-sts.${domain})`,
          recordType: 'TXT',
          host: `_mta-sts.${domain}`,
          ttl: '3600',
        };
      case 'TLS_RPT':
        return {
          location: `DNS (TXT at _smtp._tls.${domain})`,
          recordType: 'TXT',
          host: `_smtp._tls.${domain}`,
          ttl: '3600',
        };
      case 'CAA': {
        // Only suggest an issuer when the site's own certificate tells us which
        // CA is in use; guessing one could block the owner's real issuance.
        const identifier = caaIdentifierForIssuer(derived.certIssuer);
        const value = identifier ? `0 issue "${identifier}"` : undefined;
        return {
          location: `DNS (CAA at ${domain})`,
          recordType: 'CAA',
          host: domain,
          ttl: '3600',
          ...(value
            ? { recommendedValue: value, copyValue: value, recordText: value }
            : {}),
        };
      }
      case 'MX': {
        const mx = mxRecordForSenders(domain, derived.detectedSenders);
        const value = mx ? `${mx.priority} ${mx.value}` : undefined;
        return {
          location: `DNS (MX at ${domain})`,
          recordType: 'MX',
          host: domain,
          ttl: '3600',
          ...(value
            ? { recommendedValue: value, copyValue: value, recordText: value }
            : {}),
        };
      }
      case 'DNSSEC':
        return {
          location: `DNS & Registrar (DS at ${domain})`,
          recordType: 'DS',
          host: domain,
        };
      default:
        return {};
    }
  }

  private buildStep(
    stepOrder: number,
    domain: string,
    check: BasicRecommendationCheckInput,
    findingId: string | null,
    knownSenders: string[],
    derived: { detectedSenders: string[]; certIssuer: unknown } = {
      detectedSenders: [],
      certIssuer: null,
    },
  ): FixPlanStepDomain {
    const timing = this.resolveTiming(check);

    if (check.checkType === 'SPF') {
      return this.buildSpfStep(
        stepOrder,
        domain,
        check,
        findingId,
        timing,
        knownSenders,
      );
    }

    if (check.checkType === 'DMARC') {
      return this.buildDmarcStep(stepOrder, domain, check, findingId, timing);
    }

    if (check.checkType === 'DKIM') {
      return this.buildDkimStep(stepOrder, domain, check, findingId, timing);
    }

    if (check.checkType === 'BLOCKLISTS') {
      return this.buildBlocklistStep(
        stepOrder,
        domain,
        check,
        findingId,
        timing,
      );
    }

    const label = check.checkType.replaceAll('_', '-');
    const defaults = this.defaultCheckMetadata(
      check.checkType,
      domain,
      derived,
    );

    return {
      stepOrder,
      checkType: check.checkType,
      findingId,
      title: `Remediate ${label} configuration`,
      location: defaults.location ?? `DNS (${domain})`,
      timing,
      status: 'PENDING',
      prerequisites: [
        'Authorised access to your DNS hosting provider control panel.',
      ],
      risk:
        check.status === 'FAIL'
          ? 'High impact on mail security or deliverability if left unresolved.'
          : 'Moderate improvement opportunity; review existing records before editing.',
      expectedImpact: `Brings ${label} into alignment with email security best practices.`,
      instructions: [
        check.summary ??
          `Review the current ${label} record for ${domain} and update it manually in your DNS host.`,
        ...(check.checkType === 'MTA_STS'
          ? [
              `Prerequisite (do this FIRST): serve a valid policy file over HTTPS at https://mta-sts.${domain}/.well-known/mta-sts.txt (start with mode: testing). Only after it loads correctly, publish the _mta-sts TXT record (v=STSv1; id=<a new value each time the policy changes>). No record value is pre-filled so you never advertise a policy that does not exist.`,
            ]
          : []),
        ...(check.checkType === 'TLS_RPT'
          ? [
              `Prerequisite: choose a mailbox (or HTTPS endpoint) you control and confirm it can receive reports. Then publish v=TLSRPTv1; rua=mailto:<that mailbox>. No address is pre-filled because a mailbox such as tls-reports@${domain} may not exist and reports would bounce.`,
            ]
          : []),
        ...(check.checkType === 'DNSSEC'
          ? [
              'Enable DNSSEC at your DNS host: it generates the DS record (key tag, algorithm, digest type and digest). Add exactly those values at your domain registrar. They are created by your DNS host, so they cannot be pre-filled here.',
            ]
          : []),
        ...(!defaults.recommendedValue &&
        (check.checkType === 'MX' || check.checkType === 'CAA')
          ? [
              check.checkType === 'MX'
                ? 'The correct MX target depends on your mail provider (shown in its setup page), so no value is pre-filled.'
                : 'The correct CAA value depends on which Certificate Authority issues your certificates, so no value is pre-filled. List every CA you use.',
            ]
          : []),
        'This platform never modifies your DNS records automatically.',
      ],
      verificationSteps: [
        'Wait for DNS TTL propagation.',
        'Trigger a verification re-scan to confirm the updated record is observed.',
      ],
      recordText: defaults.recordText ?? null,
      recordType: defaults.recordType ?? null,
      host: defaults.host ?? null,
      currentValue: null,
      recommendedValue: defaults.recommendedValue ?? null,
      ttl: defaults.ttl ?? null,
      copyValue: defaults.copyValue ?? null,
      userConfirmedAt: null,
      verifiedResolvedAt: null,
      verificationScanId: null,
    };
  }

  private buildSpfStep(
    stepOrder: number,
    domain: string,
    check: BasicRecommendationCheckInput,
    findingId: string | null,
    timing: FixTiming,
    knownSenders: string[],
  ): FixPlanStepDomain {
    const hasMultiple = check.recommendationCode === 'MERGE_SPF_RECORDS';
    const isMissing = check.recommendationCode === 'ADD_SPF_RECORD';
    const existingRecords = Array.isArray(check.evidence?.spfRecords)
      ? check.evidence.spfRecords.filter(
          (r): r is string => typeof r === 'string',
        )
      : [];
    // Derived from the record already published, so valid senders survive.
    const suggestedSpf = proposeSpfFix(existingRecords, knownSenders);

    return {
      stepOrder,
      checkType: 'SPF',
      findingId,
      title: hasMultiple
        ? 'Merge duplicate SPF records into one v=spf1 record'
        : isMissing
          ? 'Publish an SPF record for your domain'
          : 'Audit and update SPF TXT record safely',
      location: `TXT @ (${domain})`,
      timing,
      status: 'PENDING',
      prerequisites: [
        'List every legitimate email-sending service used by your domain (storefront, CRM, support desk, marketing).',
        'Ensure total DNS-lookup mechanisms (include, a, mx, ptr, exists, redirect) do not exceed 10 (RFC 7208).',
      ],
      risk: hasMultiple
        ? 'Multiple SPF records cause RFC 7208 PermError. Blindly deleting one record can break legitimate senders.'
        : 'Replacing an existing SPF record without accounting for all active senders can cause legitimate emails to fail SPF.',
      expectedImpact:
        'Establishes a single RFC-compliant SPF policy authorizing only legitimate senders.',
      instructions: [
        ...(check.summary ? [check.summary] : []),
        hasMultiple
          ? 'Combine all required include:/ip4:/ip6: mechanisms from the existing SPF records into a single TXT record.'
          : isMissing
            ? 'No SPF record was found. Create one TXT record at the apex starting with v=spf1, add an include: for each service that sends mail for you (your mail provider, storefront, marketing tool), and finish with ~all. No value is pre-filled because the platform has not detected which services send your mail.'
            : 'Review your current apex TXT record and add/refine mechanisms for all verified sending services.',
        'End with ~all during validation, and move to -all only after confirming no legitimate senders are omitted.',
        'Apply the change manually in your DNS provider; the platform never edits DNS automatically.',
      ],
      verificationSteps: [
        'Confirm only one v=spf1 TXT record is returned for the apex domain.',
        'Run a verification re-scan to confirm SPF passes and lookup count <= 10.',
      ],
      recordText: suggestedSpf,
      recordType: 'TXT',
      host: domain,
      currentValue: check.observedValue,
      recommendedValue: suggestedSpf,
      ttl: null,
      copyValue: suggestedSpf,
      userConfirmedAt: null,
      verifiedResolvedAt: null,
      verificationScanId: null,
    };
  }

  private buildDmarcStep(
    stepOrder: number,
    domain: string,
    check: BasicRecommendationCheckInput,
    findingId: string | null,
    timing: FixTiming,
  ): FixPlanStepDomain {
    const isMonitoring = check.observedValue?.includes('p=none') ?? false;
    const isPartialEnforcement = check.recommendationCode === 'RAISE_DMARC_PCT';
    const tags =
      check.evidence?.tags &&
      typeof check.evidence.tags === 'object' &&
      !Array.isArray(check.evidence.tags)
        ? (check.evidence.tags as Record<string, unknown>)
        : null;
    // null = the record already enforces; never downgrade or invent a value.
    const replacementRecord = proposeDmarcFix(check.observedValue, tags);
    let dmarcTitle = 'Publish a monitoring DMARC record (p=none)';
    let dmarcInstruction = `Publish a TXT record at _dmarc.${domain} starting with p=none and an aggregate reporting address (rua=).`;
    if (isPartialEnforcement) {
      dmarcTitle = 'Raise your DMARC pct to 100';
      dmarcInstruction =
        'Your policy only applies to part of your mail (pct below 100). If your aggregate reports are clean, raise pct to 100 (or remove the pct tag, which defaults to 100).';
    } else if (isMonitoring) {
      dmarcTitle = 'Review aggregate reports before enforcing DMARC';
      dmarcInstruction =
        'Review DMARC aggregate reports (rua) to confirm all legitimate senders pass SPF or DKIM alignment before changing p=none to p=quarantine or p=reject.';
    }
    return {
      stepOrder,
      checkType: 'DMARC',
      findingId,
      title: dmarcTitle,
      location: `TXT _dmarc.${domain}`,
      timing,
      status: 'PENDING',
      prerequisites: [
        'Ensure SPF and/or DKIM are configured for your legitimate senders.',
        'Prepare a dedicated mailbox for DMARC aggregate reports (rua=mailto:...).',
      ],
      risk: 'Moving directly to p=quarantine or p=reject without reviewing aggregate reports can cause legitimate transactional or marketing emails to be quarantined or rejected.',
      expectedImpact:
        'Enables visibility into domain-spoofing attempts and prepares safe progression from p=none -> p=quarantine -> p=reject.',
      instructions: [
        dmarcInstruction,
        'Wait 2–4 weeks of aggregate reporting before moving to p=quarantine, then p=reject.',
      ],
      verificationSteps: [
        `Verify _dmarc.${domain} resolves to a single valid v=DMARC1 TXT record.`,
        'Run a verification re-scan to confirm DMARC status.',
      ],
      recordText: replacementRecord,
      recordType: 'TXT',
      host: `_dmarc.${domain}`,
      currentValue: check.observedValue,
      recommendedValue: replacementRecord,
      ttl: null,
      copyValue: replacementRecord,
      userConfirmedAt: null,
      verifiedResolvedAt: null,
      verificationScanId: null,
    };
  }

  private buildDkimStep(
    stepOrder: number,
    domain: string,
    check: BasicRecommendationCheckInput,
    findingId: string | null,
    timing: FixTiming,
  ): FixPlanStepDomain {
    // DKIM public keys are issued by the mail provider and are never derivable
    // from scan evidence, so no value is pre-filled. Use a detected selector
    // for the host when the scan found one.
    const selectors = Array.isArray(check.evidence?.foundSelectors)
      ? check.evidence.foundSelectors
          .map((s) =>
            s && typeof s === 'object'
              ? (s as { selector?: unknown }).selector
              : null,
          )
          .filter((v): v is string => typeof v === 'string' && v.length > 0)
      : [];
    const selectorHost = selectors[0]
      ? `${selectors[0]}._domainkey.${domain}`
      : `<selector>._domainkey.${domain}`;
    const isRotation = check.recommendationCode === 'ROTATE_DKIM_KEY';
    const isMissing = check.recommendationCode === 'ADD_DKIM_RECORD';
    let title = 'Verify DKIM key publication and mail-server signing';
    if (isRotation) title = 'Replace the revoked or empty DKIM key';
    else if (isMissing) title = 'Set up DKIM signing for your domain';
    return {
      stepOrder,
      checkType: 'DKIM',
      findingId,
      title,
      location: `TXT ${selectorHost}`,
      timing,
      status: 'PENDING',
      prerequisites: [
        'Generate the DKIM key pair inside your email provider (never invent private keys manually).',
      ],
      risk: 'Publishing a DNS TXT record alone does not sign outgoing mail; mail-server signing must also be enabled.',
      expectedImpact:
        'Ensures outgoing messages carry valid cryptographic DKIM signatures.',
      instructions: [
        ...(check.summary ? [check.summary] : []),
        ...(isRotation
          ? [
              `The published key for ${selectors[0] ?? 'your selector'} is revoked or empty, so mail signed with it fails DKIM. Generate a new key in your email provider and publish it at the same selector (or a new one).`,
            ]
          : []),
        'Copy the exact selector and public key (or CNAME) provided by your mail service.',
        'Publish the DNS record and activate DKIM signing in your mail provider dashboard.',
      ],
      verificationSteps: [
        'Verify the selector TXT/CNAME record resolves with a non-empty p= public key.',
        'Run a verification re-scan (or real email test in later phases).',
      ],
      recordText: null,
      recordType: 'TXT',
      host: selectorHost,
      currentValue: check.observedValue,
      recommendedValue: null,
      ttl: null,
      copyValue: null,
      userConfirmedAt: null,
      verifiedResolvedAt: null,
      verificationScanId: null,
    };
  }

  private buildBlocklistStep(
    stepOrder: number,
    domain: string,
    check: BasicRecommendationCheckInput,
    findingId: string | null,
    timing: FixTiming,
  ): FixPlanStepDomain {
    const isFail = check.status === 'FAIL';
    return {
      stepOrder,
      checkType: 'BLOCKLISTS',
      findingId,
      title: isFail
        ? 'Resolve blocklist listings for your mail servers'
        : 'Review incomplete blocklist coverage',
      location: `Blocklist providers & mail server (not a DNS change for ${domain})`,
      timing,
      status: 'PENDING',
      prerequisites: [
        'Access to your mail provider or the server that sends your mail.',
      ],
      risk: isFail
        ? 'Listed sending IPs or domains can cause mail to be rejected or sent to spam.'
        : 'Some blocklists could not be checked, so listings may exist that were not detected.',
      expectedImpact:
        'Improves inbound acceptance of your mail by mailbox providers.',
      instructions: [
        ...(check.summary ? [check.summary] : []),
        isFail
          ? 'Find the cause first (compromised account, open relay, spam from a shared service), fix it, then request delisting from each blocklist that lists you.'
          : 'Some blocklist lookups did not complete. Re-run the scan later; if the result persists, check your sending IPs manually with the blocklist providers.',
        'Blocklist delisting is done with each provider; no DNS record on your domain needs to change.',
        'This platform never modifies your DNS records automatically.',
      ],
      verificationSteps: [
        'Wait for the provider to confirm delisting.',
        'Run a verification re-scan to confirm the listing is gone.',
      ],
      recordText: null,
      recordType: null,
      host: null,
      currentValue: check.observedValue,
      recommendedValue: null,
      ttl: null,
      copyValue: null,
      userConfirmedAt: null,
      verifiedResolvedAt: null,
      verificationScanId: null,
    };
  }
}
