import { JobsOptions } from 'bullmq';

export const DIAGNOSTICS_QUEUE = 'diagnostics';
export const PUBLIC_SCANS_QUEUE = 'public-scans';
export const MONITORING_QUEUE = 'monitoring';
/**
 * Scheduler ticks, recovery sweeps and hosted-DNS/look-alike maintenance run on
 * their own queue so a slow maintenance job can never sit in front of (or
 * occupy a worker slot needed by) a per-domain RUN_DOMAIN_CHECK job.
 */
export const MONITORING_MAINTENANCE_QUEUE = 'monitoring-maintenance';
export const NOTIFICATIONS_QUEUE = 'notifications';
export const DMARC_REPORTS_QUEUE = 'dmarc-reports';
export const RETENTION_QUEUE = 'retention';
export const CLOUDFLARE_QUEUE = 'cloudflare';
export const DONE_FOR_YOU_QUEUE = 'done-for-you';

/** Every registered BullMQ queue (keep in sync with QueueModule). */
export const ALL_QUEUE_NAMES = [
  PUBLIC_SCANS_QUEUE,
  MONITORING_QUEUE,
  MONITORING_MAINTENANCE_QUEUE,
  NOTIFICATIONS_QUEUE,
  DMARC_REPORTS_QUEUE,
  DIAGNOSTICS_QUEUE,
  RETENTION_QUEUE,
  CLOUDFLARE_QUEUE,
  DONE_FOR_YOU_QUEUE,
] as const;
export type KnownQueueName = (typeof ALL_QUEUE_NAMES)[number];

/** Worker liveness: the worker writes `<prefix><hostname>-<pid>` with a TTL. */
export const WORKER_HEARTBEAT_KEY_PREFIX = 'worker:heartbeat:';
export const WORKER_HEARTBEAT_INTERVAL_MS = 15_000;
export const WORKER_HEARTBEAT_TTL_SECONDS = 45;

export const DIAGNOSTICS_JOBS = {
  PING: 'diagnostics.ping',
  RECURRING_HEARTBEAT: 'diagnostics.heartbeat',
} as const;

export const PUBLIC_SCAN_JOBS = {
  RUN_PUBLIC_SCAN: 'public-scan.run',
  CLEANUP_EXPIRED_SCANS: 'public-scan.cleanup',
  RECOVER_QUEUED_SCANS: 'public-scan.recover-queued',
} as const;

export const MONITORING_JOBS = {
  SCAN_TICK: 'monitoring.scan-tick',
  RUN_DOMAIN_CHECK: 'monitoring.run-domain',
  VERIFICATION_RECHECK: 'monitoring.verification-recheck',
  RECOVER_STALE_RUNS: 'monitoring.recover-stale-runs',
  HOSTED_SPF_REFRESH: 'monitoring.hosted-spf-refresh',
  HOSTED_CONNECTION_CHECK: 'monitoring.hosted-connection-check',
  LOOKALIKE_WEEKLY_TICK: 'monitoring.lookalike-weekly-tick',
  LOOKALIKE_WEEKLY_DOMAIN: 'monitoring.lookalike-weekly-domain',
} as const;

export const NOTIFICATION_JOBS = {
  SEND_ALERT_EMAIL: 'notifications.send-alert-email',
  SEND_WEEKLY_SUMMARY: 'notifications.send-weekly-summary',
  SEND_WORKSPACE_INVITATION: 'notifications.send-workspace-invitation',
  RECOVER_PENDING: 'notifications.recover-pending',
} as const;

export const DMARC_REPORT_JOBS = {
  PROCESS_IMPORT: 'dmarc-reports.process-import',
  PURGE_EXPIRED: 'dmarc-reports.purge-expired',
  RECOVER_STUCK_IMPORTS: 'dmarc-reports.recover-stuck-imports',
  REPROCESS_DOMAIN: 'dmarc-reports.reprocess-domain',
} as const;

export const DONE_FOR_YOU_JOBS = {
  SEND_STATUS_EMAIL: 'done-for-you.send-status-email',
  RUN_FOLLOW_UP_SCAN: 'done-for-you.run-follow-up-scan',
  SWEEP: 'done-for-you.sweep',
} as const;

/** One automated verification scan this long after a Done for You job is completed. */
export const DONE_FOR_YOU_FOLLOW_UP_DELAY_MS = 7 * 24 * 3_600_000;
export const DONE_FOR_YOU_FOLLOW_UP_TIMEOUT_MS = 180_000;
export const DONE_FOR_YOU_EMAIL_TIMEOUT_MS = 30_000;
export const DONE_FOR_YOU_SWEEP_TIMEOUT_MS = 120_000;

export const CLOUDFLARE_JOBS = {
  VERIFY_CHANGE: 'cloudflare.verify-change',
} as const;

/**
 * Re-check of a DNS change that Cloudflare accepted but could not be confirmed
 * yet. Six attempts with exponential backoff (30s, 1m, 2m, 4m, 8m) cover the
 * usual propagation window (~15 minutes) and then stop.
 */
export const CLOUDFLARE_VERIFY_ATTEMPTS = 6;
export const CLOUDFLARE_VERIFY_BACKOFF_MS = 30_000;
export const CLOUDFLARE_VERIFY_TIMEOUT_MS = 60_000;

export const RETENTION_JOBS = {
  PURGE: 'retention.purge',
} as const;

export const RETENTION_JOB_TIMEOUT_MS = 10 * 60_000;

