/**
 * Plain-English labels for backend enums shown to sellers. Unknown values fall back to a
 * humanised version of the raw string so a new backend value never renders as SHOUTING_SNAKE_CASE.
 */

export function humanizeEnum(value: string): string {
  const words = value.replaceAll("_", " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const ALERT_TYPE_LABEL: Record<string, string> = {
  SCORE_DROPPED: "Security score dropped",
  SENDER_FAILING: "A sender is failing checks",
  DELIVERY_FAILURE: "Email delivery problem",
  SPOOFING_ATTEMPT: "Possible spoofing attempt",
  LOOKALIKE_DOMAIN: "Look-alike domain found",
  BLOCKLISTED: "Listed on a blocklist",
  DOMAIN_EXPIRING: "Domain expiring soon",
  DNS_RECORD_CHANGED: "DNS record changed",
  DMARC_POLICY_CHANGED: "Fake-email protection setting changed",
  FORGOTTEN_SERVICE: "Forgotten email service",
  RECOVERED: "Issue recovered",
  DMARC_READY_TO_ENFORCE: "Ready to block fake emails",
};

export function alertTypeLabel(type: string): string {
  return ALERT_TYPE_LABEL[type] ?? humanizeEnum(type);
}

export function alertCategoryLabel(category: string): string {
  return humanizeEnum(category);
}

const SEVERITY_LABEL: Record<string, string> = {
  CRITICAL: "Critical",
  HIGH: "High priority",
  MEDIUM: "Medium priority",
  LOW: "Low priority",
};

export function alertSeverityLabel(severity: string): string {
  return SEVERITY_LABEL[severity] ?? humanizeEnum(severity);
}

const LIFECYCLE_LABEL: Record<string, string> = {
  OPEN: "Unread",
  ACKNOWLEDGED: "Read",
  RESOLVED: "Resolved",
  DISMISSED: "Dismissed",
};

export function alertLifecycleLabel(lifecycle: string): string {
  return LIFECYCLE_LABEL[lifecycle] ?? humanizeEnum(lifecycle);
}

const SCAN_STATUS_LABEL: Record<string, string> = {
  QUEUED: "Waiting to start",
  RUNNING: "In progress",
  COMPLETE: "Completed",
  PARTIAL: "Completed with gaps",
  FAILED: "Could not complete",
};

export function scanStatusLabel(status: string): string {
  return SCAN_STATUS_LABEL[status] ?? humanizeEnum(status);
}

const DMARC_READINESS: Record<string, { title: string; detail: string }> = {
  INSUFFICIENT_DATA: {
    title: "Not enough information yet",
    detail:
      "We need a few more daily summaries from Gmail, Outlook and others before we can say whether it is safe to start blocking fake emails.",
  },
  ACTION_REQUIRED: {
    title: "Fix these senders first",
    detail:
      "Some email sent as your domain is failing checks. Turning on blocking now could stop genuine store emails from arriving.",
  },
  READY_FOR_QUARANTINE: {
    title: "Ready to send suspicious mail to spam",
    detail:
      "Your genuine senders pass. You can now send suspicious mail to the spam folder. (Technical name: quarantine.)",
  },
  READY_FOR_REJECT: {
    title: "Ready to block fake emails",
    detail:
      "Your genuine senders pass. You can now have fake emails refused outright. (Technical name: reject.)",
  },
};

const DMARC_POLICY_LABEL: Record<string, string> = {
  none: "Watching only",
  quarantine: "Suspicious mail goes to spam",
  reject: "Fake emails are blocked",
};

/** Plain-English name for a DMARC `p=` value; unknown values fall back to a humanised string. */
export function dmarcPolicyLabel(policy: string | null | undefined): string {
  if (!policy) return "Not set up";
  return DMARC_POLICY_LABEL[policy] ?? humanizeEnum(policy);
}

export function dmarcReadinessCopy(status: string): { title: string; detail: string | null } {
  return DMARC_READINESS[status] ?? { title: humanizeEnum(status), detail: null };
}

const REPORT_IMPORT_LABEL: Record<string, string> = {
  RECEIVED: "Received",
  QUEUED: "Waiting to process",
  PROCESSING: "Processing",
  PROCESSED: "Processed",
  DUPLICATE: "Already imported",
  FAILED: "Could not be read",
};

export function reportImportStatusLabel(status: string): string {
  return REPORT_IMPORT_LABEL[status] ?? humanizeEnum(status);
}
