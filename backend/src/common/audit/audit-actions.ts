/**
 * Registry of audit actions written to `audit_logs.action`.
 *
 * Convention for new actions: `<entity>.<verb_past>` in lower snake case
 * (e.g. `order.cancelled`). The LEGACY_* values predate the convention; they
 * stay unchanged because stored rows, admin filters and specs already use them.
 * Do not rename a stored value without a data migration.
 */
export const AuditAction = {
  // auth
  AUTH_MAGIC_LINK_VERIFIED: 'auth.magic_link_verified',
  AUTH_GOOGLE_OAUTH_VERIFIED: 'auth.google_oauth_verified',
  AUTH_LOGOUT: 'auth.logout',
  AUTH_REFRESH_TOKEN_REUSE_DETECTED: 'auth.refresh_token_reuse_detected',
  // user / workspace
  USER_ACCOUNT_DELETED: 'user.account_deleted',
  USER_DATA_EXPORTED: 'user.data_exported',
  WORKSPACE_DELETED: 'workspace.deleted',
  WORKSPACE_BRANDING_UPDATED: 'workspace.branding_updated',
  // domains
  DOMAIN_ADDED: 'domain.added',
  DOMAIN_REMOVED: 'domain.removed',
  DOMAIN_METADATA_UPDATED: 'domain.metadata_updated',
  DOMAIN_OWNERSHIP_VERIFIED: 'domain.ownership_verified',
  DOMAIN_VERIFICATION_CHALLENGE_ISSUED: 'domain.verification_challenge_issued',
  DOMAIN_VERIFICATION_CHALLENGE_REGENERATED:
    'domain.verification_challenge_regenerated',
  DOMAIN_VERIFICATION_LOST_SUSPENDED: 'domain.verification_lost_suspended',
  DOMAIN_TRUST_BADGE_ENABLED: 'domain.trust_badge_enabled',
  DOMAIN_TRUST_BADGE_DISABLED: 'domain.trust_badge_disabled',
  // scans / reports
  SCAN_CLAIMED: 'scan.claimed',
  SCAN_DELETED: 'scan.deleted',
  SCAN_CLAIM_REJECTED_ALREADY_OWNED: 'scan.claim_rejected_already_owned',
  SCAN_CLAIM_REJECTED_INVALID_CAPABILITY:
    'scan.claim_rejected_invalid_capability',
  REPORT_LINK_CREATED: 'report_link.created',
  REPORT_LINK_REVOKED: 'report_link.revoked',
  FIX_PLAN_EMAILED_TO_DEVELOPER: 'fix_plan.emailed_to_developer',
  // monitoring
  MONITORING_ENABLED: 'monitoring.enabled',
  MONITORING_DISABLED: 'monitoring.disabled',
  MONITORING_RUN_NOW: 'monitoring.run_now',
  MONITORING_SCHEDULE_UPDATED: 'monitoring.schedule_updated',
  MONITORING_LOOKALIKE_STATUS_UPDATED: 'monitoring.lookalike_status_updated',
  LOOKALIKE_WEEKLY_SCAN: 'lookalike.weekly_scan',
  // done for you / billing
  DONE_FOR_YOU_JOB_UPDATED: 'done_for_you.job_updated',
  DONE_FOR_YOU_JOB_AUTO_CLOSED: 'done_for_you.job_auto_closed',
  DONE_FOR_YOU_PAYMENT_MISMATCH: 'done_for_you.payment_mismatch',
  // admin
  ADMIN_USER_VIEWED: 'admin.user_viewed',
  ADMIN_USER_SUSPENDED: 'admin.user_suspended',
  ADMIN_USER_REACTIVATED: 'admin.user_reactivated',
  ADMIN_USER_DELETED: 'admin.user_deleted',
  ADMIN_USER_ROLE_UPDATED: 'admin.user_role_updated',
  ADMIN_USER_SESSIONS_REVOKED: 'admin.user_sessions_revoked',
  ADMIN_DOMAIN_VIEWED: 'admin.domain_viewed',
  ADMIN_DOMAIN_REMOVED: 'admin.domain_removed',
  ADMIN_DOMAIN_MONITORING_RESUMED: 'admin.domain_monitoring_resumed',
  ADMIN_DOMAIN_MONITORING_SUSPENDED: 'admin.domain_monitoring_suspended',
  ADMIN_DOMAIN_VERIFICATION_REVOKED: 'admin.domain_verification_revoked',
  ADMIN_SCAN_VIEWED: 'admin.scan_viewed',
  ADMIN_SCAN_RETRIED: 'admin.scan_retried',
  ADMIN_QUEUE_JOB_RETRIED: 'admin.queue_job_retried',
  ADMIN_NOTIFICATION_RETRIED: 'admin.notification_retried',
  ADMIN_DMARC_IMPORT_RETRIED: 'admin.dmarc_import_retried',
  ADMIN_DMARC_REPROCESS_REQUESTED: 'admin.dmarc_reprocess_requested',
  // cloudflare / dns (dotted)
  DNS_FIX_REQUESTED: 'dns_fix.requested',
  CLOUDFLARE_DNS_FIX_APPLIED: 'cloudflare.dns_fix_applied',
  CLOUDFLARE_DNS_FIX_FAILED: 'cloudflare.dns_fix_failed',
  CLOUDFLARE_DISCONNECTED: 'cloudflare.disconnected',
  // actions already present in live data / written by SQL procedures
  BILLING_QUANTITY_CHANGED: 'billing.quantity_changed',
  BILLING_QUANTITY_PAYMENT_REQUIRED: 'billing.quantity_payment_required',
  BILLING_CANCELED_IMMEDIATELY: 'billing.canceled_immediately',
  BILLING_CANCEL_AT_PERIOD_END: 'billing.cancel_at_period_end',
  BILLING_REACTIVATED: 'billing.reactivated',
  AUTH_ADMIN_SESSION_IDLE_TIMEOUT: 'auth.admin_session_idle_timeout',
  CLOUDFLARE_CONNECTED: 'cloudflare.connected',
  SCAN_SHARE_LINK_CREATED: 'scan.share_link_created',
  DNS_FIX_CLOSED: 'dns_fix.closed',
  DNS_FIX_OPENED_FOR_SERVICE_JOB: 'dns_fix.opened_for_service_job',
  USER_ANONYMISED: 'user.anonymised',
  RETENTION_POLICY_CHANGED: 'retention_policy.changed',
  SCAN_SHARE_LINKS_REVOKED: 'scan.share_links_revoked',
  /** Written by the retention purge itself; never purged. */
  AUDIT_PURGED: 'audit.purged',
  // --- LEGACY upper-case DNS action names (stored values; do not rename) ---
  LEGACY_SPF_ADD_SERVICE: 'SPF_ADD_SERVICE',
  LEGACY_SPF_USE_HOSTED: 'SPF_USE_HOSTED',
  LEGACY_DMARC_SET_POLICY: 'DMARC_SET_POLICY',
  LEGACY_DMARC_USE_HOSTED: 'DMARC_USE_HOSTED',
  LEGACY_DKIM_ADD_RECORD: 'DKIM_ADD_RECORD',
  LEGACY_CUSTOM_DNS_RECORD: 'CUSTOM_DNS_RECORD',
} as const;

export type AuditActionValue = (typeof AuditAction)[keyof typeof AuditAction];

/** New actions must match this; LEGACY_* keys are exempt. */
export const AUDIT_ACTION_PATTERN = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