/** One report: parse, duplicate check, persist, aggregate senders, readiness. */
export const DMARC_IMPORT_JOB_TIMEOUT_MS = 120_000;
/** Purge, stuck-import recovery and domain reprocess batches. */
export const DMARC_BATCH_JOB_TIMEOUT_MS = 5 * 60_000;
/** Weekly summary and pending-notification recovery sweep many recipients. */
export const NOTIFICATION_BATCH_JOB_TIMEOUT_MS = 5 * 60_000;

export const DEFAULT_WORKER_CONCURRENCY = 5;

/**
 * Recurring job scheduler IDs and the queue each lives on. This is the single
 * source of truth for "which schedulers must exist": the worker registers them,
 * the deep health check asserts them, and registration removes any scheduler on
 * these queues that is not listed here (orphans from renamed/moved jobs).
 */
export const DIAGNOSTICS_HEARTBEAT_SCHEDULER_ID =
  'diagnostics-heartbeat-scheduler';
export const PUBLIC_SCANS_RECOVERY_SCHEDULER_ID =
  'public-scans-queued-recovery-scheduler';
export const PUBLIC_SCANS_CLEANUP_SCHEDULER_ID =
  'public-scans-cleanup-scheduler';
export const MONITORING_SCAN_TICK_SCHEDULER_ID =
  'monitoring-scan-tick-scheduler';
export const VERIFICATION_RECHECK_SCHEDULER_ID =
  'verification-recheck-scheduler';
export const MONITORING_RECOVERY_SCHEDULER_ID = 'monitoring-recovery-scheduler';
export const WEEKLY_SUMMARY_SCHEDULER_ID = 'weekly-summary-scheduler';
export const NOTIFICATION_RECOVERY_SCHEDULER_ID =
  'notification-recovery-scheduler';
export const DMARC_PURGE_SCHEDULER_ID = 'dmarc-purge-scheduler';
export const DMARC_RECOVERY_SCHEDULER_ID = 'dmarc-recovery-scheduler';
export const RETENTION_PURGE_SCHEDULER_ID = 'retention-purge-scheduler';
export const HOSTED_SPF_REFRESH_SCHEDULER_ID = 'hosted-spf-refresh-scheduler';
export const HOSTED_CONNECTION_SCHEDULER_ID = 'hosted-connection-scheduler';
export const DONE_FOR_YOU_SWEEP_SCHEDULER_ID = 'done-for-you-sweep-scheduler';
export const LOOKALIKE_WEEKLY_SCHEDULER_ID = 'lookalike-weekly-scheduler';

export const EXPECTED_SCHEDULER_IDS_BY_QUEUE: Record<
  KnownQueueName,
  readonly string[]
> = {
  [DIAGNOSTICS_QUEUE]: [DIAGNOSTICS_HEARTBEAT_SCHEDULER_ID],
  [PUBLIC_SCANS_QUEUE]: [
    PUBLIC_SCANS_CLEANUP_SCHEDULER_ID,
    PUBLIC_SCANS_RECOVERY_SCHEDULER_ID,
  ],
  [MONITORING_QUEUE]: [],
  [MONITORING_MAINTENANCE_QUEUE]: [
    MONITORING_SCAN_TICK_SCHEDULER_ID,
    VERIFICATION_RECHECK_SCHEDULER_ID,
    MONITORING_RECOVERY_SCHEDULER_ID,
    HOSTED_SPF_REFRESH_SCHEDULER_ID,
    HOSTED_CONNECTION_SCHEDULER_ID,
    LOOKALIKE_WEEKLY_SCHEDULER_ID,
  ],
  [NOTIFICATIONS_QUEUE]: [
    WEEKLY_SUMMARY_SCHEDULER_ID,
    NOTIFICATION_RECOVERY_SCHEDULER_ID,
  ],
  [DMARC_REPORTS_QUEUE]: [
    DMARC_PURGE_SCHEDULER_ID,
    DMARC_RECOVERY_SCHEDULER_ID,
  ],
  [RETENTION_QUEUE]: [RETENTION_PURGE_SCHEDULER_ID],
  [CLOUDFLARE_QUEUE]: [],
  [DONE_FOR_YOU_QUEUE]: [DONE_FOR_YOU_SWEEP_SCHEDULER_ID],
};
export const DEFAULT_JOB_TIMEOUT_MS = 30_000;
export const PUBLIC_SCAN_JOB_TIMEOUT_MS = 120_000;
/**
 * A monitoring run performs a full scan (measured: median ~7s, up to ~20s, more
 * when DNS/TLS probes are slow). It must not be shorter than a scan, and must
 * not exceed the per-domain Redis lock (120s) or a second run could start
 * while the first is still going.
 */
export const MONITORING_RUN_JOB_TIMEOUT_MS = 120_000;
/**
 * Per-domain run lock TTL. Must outlast the job timeout: the timeout does not
 * cancel the underlying scan, so a retry must still see the lock held rather
 * than running a second scan in parallel.
 */
export const MONITORING_DOMAIN_LOCK_TTL_MS = MONITORING_RUN_JOB_TIMEOUT_MS * 2;

/**
 * Conservative defaults suitable for DNS and external provider limits.
 */
export const DEFAULT_QUEUE_JOB_OPTIONS: JobsOptions = {
  attempts: 3,
  backoff: {
    type: 'exponential',
    delay: 2_000,
  },
  removeOnComplete: {
    age: 3_600,
    count: 500,
  },
  removeOnFail: {
    age: 7 * 24 * 3_600,
    count: 1_000,
  },
};
