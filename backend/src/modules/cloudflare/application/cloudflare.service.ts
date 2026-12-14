import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { openSecret, sealSecret } from '../../../common/crypto/secret-box';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DNS_RESOLVER,
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { HostedDnsService } from '../../hosted-dns/application/hosted-dns.service';
import {
  SPF_LOOKUP_LIMIT,
  SPF_SERVICES,
  SpfError,
  countSpfLookups,
} from '../../hosted-dns/domain/spf-builder';
import { WorkspaceAccessService } from '../../workspaces/application/workspace-access.service';
import {
  CLOUDFLARE_API,
  CfZone,
  CloudflareApi,
  CloudflareApiError,
} from '../infrastructure/cloudflare-api';
import {
  CfRecord,
  FixPlan,
  PlanOp,
  VerificationResult,
  comparePublicDns,
  planDmarcHosted,
  planSpfHosted,
  planSpfInclude,
  verifyApplied,
} from './cloudflare-fix.logic';

export const CLOUDFLARE_ACTIONS = [
  'SPF_ADD_SERVICE',
  'SPF_USE_HOSTED',
  'DMARC_USE_HOSTED',
] as const;
export type CloudflareAction = (typeof CLOUDFLARE_ACTIONS)[number];

export interface FixRequest {
  action: CloudflareAction;
  service?: string;
}

export type ChangeStatus =
  'PENDING' | 'VERIFIED' | 'VERIFICATION_PENDING' | 'FAILED';

/** An in-flight apply older than this is treated as interrupted. */
const STALE_PENDING_MS = 2 * 60_000;
const VERIFY_RETRY_DELAY_MS = 800;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The domain lives in the zone when it is the zone apex or a subdomain of it. */
export function zoneCoversDomain(zoneName: string, domain: string): boolean {
  const z = zoneName.toLowerCase();
  const d = domain.toLowerCase();
  return d === z || d.endsWith(`.${z}`);
}

export interface Permissions {
  dnsRead: boolean;
  /** null = Cloudflare did not say; it is confirmed when a change is applied. */
  dnsEdit: boolean | null;
}

@Injectable()
export class CloudflareService {
  private readonly logger = new Logger(CloudflareService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: WorkspaceAccessService,
    private readonly config: ConfigService,
    private readonly hosted: HostedDnsService,
    @Inject(CLOUDFLARE_API) private readonly api: CloudflareApi,
    @Inject(DNS_RESOLVER) private readonly resolver: DnsResolver,
    @Optional() private readonly rateLimit?: RateLimitService,
  ) {}

  private key(): Buffer {
    const raw = (
      this.config.get<string>('CLOUDFLARE_TOKEN_ENCRYPTION_KEY') ?? ''
    ).trim();
    if (!raw) {
      throw new ServiceUnavailableException(
        'Cloudflare integration is not configured on this server.',
      );
    }
    return Buffer.from(raw, 'base64');
  }

  private configured(): boolean {
    return Boolean(
      (this.config.get<string>('CLOUDFLARE_TOKEN_ENCRYPTION_KEY') ?? '').trim(),
    );
  }

  private async adminOf(userId: string, workspaceId: string) {
    const membership = await this.access.assertMembership(userId, workspaceId);
    this.access.assertCanAdmin(membership);
  }

