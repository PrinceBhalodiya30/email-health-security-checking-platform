import { SENDER_PLATFORMS } from '../../scanner/domain/sender-platforms';

/**
 * Sender identification rules (DMARC feature 3.3).
 *
 * A provider name is only trusted ("VERIFIED") when it comes from an
 * identifier that actually authenticated: a DKIM signature that passed, or an
 * SPF domain whose check passed. The envelope-from domain and any DKIM
 * signature that FAILED are attacker-controlled, and PTR (reverse DNS) is
 * controlled by whoever owns the sending IP, so those can only ever produce an
 * "UNVERIFIED" hint. Without this rule a spoofer could set
 * `MAIL FROM: x@klaviyo.com` (or a PTR of mail.shopify.com) and be merged into
 * the legitimate Klaviyo/Shopify sender, which a single "This is mine"
 * decision would then approve.
 */
export type SenderConfidence = 'VERIFIED' | 'UNVERIFIED' | 'UNKNOWN';

export const UNKNOWN_SENDER_NAME = 'Unknown sender';

export interface SenderIdentityInput {
  /** Provider derived by the parser from authenticated identifiers only. */
  provider_hint: string | null;
  source_ip: string;
  reverse_dns?: string | null;
  spf_result?: string | null;
  dkim_result?: string | null;
}

export interface SenderIdentity {
  /** Stable grouping key stored in dmarc_senders.provider_key. */
  key: string;
  name: string;
  confidence: SenderConfidence;
  provider: string | null;
}

export function identifyPlatformFromHost(
  hostname: string | null | undefined,
): string | null {
  if (!hostname) return null;
  const match = SENDER_PLATFORMS.find((entry) => entry.pattern.test(hostname));
  return match ? match.platform : null;
}

export function resolveSenderIdentity(
  record: SenderIdentityInput,
): SenderIdentity {
  const authenticated =
    record.spf_result === 'PASS' || record.dkim_result === 'PASS';
  // A stored hint is only trusted when at least one identifier passed. This
  // also neutralises hints written by older versions of the parser that used
  // unauthenticated envelope/DKIM domains.
  if (record.provider_hint && authenticated) {
    return {
      key: `provider:${record.provider_hint.toLowerCase()}`,
      name: record.provider_hint,
      confidence: 'VERIFIED',
      provider: record.provider_hint,
    };
  }
  const hinted =
    record.provider_hint ?? identifyPlatformFromHost(record.reverse_dns);
  if (hinted) {
    return {
      key: `unverified:${hinted.toLowerCase()}:${record.source_ip}`,
      name: `${hinted} (unverified)`,
      confidence: 'UNVERIFIED',
      provider: hinted,
    };
  }
  return {
    key: `unknown:${record.source_ip}`,
    name: UNKNOWN_SENDER_NAME,
    confidence: 'UNKNOWN',
    provider: null,
  };
}

export interface SenderRecommendationInput {
  name: string;
  confidence: SenderConfidence;
  status: string;
  totalMessages: number;
  failingMessages: number;
  spfAlignedMessages: number;
  dkimAlignedMessages: number;
}

/** Plain-language next step for one sender, shown in the sender table and the readiness card. */
export function recommendSenderAction(
  input: SenderRecommendationInput,
): string {
  const {
    name,
    confidence,
    status,
    totalMessages,
    failingMessages,
    spfAlignedMessages,
    dkimAlignedMessages,
  } = input;
  if (status === 'BLOCKED') {
    return 'Marked as spoofing. It is excluded from your legitimate senders; enforcing quarantine or reject will stop this traffic.';
  }
  if (failingMessages === 0 && totalMessages > 0) {
    return confidence === 'VERIFIED'
      ? 'Authenticating correctly. No action needed.'
      : 'Passing DMARC, but the sender could not be verified. Confirm it is yours and approve it.';
  }
  if (confidence !== 'VERIFIED') {
    return failingMessages > 0
      ? 'Not recognised and failing DMARC. If you send from this source, approve it and fix alignment; if you do not, mark it "Not mine (spoofing)".'
      : 'Not recognised. Review it and mark it as yours or as spoofing.';
  }
  if (dkimAlignedMessages === 0 && spfAlignedMessages === 0) {
    return `Neither SPF nor DKIM aligns with your domain for ${name}. Set up domain authentication (DKIM signing as your own domain) in ${name}, then re-check.`;
  }
  if (dkimAlignedMessages === 0) {
    return `${name} relies on SPF only. Enable DKIM signing with your own domain so mail survives forwarding.`;
  }
  return `Some ${name} mail fails DMARC. Check every stream in ${name} (marketing, transactional, support) uses your authenticated domain.`;
}
