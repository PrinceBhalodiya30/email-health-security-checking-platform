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
  DMARC_POLICY_CHANGED: "DMARC policy changed",
  FORGOTTEN_SERVICE: "Forgotten email service",
  RECOVERED: "Issue recovered",
  DMARC_READY_TO_ENFORCE: "Ready to enforce DMARC",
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
    title: "Not enough data yet",
    detail:
      "We need more DMARC reports before we can say whether it is safe to tighten your policy.",
  },
  ACTION_REQUIRED: {
    title: "Fix senders first",
    detail:
      "Some mail sent as your domain is failing checks. Tightening the policy now could block genuine store emails.",
  },
  READY_FOR_QUARANTINE: {
    title: "Ready to quarantine",
    detail:
      "Your genuine senders pass. You can move to quarantine so suspicious mail goes to spam.",
  },
  READY_FOR_REJECT: {
    title: "Ready to reject",
    detail:
      "Your genuine senders pass. You can move to reject so spoofed mail is refused outright.",
  },
};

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