  /** Per-user throttle for endpoints that call Cloudflare. */
  async limit(
    scope: string,
    userId: string,
    max: number,
    windowSeconds = 3600,
  ): Promise<void> {
    if (!this.rateLimit) return;
    const r = await this.rateLimit.consume(
      `ratelimit:cloudflare:${scope}:${userId}`,
      max,
      windowSeconds,
    );
    if (!r.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: 'Too many Cloudflare requests. Please try again later.',
          retryAfterSeconds: r.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }

  // ---- connection -----------------------------------------------------

  private async activeConnection(workspaceId: string) {
    const row = await this.prisma.cloudflare_connections.findUnique({
      where: { workspace_id: workspaceId },
    });
    return row && row.status === 'ACTIVE' && !row.revoked_at ? row : null;
  }

  async status(userId: string, workspaceId: string) {
    await this.access.assertMembership(userId, workspaceId);
    const row = await this.activeConnection(workspaceId);
    return {
      configured: this.configured(),
      connected: Boolean(row),
      tokenLast4: row?.token_last4 ?? null,
      lastVerifiedAt: row?.last_verified_at ?? null,
    };
  }

  /** Connection plus the zone bound to one domain. Never returns the token. */
  async domainState(userId: string, domainId: string) {
    const workspaceId = await this.access.getWorkspaceIdForDomain(
      userId,
      domainId,
    );
    if (!workspaceId) throw new NotFoundException('Domain not found.');
    const membership = await this.access.assertMembership(userId, workspaceId);
    this.access.assertCanView(membership);
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, workspace_id: workspaceId, deleted_at: null },
      select: { id: true, name: true, verification_status: true },
    });
    if (!domain) throw new NotFoundException('Domain not found.');
    const conn = await this.activeConnection(workspaceId);
    const zone = conn
      ? await this.prisma.cloudflare_domain_zones.findUnique({
          where: { domain_id: domainId },
        })
      : null;
    return {
      configured: this.configured(),
      connected: Boolean(conn),
      tokenLast4: conn?.token_last4 ?? null,
      lastVerifiedAt: conn?.last_verified_at ?? null,
      domainName: domain.name.toLowerCase(),
      domainVerified: domain.verification_status === 'VERIFIED',
      zone: zone
        ? {
            zoneId: zone.zone_id,
            zoneName: zone.zone_name,
            verifiedAt: zone.verified_at,
          }
        : null,
    };
  }

  async connect(userId: string, workspaceId: string, token: string) {
    await this.adminOf(userId, workspaceId);
    await this.limit('connect', userId, 10);
    const key = this.key();
    const zones = await this.wrap(async () => {
      if (!(await this.api.verifyToken(token))) {
        throw new BadRequestException(
          'Cloudflare rejected this API token. Check it is active and copied in full.',
        );
      }
      try {
        return await this.api.listZones(token);
      } catch (e) {
        if (
          e instanceof CloudflareApiError &&
          (e.status === 401 || e.status === 403)
        ) {
          throw new UnprocessableEntityException(
            'The token is valid but cannot list zones. Add Zone → Zone → Read for the zone you want to fix.',
          );
        }
        throw e;
      }
    });
    if (zones.length === 0) {
      throw new UnprocessableEntityException(
        'The token is valid but has no accessible zones. Grant it Zone → DNS → Edit on the zone you want to fix.',
      );
    }
    const sealed = sealSecret(token, key);
    const now = new Date();
    const data = {
      token_ciphertext: sealed.ciphertext,
      token_iv: sealed.iv,
      token_tag: sealed.tag,
      token_last4: token.slice(-4),
      last_verified_at: now,
      permissions_checked_at: null,
      revoked_at: null,
      status: 'ACTIVE' as const,
    };
    await this.prisma.cloudflare_connections.upsert({
      where: { workspace_id: workspaceId },
      create: {
        ...data,
        workspace_id: workspaceId,
        created_by_user_id: userId,
      },
      update: { ...data, created_by_user_id: userId },
    });
    await this.audit(userId, 'cloudflare.connected', workspaceId, {
      workspaceId,
      tokenLast4: token.slice(-4),
      accessibleZones: zones.length,
    });
    return {
      ...(await this.status(userId, workspaceId)),
      accessibleZones: zones.length,
    };
  }

  /**
   * Wipes the secret and the zone bindings but keeps the connection row, so
   * DNS change history and audit records stay intact.
   */
  async disconnect(userId: string, workspaceId: string) {
    await this.adminOf(userId, workspaceId);
    const row = await this.prisma.cloudflare_connections.findUnique({
      where: { workspace_id: workspaceId },
    });
    if (row) {
      await this.prisma.$transaction([
        this.prisma.cloudflare_domain_zones.deleteMany({
          where: { connection_id: row.id },
        }),
        this.prisma.cloudflare_connections.update({
          where: { id: row.id },
          data: {
            status: 'REVOKED',
            revoked_at: new Date(),
            token_ciphertext: null,
            token_iv: null,
            token_tag: null,
            token_last4: null,
          },
        }),
      ]);
    }
    await this.audit(userId, 'cloudflare.disconnected', workspaceId, {
      workspaceId,
    });
    return { connected: false };
  }

  private async token(workspaceId: string): Promise<string> {
    const row = await this.activeConnection(workspaceId);
    if (!row || !row.token_ciphertext || !row.token_iv || !row.token_tag) {
      throw new ConflictException(
        'Connect a Cloudflare API token for this workspace first.',
      );
    }
    try {
      return openSecret(
        {
          ciphertext: row.token_ciphertext,
          iv: row.token_iv,
          tag: row.token_tag,
        },
        this.key(),
      );
    } catch (e) {
      if (e instanceof ServiceUnavailableException) throw e;
      throw new ServiceUnavailableException(
        'The stored Cloudflare token could not be decrypted. Reconnect it.',
      );
    }
  }

  // ---- domains and zones ----------------------------------------------

  /** Only a verified domain of the caller's own workspace may be changed. */
  private async ownedDomain(userId: string, domainId: string) {
    const workspaceId = await this.access.getWorkspaceIdForDomain(
      userId,
      domainId,
    );
    if (!workspaceId) throw new NotFoundException('Domain not found.');
    await this.adminOf(userId, workspaceId);
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, workspace_id: workspaceId, deleted_at: null },
      select: { id: true, name: true, verification_status: true },
    });
    if (!domain) throw new NotFoundException('Domain not found.');
    if (domain.verification_status !== 'VERIFIED') {
      throw new ConflictException(
        'Verify ownership of this domain before changing its DNS.',
      );
    }
    return {
      workspaceId,
      domain: { id: domain.id, name: domain.name.toLowerCase() },
    };
  }

  /** Domain must belong to the workspace and be verified; no user check here. */
  private async verifiedDomainIn(workspaceId: string, domainId: string) {
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, workspace_id: workspaceId, deleted_at: null },
      select: { id: true, name: true, verification_status: true },
    });
    if (!domain) throw new NotFoundException('Domain not found.');
    if (domain.verification_status !== 'VERIFIED') {
      throw new ConflictException(
        'Verify ownership of this domain before changing its DNS.',
      );
    }
    return { id: domain.id, name: domain.name.toLowerCase() };
  }

  /** Zones the token can see that could hold this domain. */
  async zonesFor(userId: string, domainId: string) {
    const { workspaceId, domain } = await this.ownedDomain(userId, domainId);
    await this.limit('zones', userId, 60);
    const token = await this.token(workspaceId);
    const all = await this.wrap(() => this.api.listZones(token));
    const bound = await this.prisma.cloudflare_domain_zones.findUnique({
      where: { domain_id: domain.id },
    });
    return {
      accessibleZones: all.length,
      selectedZoneId: bound?.zone_id ?? null,
      zones: all
        .filter((z) => zoneCoversDomain(z.name, domain.name))
        .map((z) => ({ id: z.id, name: z.name, status: z.status ?? null })),
    };
  }

  /**
   * Proves what the token can do on this zone with real requests. Read access
   * is proven by a read. Edit access is probed with a request Cloudflare
   * authorises before it validates (and which can never create a record); if
   * that is inconclusive it stays unknown and the first real change decides.
   */
  private async permissionsOf(
    token: string,
    zone: CfZone,
  ): Promise<Permissions> {
    try {
      await this.api.listRecords(token, zone.id, 'TXT', zone.name);
    } catch (e) {
      if (
        e instanceof CloudflareApiError &&
        (e.status === 401 || e.status === 403)
      ) {
        return { dnsRead: false, dnsEdit: false };
      }
      throw e;
    }
    return {
      dnsRead: true,
      dnsEdit: await this.api.probeDnsEdit(token, zone.id),
    };
  }

  async selectZone(userId: string, domainId: string, zoneId: string) {
    const { workspaceId, domain } = await this.ownedDomain(userId, domainId);
    await this.limit('select-zone', userId, 30);
    const token = await this.token(workspaceId);
    const conn = await this.activeConnection(workspaceId);
    if (!conn) {
      throw new ConflictException('Connect Cloudflare first.');
    }
    const { zone, permissions } = await this.wrap(async () => {
      const z = await this.api.getZone(token, zoneId);
      if (!z) {
        throw new NotFoundException(
          'That zone is not accessible with the connected token.',
        );
      }
      return { zone: z, permissions: await this.permissionsOf(token, z) };
    });
    if (zone.id !== zoneId) {
      throw new BadGatewayException('Cloudflare returned an unexpected zone.');
    }
    // The zone must actually contain this domain: a customer cannot attach
    // someone else's zone (or an unrelated one) to a domain they own.
    if (!zoneCoversDomain(zone.name, domain.name)) {
      throw new UnprocessableEntityException(
        `The zone ${zone.name} does not contain ${domain.name}.`,
      );
    }
    if (zone.status && zone.status !== 'active') {
      throw new UnprocessableEntityException(
        `The zone ${zone.name} is not active in Cloudflare yet (status: ${zone.status}).`,
      );
    }
    if (!permissions.dnsRead) {
      throw new UnprocessableEntityException(
        'The token cannot read DNS records for this zone. Add Zone → DNS → Edit for it.',
      );
    }
    if (permissions.dnsEdit === false) {
      throw new UnprocessableEntityException(
        'The token can only read DNS for this zone. Add Zone → DNS → Edit to apply fixes.',
      );
    }
    await this.prisma.cloudflare_domain_zones.upsert({
      where: { domain_id: domain.id },
      create: {
        domain_id: domain.id,
        connection_id: conn.id,
        workspace_id: workspaceId,
        zone_id: zone.id,
        zone_name: zone.name,
        selected_by_user_id: userId,
      },
      update: {
        connection_id: conn.id,
        zone_id: zone.id,
        zone_name: zone.name,
        selected_by_user_id: userId,
        verified_at: new Date(),
      },
    });
    await this.prisma.cloudflare_connections.update({
      where: { id: conn.id },
      data: { permissions_checked_at: new Date() },
    });
    await this.audit(userId, 'cloudflare.zone_selected', domain.id, {
      domainId: domain.id,
      zoneId: zone.id,
      zoneName: zone.name,
      dnsEdit: permissions.dnsEdit,
    });
    return {
      zone: { zoneId: zone.id, zoneName: zone.name },
      permissions,
    };
  }

  /**
   * The zone bound to this domain, re-checked against Cloudflare on every use.
   * A stale or swapped binding stops the operation instead of being trusted.
   */
  private async boundZone(
    token: string,
    workspaceId: string,
    domain: { id: string; name: string },
  ): Promise<CfZone> {
    const bound = await this.prisma.cloudflare_domain_zones.findUnique({
      where: { domain_id: domain.id },
    });
    if (!bound || bound.workspace_id !== workspaceId) {
      throw new ConflictException(
        'Select the Cloudflare zone for this domain first.',
      );
    }
    const zone = await this.api.getZone(token, bound.zone_id);
    if (
      !zone ||
      zone.id !== bound.zone_id ||
      zone.name !== bound.zone_name.toLowerCase() ||
      !zoneCoversDomain(zone.name, domain.name)
    ) {
      throw new ConflictException(
        'The selected Cloudflare zone changed or is no longer accessible. Select the zone again.',
      );
    }
    return zone;
  }

  // ---- planning --------------------------------------------------------

  private queriesFor(
    action: CloudflareAction,
    domainName: string,
  ): Array<[string, string]> {
    return action === 'DMARC_USE_HOSTED'
      ? [
          ['CNAME', `_dmarc.${domainName}`],
          ['TXT', `_dmarc.${domainName}`],
        ]
      : [['TXT', domainName]];
  }

  /** Every record at the names a fix may touch (and nothing else). */
  private async snapshot(
    token: string,
    zoneId: string,
    action: CloudflareAction,
    domainName: string,
  ): Promise<CfRecord[]> {
    const out: CfRecord[] = [];
    for (const [type, name] of this.queriesFor(action, domainName)) {
      const rows = await this.api.listRecords(token, zoneId, type, name);
      out.push(
        ...rows.filter((r) => r.name.toLowerCase() === name && r.type === type),
      );
    }
    return out;
  }

  private async buildPlan(
    domain: { id: string; name: string },
    req: FixRequest,
    snap: CfRecord[],
  ): Promise<FixPlan> {
    if (req.action === 'DMARC_USE_HOSTED') {
      return planDmarcHosted(
        domain.name,
        snap,
        await this.hostedHost(domain.id, 'DMARC'),
      );
    }
    let plan: FixPlan;
    if (req.action === 'SPF_USE_HOSTED') {
      plan = planSpfHosted(
        domain.name,
        snap,
        await this.hostedHost(domain.id, 'SPF'),
      );
    } else {
      const svc = req.service ? SPF_SERVICES[req.service] : undefined;
      if (!svc)
        throw new BadRequestException('Choose a supported sending service.');
      plan = planSpfInclude(domain.name, snap, svc.include);
    }
    const change = plan.changes[0];
    const spfAfter = change && change.op !== 'noop' ? change.after : null;
    // Never publish an SPF record we could not prove is within the lookup limit.
    if (!plan.blocked && spfAfter && req.action === 'SPF_ADD_SERVICE') {
      try {
        const lookups = await countSpfLookups(this.resolver, spfAfter);
        if (lookups > SPF_LOOKUP_LIMIT) {
          plan = {
            blocked: `The result would need ${lookups} DNS lookups; the SPF limit is ${SPF_LOOKUP_LIMIT}. Use hosted SPF instead.`,
            changes: [],
          };
        }
      } catch (e) {
        if (e instanceof SpfError) {
          plan = {
            blocked: `Could not verify the SPF lookup limit: ${e.message}`,
            changes: [],
          };
        } else throw e;
      }
    }
    return plan;
  }

  private async hostedHost(
    domainId: string,
    kind: 'DMARC' | 'SPF',
  ): Promise<string> {
    const row = await this.prisma.hosted_dns_records.findUnique({
      where: { domain_id_kind: { domain_id: domainId, kind } },
    });
    if (!row || row.disabled_at) {
      throw new ConflictException(
        `Create the hosted ${kind} record for this domain first.`,
      );
    }
    return this.hosted.hostFor(row.hosted_label, kind);
  }

  /** Maps Cloudflare failures to customer-safe errors (no upstream detail). */
  private async wrap<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof CloudflareApiError) throw this.mapApiError(e);
      throw e;
    }
  }

  private mapApiError(e: CloudflareApiError): HttpException {
    if (e.status === 401 || e.status === 403) {
      return new UnprocessableEntityException(
        'Cloudflare denied access. Check the token permissions (Zone → DNS → Edit) and that it covers this zone.',
      );
    }
    if (e.status === 429) {
      return new HttpException(
        'Cloudflare is rate limiting requests. Please try again in a minute.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (e.kind === 'TIMEOUT') {
      return new GatewayTimeoutException('Cloudflare did not respond in time.');
    }
    if (e.status === 400 || e.status === 409) {
      return new UnprocessableEntityException(
        'Cloudflare rejected the DNS change.',
      );
    }
    return new BadGatewayException('Cloudflare returned an error.');
  }

  /**
   * Read-only preview using the workspace's stored token. Callers must have
   * authorised the caller already (workspace admin, or platform staff acting
   * on a customer's help request). The token is never returned.
   */
  async planFor(workspaceId: string, domainId: string, req: FixRequest) {
    const domain = await this.verifiedDomainIn(workspaceId, domainId);
    const token = await this.token(workspaceId);
    return this.wrap(async () => {
      const zone = await this.boundZone(token, workspaceId, domain);
      const snap = await this.snapshot(token, zone.id, req.action, domain.name);
      const plan = await this.buildPlan(domain, req, snap);
      return { zone: zone.name, ...plan };
    });
  }

  // ---- applying --------------------------------------------------------

  /**
   * Recomputes the plan at apply time (a stale preview is never trusted),
   * takes a database-enforced per-domain lock, writes, re-reads Cloudflare to
   * verify, and records the outcome. Writes are never retried.
   */
  async applyFor(
    workspaceId: string,
    domainId: string,
    req: FixRequest,
    actor: { userId: string; proposalId?: string; proposedBy?: string },
    expectedChanges?: unknown,
  ) {
    const domain = await this.verifiedDomainIn(workspaceId, domainId);
    const token = await this.token(workspaceId);
    const { zone, plan, before } = await this.wrap(async () => {
      const z = await this.boundZone(token, workspaceId, domain);
      const snap = await this.snapshot(token, z.id, req.action, domain.name);
      return {
        zone: z,
        before: snap,
        plan: await this.buildPlan(domain, req, snap),
      };
    });
    if (plan.blocked) throw new UnprocessableEntityException(plan.blocked);
    if (
      expectedChanges !== undefined &&
      JSON.stringify(expectedChanges) !== JSON.stringify(plan.changes)
    ) {
      throw new ConflictException(
        'Your DNS changed since this fix was proposed. Ask support to propose it again.',
      );
    }
    if (plan.changes.every((c) => c.op === 'noop')) {
      return {
        id: null,
        status: 'UNCHANGED' as const,
        applied: 0,
        changes: plan.changes,
        verification: null,
      };
    }

    const change = await this.claim(
      workspaceId,
      domain.id,
      zone,
      req,
      actor,
      plan,
    );
    // What we actually wrote, including ids of records we created.
    const written: Array<PlanOp & { recordId?: string | null }> = [];
    let outcomeUnknown = false;
    try {
      for (const c of plan.changes) {
        if (c.op === 'create') {
          const created = await this.api.createRecord(token, zone.id, {
            type: c.type,
            name: c.name,
            content: c.after,
          });
          written.push({ ...c, recordId: created?.id ?? null });
        } else if (c.op === 'update') {
          await this.api.updateRecordContent(
            token,
            zone.id,
            c.recordId,
            c.after,
          );
          written.push(c);
        } else {
          written.push(c);
        }
      }
    } catch (e) {
      const ambiguous =
        e instanceof CloudflareApiError &&
        (e.kind === 'TIMEOUT' || e.kind === 'NETWORK' || e.status >= 500);
      if (!ambiguous) {
        const partial = written.filter((w) => w.op !== 'noop').length;
        return this.fail(change.id, actor.userId, domain.id, e, partial);
      }
      outcomeUnknown = true;
    }

    // Re-read Cloudflare and compare with what we meant to write.
    let verification: VerificationResult | null = null;
    let after: CfRecord[] = [];
    let readFailed = false;
    try {
      ({ verification, after } = await this.reread(
        token,
        zone.id,
        req,
        domain.name,
        plan,
        before,
      ));
      if (!verification.verified) {
        await sleep(VERIFY_RETRY_DELAY_MS);
        ({ verification, after } = await this.reread(
          token,
          zone.id,
          req,
          domain.name,
          plan,
          before,
        ));
      }
    } catch {
      readFailed = true;
    }

    if (verification?.verified) {
      verification = {
        ...verification,
        publicDns: await this.publicDns(plan.changes),
      };
    }

    let status: ChangeStatus;
    let error: string | null = null;
    if (verification?.verified && verification.unrelatedUnchanged) {
      status = 'VERIFIED';
    } else if (readFailed || !verification) {
      status = 'VERIFICATION_PENDING';
      error =
        'The change was sent, but Cloudflare could not be re-read to confirm it.';
    } else if (
      outcomeUnknown &&
      verifyApplied([], before, after).unrelatedUnchanged
    ) {
      // The write errored ambiguously and Cloudflare shows no difference at
      // all: nothing was applied.
      status = 'FAILED';
      error = 'Cloudflare did not confirm the change and nothing was modified.';
    } else {
      status = 'VERIFICATION_PENDING';
      error =
        verification.problems.join(' ').slice(0, 500) ||
        'The result could not be confirmed. Check the record in Cloudflare.';
    }
    return this.finish(
      change.id,
      actor.userId,
      domain.id,
      status,
      error,
      verification,
      written.length > 0 ? written : plan.changes,
      req,
    );
  }

  /** Best-effort look at what public DNS serves now; never throws. */
  private async publicDns(changes: PlanOp[]) {
    const served = new Map<string, string[]>();
    for (const c of changes) {
      if (c.op === 'noop') continue;
      try {
        if (c.type === 'TXT') {
          const rows = await this.resolver.resolveTxt(c.name, 3000);
          served.set(
            `${c.type} ${c.name}`,
            rows.map((chunks) => chunks.join('')),
          );
        } else if (c.type === 'CNAME') {
          served.set(
            `${c.type} ${c.name}`,
            await this.resolver.resolveCname(c.name, 3000),
          );
        }
      } catch (e) {
        // NXDOMAIN / no data right after a change means "not served yet".
        if (e instanceof DnsLookupError) served.set(`${c.type} ${c.name}`, []);
      }
    }
    return comparePublicDns(changes, served);
  }

  private async reread(
    token: string,
    zoneId: string,
    req: FixRequest,
    domainName: string,
    plan: FixPlan,
    before: CfRecord[],
  ): Promise<{ verification: VerificationResult; after: CfRecord[] }> {
    const after = await this.snapshot(token, zoneId, req.action, domainName);
    return { verification: verifyApplied(plan.changes, before, after), after };
  }

  /** Takes the per-domain lock; the unique partial index makes it atomic. */
  private async claim(
    workspaceId: string,
    domainId: string,
    zone: CfZone,
    req: FixRequest,
    actor: { userId: string; proposalId?: string },
    plan: FixPlan,
  ) {
    await this.prisma.cloudflare_dns_changes.updateMany({
      where: {
        domain_id: domainId,
        status: 'PENDING',
        created_at: { lt: new Date(Date.now() - STALE_PENDING_MS) },
      },
      data: {
        status: 'VERIFICATION_PENDING',
        error: 'Interrupted before the result could be confirmed.',
        completed_at: new Date(),
      },
    });
    try {
      return await this.prisma.cloudflare_dns_changes.create({
        data: {
          workspace_id: workspaceId,
          domain_id: domainId,
          applied_by_user_id: actor.userId,
          proposal_id: actor.proposalId ?? null,
          zone_id: zone.id,
          zone_name: zone.name,
          action: req.action,
          service: req.service ?? null,
          changes: plan.changes,
          status: 'PENDING',
        },
      });
    } catch (e) {
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        throw new ConflictException(
          'Another DNS change for this domain is already in progress.',
        );
      }
      throw e;
    }
  }

  private async fail(
    changeId: string,
    userId: string,
    domainId: string,
    e: unknown,
    writesDone: number,
  ): Promise<never> {
    const mapped = e instanceof CloudflareApiError ? this.mapApiError(e) : null;
    const message = (
      mapped ? mapped.message : 'The change could not be applied.'
    ).slice(0, 300);
    await this.prisma.cloudflare_dns_changes.update({
      where: { id: changeId },
      data: {
        status: writesDone > 0 ? 'VERIFICATION_PENDING' : 'FAILED',
        error:
          writesDone > 0
            ? `Partly applied: ${message} Check the records in Cloudflare.`
            : message,
        completed_at: new Date(),
      },
    });
    await this.audit(userId, 'cloudflare.dns_fix_failed', domainId, {
      domainId,
      changeId,
      message,
    });
    this.logger.warn(`Cloudflare apply failed for change ${changeId}`);
    throw mapped ?? e;
  }

  private async finish(
    changeId: string,
    userId: string,
    domainId: string,
    status: ChangeStatus,
    error: string | null,
    verification: VerificationResult | null,
    changes: PlanOp[],
    req: FixRequest,
  ) {
    const row = await this.prisma.cloudflare_dns_changes.update({
      where: { id: changeId },
      data: {
        status,
        error,
        changes: changes,
        verification: verification
          ? (verification as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
        verified_at: status === 'VERIFIED' ? new Date() : null,
        completed_at: new Date(),
      },
    });
    const action = req.action;
    await this.audit(userId, 'cloudflare.dns_fix_applied', domainId, {
      domainId,
      changeId,
      action,
      service: req.service ?? null,
      status,
      changes,
    });
    if (status === 'FAILED') {
      throw new BadGatewayException(
        error ?? 'Cloudflare did not apply the change.',
      );
    }
    return {
      id: row.id,
      status,
      applied: changes.filter((c) => c.op !== 'noop').length,
      changes,
      verification,
      note: error,
    };
  }

  async plan(userId: string, domainId: string, req: FixRequest) {
    const { workspaceId, domain } = await this.ownedDomain(userId, domainId);
    await this.limit('plan', userId, 60);
    return this.planFor(workspaceId, domain.id, req);
  }

  async apply(userId: string, domainId: string, req: FixRequest) {
    const { workspaceId, domain } = await this.ownedDomain(userId, domainId);
    await this.limit('apply', userId, 20);
    return this.applyFor(workspaceId, domain.id, req, { userId });
  }

  // ---- fixes and history ----------------------------------------------

  /** Supported one-click fixes, ranked by the domain's latest scan. */
  async fixes(userId: string, domainId: string) {
    const workspaceId = await this.access.getWorkspaceIdForDomain(
      userId,
      domainId,
    );
    if (!workspaceId) throw new NotFoundException('Domain not found.');
    const membership = await this.access.assertMembership(userId, workspaceId);
    this.access.assertCanView(membership);
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, workspace_id: workspaceId, deleted_at: null },
      select: { id: true, last_scan_id: true },
    });
    if (!domain) throw new NotFoundException('Domain not found.');
    const checks = domain.last_scan_id
      ? await this.prisma.scan_checks.findMany({
          where: {
            scan_id: domain.last_scan_id,
            check_type: { in: ['SPF', 'DMARC'] },
          },
          select: { check_type: true, status: true },
        })
      : [];
    const weak = (t: 'SPF' | 'DMARC') => {
      const c = checks.find((x) => x.check_type === t);
      return c ? c.status === 'FAIL' || c.status === 'WARN' : false;
    };
    const hosted = await this.prisma.hosted_dns_records.findMany({
      where: { domain_id: domainId, disabled_at: null },
      select: { kind: true },
    });
    const hasHosted = (k: 'SPF' | 'DMARC') => hosted.some((h) => h.kind === k);
    return {
      services: Object.entries(SPF_SERVICES).map(([key, s]) => ({
        key,
        label: s.label,
      })),
      fixes: [
        {
          action: 'SPF_ADD_SERVICE' as const,
          title: 'Add a sending service to your SPF record',
          description:
            'Adds one include to your existing SPF record in place. Other records are not touched.',
          needsService: true,
          recommended: weak('SPF'),
          available: true,
          unavailableReason: null as string | null,
        },
        {
          action: 'SPF_USE_HOSTED' as const,
          title: 'Point SPF at your hosted record',
          description:
            'Replaces your SPF record with a redirect to the record we host, so it is managed for you.',
          needsService: false,
          recommended: false,
          available: hasHosted('SPF'),
          unavailableReason: hasHosted('SPF')
            ? null
            : 'Create the hosted SPF record for this domain first.',
        },
        {
          action: 'DMARC_USE_HOSTED' as const,
          title: 'Point DMARC at your hosted record',
          description:
            'Adds a CNAME at _dmarc to the record we host. Existing DMARC TXT records are never deleted for you.',
          needsService: false,
          recommended: weak('DMARC'),
          available: hasHosted('DMARC'),
          unavailableReason: hasHosted('DMARC')
            ? null
            : 'Create the hosted DMARC record for this domain first.',
        },
      ],
    };
  }

  async history(userId: string, domainId: string) {
    const workspaceId = await this.access.getWorkspaceIdForDomain(
      userId,
      domainId,
    );
    if (!workspaceId) throw new NotFoundException('Domain not found.');
    const membership = await this.access.assertMembership(userId, workspaceId);
    this.access.assertCanView(membership);
    const domain = await this.prisma.domains.findFirst({
      where: { id: domainId, workspace_id: workspaceId, deleted_at: null },
      select: { id: true },
    });
    if (!domain) throw new NotFoundException('Domain not found.');
    const rows = await this.prisma.cloudflare_dns_changes.findMany({
      where: { domain_id: domainId, workspace_id: workspaceId },
      orderBy: { created_at: 'desc' },
      take: 50,
      include: { applied_by: { select: { email: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      action: r.action,
      service: r.service,
      zoneName: r.zone_name,
      status: r.status,
      error: r.error,
      changes: r.changes,
      appliedBy: r.applied_by.email,
      viaProposal: Boolean(r.proposal_id),
      createdAt: r.created_at,
      completedAt: r.completed_at,
      verifiedAt: r.verified_at,
    }));
  }

  async isConnected(workspaceId: string): Promise<boolean> {
    return Boolean(await this.activeConnection(workspaceId));
  }

  private async audit(
    userId: string,
    action: string,
    entityId: string,
    after: Record<string, unknown>,
  ) {
    await this.prisma.audit_logs.create({
      data: {
        actor_user_id: userId,
        action,
        entity_type: action.startsWith('cloudflare.dns')
          ? 'domain'
          : 'workspace',
        entity_id: entityId,
        after: after as Prisma.InputJsonValue,
      },
    });
  }
}
