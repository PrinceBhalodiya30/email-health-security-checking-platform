/** Readiness only considers sender traffic from reports ending within this window. */
export const DMARC_READINESS_RECENT_DAYS = 30;
export const DMARC_READINESS_MIN_COVERAGE_DAYS = 7;
export const DMARC_READINESS_MIN_MESSAGES_DEFAULT = 100;

/** Sender-level alert thresholds (messages within ONE aggregate report window). */
export const DMARC_SENDER_FAILING_MIN_MESSAGES = 5;
export const DMARC_SENDER_FAILING_MIN_RATIO = 0.5;
export const DMARC_SPOOFING_MIN_FAILING_MESSAGES = 10;
export const DMARC_DELIVERY_FAILURE_MIN_MESSAGES = 5;
/** Reports whose window ended longer ago than this are history, not a live alert. */
export const DMARC_ALERT_MAX_REPORT_AGE_DAYS = 14;
export const DMARC_ALERT_MAX_SENDERS_PER_REPORT = 5;

/** Reverse-DNS (PTR) lookups are capped per import and time-boxed. */
export const MAX_PTR_LOOKUPS_PER_IMPORT = 10;
export const PTR_TIMEOUT_MS = 2000;
