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
