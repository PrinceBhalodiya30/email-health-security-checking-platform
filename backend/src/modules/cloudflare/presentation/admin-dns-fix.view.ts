import { Expose, Type } from 'class-transformer';

/** Response views for GET /admin/dns-fixes. Only exposed fields are serialised. */
export class AdminDnsFixCloudflareView {
  @Expose() connected!: boolean;
  @Expose() connectionCount!: number;
  @Expose() connectionLabel!: string | null;
  @Expose() zoneBound!: boolean;
  @Expose() zoneName!: string | null;
}

export class AdminDnsFixCheckView {
  @Expose() type!: 'SPF' | 'DKIM' | 'DMARC';
  @Expose() status!: string | null;
  @Expose() summary!: string | null;
  /** Records seen in the latest scan (long values are shortened). */
  @Expose() records!: string[];
}

export class AdminDnsFixScanView {
  @Expose() score!: number | null;
  @Expose() grade!: string | null;
  @Expose() scannedAt!: Date | null;
  @Expose()
  @Type(() => AdminDnsFixCheckView)
  checks!: AdminDnsFixCheckView[];
}

/** DMARC enforcement evidence the customer must approve (non-secret). */
export class AdminDnsFixEnforcementView {
  @Expose() policy!: 'quarantine' | 'reject';
  @Expose() snapshotId!: string;
  @Expose() readinessStatus!: string;
  @Expose() computedAt!: string;
}

export class AdminDnsFixItemView {
  @Expose() id!: string;
  @Expose() workspaceId!: string;
  @Expose() workspaceName!: string;
  @Expose() domainId!: string;
  @Expose() domain!: string;
  @Expose() status!: string;
  @Expose() requestNote!: string | null;
  @Expose() requestedBy!: string;
  @Expose() action!: string | null;
  @Expose() service!: string | null;
  @Expose() params!: unknown;
  @Expose() changes!: unknown;
  @Expose() resultNote!: string | null;
  @Expose() expiresAt!: Date | null;
  @Expose() createdAt!: Date;
  @Expose() decidedAt!: Date | null;
  @Expose() appliedAt!: Date | null;
  @Expose() adminApplyAuthorized!: boolean;
  @Expose() adminApplyAuthorizedAt!: Date | null;
  @Expose() appliedByStaff!: boolean;
  @Expose() domainVerified!: boolean;

  /** Linked Done for You job and its order state; null when the request is unlinked. */
  @Expose() serviceJobId!: string | null;
  @Expose() jobStatus!: string | null;
  @Expose() orderStatus!: string | null;
  /** DFY = open paid job; INACTIVE = linked job closed/unpaid; UNLINKED = never paid for. */
  @Expose() billing!: 'DFY' | 'INACTIVE' | 'UNLINKED';

  @Expose()
  @Type(() => AdminDnsFixEnforcementView)
  enforcement!: AdminDnsFixEnforcementView | null;

  @Expose()
  @Type(() => AdminDnsFixCloudflareView)
  cloudflare!: AdminDnsFixCloudflareView;

  @Expose()
  @Type(() => AdminDnsFixScanView)
  scan!: AdminDnsFixScanView | null;
}

export class AdminDnsFixListView {
  @Expose()
  @Type(() => AdminDnsFixItemView)
  items!: AdminDnsFixItemView[];

  @Expose() total!: number;
  @Expose() page!: number;
  @Expose() pageSize!: number;
  /** Number of requests per status for the current search (ignores the status filter). */
  @Expose() counts!: Record<string, number>;
}
