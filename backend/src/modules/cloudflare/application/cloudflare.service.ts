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
import { InjectQueue } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Prisma, cloudflare_connections } from '@prisma/client';
import { Queue } from 'bullmq';
import { openSecret, sealSecret } from '../../../common/crypto/secret-box';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DNS_RESOLVER,
  DnsLookupError,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
import {
  CLOUDFLARE_JOBS,
  CLOUDFLARE_QUEUE,
  CLOUDFLARE_VERIFY_ATTEMPTS,
  CLOUDFLARE_VERIFY_BACKOFF_MS,
} from '../../../infrastructure/queue/queue.constants';
import { CloudflareVerifyChangePayload } from '../../../infrastructure/queue/queue.types';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { RedisService } from '../../../infrastructure/redis/redis.service';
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
  CLOUDFLARE_OAUTH,
  CloudflareOAuthClient,
  CloudflareOAuthError,
  newOAuthState,
  newPkcePair,
} from '../infrastructure/cloudflare-oauth';
import { CloudflareAlertsService } from './cloudflare-alerts.service';
import { openServiceJobIdForDomain } from './service-job-link';
import {
  CfRecord,
  FixParams,
  FixPlan,
  PlanOp,
  VerificationResult,
  checkApplied,
  comparePublicDns,
  planCustomRecord,
  planDkimRecord,
  planDmarcHosted,
  planDmarcPolicy,
  planRollback,
  planSpfHosted,
  planSpfInclude,
  queriesForOps,
  validateFixParams,
  verifyApplied,
} from './cloudflare-fix.logic';
import { dmarcEnforcementBlock } from '../domain/dmarc-enforcement-gate';
import { withAuditContext } from '../../../common/audit/with-audit-context';
import { buildJobPayload } from '../../../infrastructure/queue/job-payload';

export const CLOUDFLARE_ACTIONS = [
  'SPF_ADD_SERVICE',
  'SPF_USE_HOSTED',
  'DMARC_USE_HOSTED',
  'DMARC_SET_POLICY',
  'DKIM_ADD_RECORD',
  'CUSTOM_DNS_RECORD',
] as const;
export type CloudflareAction = (typeof CLOUDFLARE_ACTIONS)[number];

/** Recorded on the change row that undoes an earlier change. */
export const ROLLBACK_ACTION = 'DNS_ROLLBACK';

export interface FixRequest {
  action: CloudflareAction;
  service?: string;
  /** Required by DMARC_SET_POLICY, DKIM_ADD_RECORD and CUSTOM_DNS_RECORD. */
  params?: FixParams;
}

export type ChangeStatus =
  'PENDING' | 'VERIFIED' | 'VERIFICATION_PENDING' | 'FAILED';

/** An in-flight apply older than this is treated as interrupted. */
const STALE_PENDING_MS = 2 * 60_000;
const VERIFY_RETRY_DELAY_MS = 800;
/** Refresh an OAuth access token this long before it actually expires. */
const REFRESH_SKEW_MS = 60_000;
const OAUTH_STATE_TTL_SECONDS = 600;
const DEFAULT_LABEL = 'Cloudflare';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const oauthStateKey = (state: string) => `cloudflare:oauth:state:${state}`;

interface OAuthStatePayload {
  userId: string;
  workspaceId: string;
  verifier: string;
  label: string;
}

export interface OAuthCallbackResult {
  status: 'connected' | 'denied' | 'error';
  workspaceId: string | null;
  reason?: string;
}

type ConnectionRow = cloudflare_connections;

function cleanLabel(label: string | undefined, fallback: string): string {
  const v = (label ?? '').trim().replace(/\s+/g, ' ');
  if (v.length === 0) return fallback;
  if (v.length > 100) {
    throw new BadRequestException(
      'A connection name can be at most 100 characters.',
    );
  }
  return v;
}

function connectionView(c: ConnectionRow & { _count?: { zones: number } }) {
  return {
    id: c.id,
    label: c.label,
    authType: c.auth_type,
    tokenLast4: c.token_last4,
    lastVerifiedAt: c.last_verified_at,
    tokenExpiresAt: c.token_expires_at,
    zoneCount: c._count?.zones ?? null,
  };
}

/** Reads the `changes` JSON of a stored row defensively. */
function readOps(value: Prisma.JsonValue): PlanOp[] | null {
  if (!Array.isArray(value)) return null;
  const ok = value.every((v) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
    const o = v as Record<string, unknown>;
    return (
      ['noop', 'create', 'update', 'delete'].includes(String(o.op)) &&
      typeof o.type === 'string' &&
      typeof o.name === 'string'
    );
  });
  return ok ? (value as unknown as PlanOp[]) : null;
}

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
    @Optional()
    @Inject(CLOUDFLARE_OAUTH)
    private readonly oauth?: CloudflareOAuthClient,
    @Optional() private readonly redis?: RedisService,
    @Optional() private readonly alerts?: CloudflareAlertsService,
    @Optional()
    @InjectQueue(CLOUDFLARE_QUEUE)
    private readonly verifyQueue?: Queue,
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

  // ---- connections ------------------------------------------------------

  private activeConnections(workspaceId: string) {
    return this.prisma.cloudflare_connections.findMany({
      where: { workspace_id: workspaceId, status: 'ACTIVE', revoked_at: null },
      orderBy: { created_at: 'asc' },
    });
  }

  /** The connection a request means: the one named, or the only one. */
  private async pickConnection(workspaceId: string, connectionId?: string) {
    const all = await this.activeConnections(workspaceId);
    if (connectionId) {
      const found = all.find((c) => c.id === connectionId);
      if (!found) {
        throw new NotFoundException('Cloudflare connection not found.');
      }
      return found;
    }
    if (all.length === 0) {
      throw new ConflictException(
        'Connect a Cloudflare API token for this workspace first.',
      );
    }
    if (all.length > 1) {
      throw new BadRequestException(
        'Choose which Cloudflare connection to use.',
      );
    }
    return all[0];
  }

  async status(userId: string, workspaceId: string) {
    await this.access.assertMembership(userId, workspaceId);
    const rows = await this.prisma.cloudflare_connections.findMany({
      where: { workspace_id: workspaceId, status: 'ACTIVE', revoked_at: null },
      orderBy: { created_at: 'asc' },
      include: { _count: { select: { zones: true } } },
    });
    return {
      configured: this.configured(),
      oauthAvailable: this.configured() && Boolean(this.oauth?.enabled()),
      connected: rows.length > 0,
      // kept for older clients: describes the first connection
      tokenLast4: rows[0]?.token_last4 ?? null,
      lastVerifiedAt: rows[0]?.last_verified_at ?? null,
      connections: rows.map(connectionView),
    };
  }

  /** Connection plus the zone bound to one domain. Never returns a secret. */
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
    const connections = await this.activeConnections(workspaceId);
    const zone =
      connections.length > 0
        ? await this.prisma.cloudflare_domain_zones.findUnique({
            where: { domain_id: domainId },
          })
        : null;
    const conn =
      connections.find((c) => c.id === zone?.connection_id) ??
      (connections.length === 1 ? connections[0] : null);
    return {
      configured: this.configured(),
      oauthAvailable: this.configured() && Boolean(this.oauth?.enabled()),
      connected: connections.length > 0,
      tokenLast4: conn?.token_last4 ?? null,
      lastVerifiedAt: conn?.last_verified_at ?? null,
      connectionId: conn?.id ?? null,
      connectionLabel: conn?.label ?? null,
      connections: connections.map(connectionView),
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

  /** Connects (or re-connects, matched by name) a scoped API token. */
  async connect(
    userId: string,
    workspaceId: string,
    token: string,
    label?: string,
  ) {
    await this.adminOf(userId, workspaceId);
    await this.limit('connect', userId, 10);
    const key = this.key();
    const name = cleanLabel(label, DEFAULT_LABEL);
    const zones = await this.wrap(async () => {
      const verified = await this.api.verifyToken(token);
      try {
        return await this.api.listZones(token);
      } catch (e) {
        if (e instanceof CloudflareApiError && e.status === 401) {
          throw new BadRequestException(
            'Cloudflare rejected this API token. Check it is active and copied in full.',
          );
        }
        if (e instanceof CloudflareApiError && e.status === 403) {
          if (!verified) {
            throw new BadRequestException(
              'Cloudflare rejected this API token. Check it is active and copied in full.',
            );
          }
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
    const saved = await this.saveConnection(userId, workspaceId, name, {
      auth_type: 'API_TOKEN',
      token_ciphertext: sealed.ciphertext,
      token_iv: sealed.iv,
      token_tag: sealed.tag,
      token_last4: token.slice(-4),
      refresh_ciphertext: null,
      refresh_iv: null,
      refresh_tag: null,
      token_expires_at: null,
    });
    await this.audit(userId, 'cloudflare.connected', workspaceId, {
      workspaceId,
      connectionId: saved.id,
      authType: 'API_TOKEN',
      tokenLast4: token.slice(-4),
      accessibleZones: zones.length,
    });
    return {
      ...(await this.status(userId, workspaceId)),
      accessibleZones: zones.length,
    };
  }

  /** Creates the connection, or replaces the secret of the same-named one. */
  private async saveConnection(
    userId: string,
    workspaceId: string,
    label: string,
    secret: Prisma.cloudflare_connectionsUncheckedUpdateInput,
  ) {
    const data = {
      ...secret,
      label,
      last_verified_at: new Date(),
      permissions_checked_at: null,
      revoked_at: null,
      status: 'ACTIVE' as const,
    };
    const existing = await this.prisma.cloudflare_connections.findFirst({
      where: {
        workspace_id: workspaceId,
        status: 'ACTIVE',
        revoked_at: null,
        label: { equals: label, mode: 'insensitive' },
      },
    });
    if (existing) {
      return this.prisma.cloudflare_connections.update({
        where: { id: existing.id },
        data: { ...data, created_by_user_id: userId },
      });
    }
    return this.prisma.cloudflare_connections.create({
      data: {
        ...(data as Prisma.cloudflare_connectionsUncheckedCreateInput),
        workspace_id: workspaceId,
        created_by_user_id: userId,
      },
    });
  }

  /**
   * Wipes the secrets and the zone bindings but keeps the connection row, so
   * DNS change history and audit records stay intact.
   */
  async disconnect(userId: string, workspaceId: string, connectionId?: string) {
    await this.adminOf(userId, workspaceId);
    const all = await this.activeConnections(workspaceId);
    let row: ConnectionRow | undefined;
    if (connectionId) {
      row = all.find((c) => c.id === connectionId);
      if (!row) throw new NotFoundException('Cloudflare connection not found.');
    } else if (all.length === 1) {
      row = all[0];
    } else if (all.length > 1) {
      throw new BadRequestException(
        'Choose which Cloudflare connection to remove.',
      );
    }
    if (row) await this.revokeConnection(row.id);
    await this.audit(userId, 'cloudflare.disconnected', workspaceId, {
      workspaceId,
      connectionId: row?.id ?? null,
    });
    return { connected: all.length - (row ? 1 : 0) > 0 };
  }

  private async revokeConnection(connectionId: string) {
    await this.prisma.$transaction([
      this.prisma.cloudflare_domain_zones.deleteMany({
        where: { connection_id: connectionId },
      }),
      this.prisma.cloudflare_connections.update({
        where: { id: connectionId },
        data: {
          status: 'REVOKED',
          revoked_at: new Date(),
          token_ciphertext: null,
          token_iv: null,
          token_tag: null,
          token_last4: null,
          refresh_ciphertext: null,
          refresh_iv: null,
          refresh_tag: null,
          token_expires_at: null,
        },
      }),
    ]);
  }

  private decryptToken(row: ConnectionRow): string {
    if (!row.token_ciphertext || !row.token_iv || !row.token_tag) {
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

  /** The usable bearer token for a connection, refreshing OAuth tokens in time. */
  private async tokenOf(row: ConnectionRow): Promise<string> {
    const access = this.decryptToken(row);
    const expiring =
      row.auth_type === 'OAUTH' &&
      row.token_expires_at !== null &&
      row.token_expires_at.getTime() - Date.now() < REFRESH_SKEW_MS;
    return expiring ? this.refreshOAuth(row) : access;
  }

  private async refreshOAuth(row: ConnectionRow): Promise<string> {
    const reconnect = () =>
      new ConflictException(
        'Cloudflare access expired or was revoked. Connect Cloudflare again.',
      );
    if (
      !this.oauth?.enabled() ||
      !row.refresh_ciphertext ||
      !row.refresh_iv ||
      !row.refresh_tag
    ) {
      await this.revokeConnection(row.id);
      throw reconnect();
    }
    const key = this.key();
    try {
      const refreshToken = openSecret(
        {
          ciphertext: row.refresh_ciphertext,
          iv: row.refresh_iv,
          tag: row.refresh_tag,
        },
        key,
      );
      const t = await this.oauth.refresh(refreshToken);
      const access = sealSecret(t.accessToken, key);
      const next = t.refreshToken ? sealSecret(t.refreshToken, key) : null;
      // Optimistic: if another process refreshed first, keep its result.
      const res = await this.prisma.cloudflare_connections.updateMany({
        where: {
          id: row.id,
          refresh_ciphertext: row.refresh_ciphertext,
          status: 'ACTIVE',
        },
        data: {
          token_ciphertext: access.ciphertext,
          token_iv: access.iv,
          token_tag: access.tag,
          token_expires_at: new Date(Date.now() + t.expiresInSeconds * 1000),
          ...(next
            ? {
                refresh_ciphertext: next.ciphertext,
                refresh_iv: next.iv,
                refresh_tag: next.tag,
              }
            : {}),
        },
      });
      if (res.count === 1) return t.accessToken;
      const fresh = await this.prisma.cloudflare_connections.findUnique({
        where: { id: row.id },
      });
      if (fresh?.status !== 'ACTIVE') throw reconnect();
      return this.decryptToken(fresh);
    } catch (e) {
      if (e instanceof CloudflareOAuthError && e.kind === 'REJECTED') {
        // A concurrent refresh may have rotated the refresh token under us.
        const fresh = await this.prisma.cloudflare_connections.findUnique({
          where: { id: row.id },
        });
        if (
          fresh?.status === 'ACTIVE' &&
          fresh.refresh_ciphertext !== row.refresh_ciphertext
        ) {
          return this.decryptToken(fresh);
        }
        await this.revokeConnection(row.id);
        throw reconnect();
      }
      if (e instanceof CloudflareOAuthError) {
        throw new ServiceUnavailableException(
          'Could not refresh the Cloudflare connection. Please try again shortly.',
        );
      }
      throw e;
    }
  }

  /**
   * The token and connection that serve one domain: the connection its zone is
   * bound to. A domain with no bound zone has no connection to act through yet.
   */
  private async domainToken(workspaceId: string, domainId: string) {
    const active = await this.activeConnections(workspaceId);
    if (active.length === 0) {
      throw new ConflictException(
        'Connect a Cloudflare API token for this workspace first.',
      );
    }
    const bound = await this.prisma.cloudflare_domain_zones.findUnique({
      where: { domain_id: domainId },
    });
    if (bound?.workspace_id !== workspaceId) {
      throw new ConflictException(
        'Select the Cloudflare zone for this domain first.',
      );
    }
    const connection = active.find((c) => c.id === bound.connection_id);
    if (!connection) {
      throw new ConflictException(
        'The Cloudflare connection for this domain was removed. Select the zone again.',
      );
    }
    return { token: await this.tokenOf(connection), connection };
  }

  // ---- OAuth --------------------------------------------------------------

  private oauthClient(): CloudflareOAuthClient {
    if (!this.oauth?.enabled()) {
      throw new ServiceUnavailableException(
        'Sign in with Cloudflare is not available on this server.',
      );
    }
    return this.oauth;
  }

  /** Starts Authorization Code + PKCE. The state is single-use and expires. */
  async oauthStart(userId: string, workspaceId: string, label?: string) {
    await this.adminOf(userId, workspaceId);
    await this.limit('oauth-start', userId, 20);
    const oauth = this.oauthClient();
    this.key();
    if (!this.redis) {
      throw new ServiceUnavailableException(
        'Sign-in is temporarily unavailable.',
      );
    }
    const name = cleanLabel(label, `${DEFAULT_LABEL} (OAuth)`);
    const state = newOAuthState();
    const pkce = newPkcePair();
    const payload: OAuthStatePayload = {
      userId,
      workspaceId,
      verifier: pkce.verifier,
      label: name,
    };
    try {
      await this.redis
        .getClient()
        .set(
          oauthStateKey(state),
          JSON.stringify(payload),
          'EX',
          OAUTH_STATE_TTL_SECONDS,
        );
    } catch {
      throw new ServiceUnavailableException(
        'Sign-in is temporarily unavailable.',
      );
    }
    return {
      url: oauth.authorizeUrl({ state, codeChallenge: pkce.challenge }),
      expiresInSeconds: OAUTH_STATE_TTL_SECONDS,
    };
  }

  private resolveOAuthCallbackReason(e: unknown): string {
    if (!(e instanceof CloudflareOAuthError)) return 'oauth_error';
    return e.kind === 'REJECTED' ? 'oauth_rejected' : 'oauth_unavailable';
  }

  private handleOAuthErrorParam(
    workspaceId: string,
    error: string,
  ): OAuthCallbackResult {
    if (error === 'access_denied') {
      return { status: 'denied', workspaceId };
    }
    const safeReason = error.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
    this.logger.warn(
      `Cloudflare OAuth error returned: ${safeReason || 'unknown'}`,
    );
    return {
      status: 'error',
      workspaceId,
      reason: safeReason || 'oauth_error',
    };
  }

  private async readOAuthState(
    userId: string,
    state?: string,
  ): Promise<OAuthStatePayload | null> {
    if (!state || !this.redis) return null;
    const raw = await this.redis.getClient().getdel(oauthStateKey(state));
    if (!raw) return null;
    const st = JSON.parse(raw) as OAuthStatePayload;
    return st.userId === userId ? st : null;
  }

  /**
   * Completes the redirect from Cloudflare. The state must exist (it is
   * consumed here, so a replay fails), belong to the signed-in user, and the
   * user must still be an admin of the workspace it was started for.
   */
  async oauthCallback(
    userId: string,
    q: { code?: string; state?: string; error?: string },
  ): Promise<OAuthCallbackResult> {
    let workspaceId: string | null = null;
    try {
      const st = await this.readOAuthState(userId, q.state);
      if (!st) {
        return { status: 'error', workspaceId, reason: 'invalid_state' };
      }
      workspaceId = st.workspaceId;
      if (q.error) {
        return this.handleOAuthErrorParam(workspaceId, q.error);
      }
      if (!q.code) {
        return { status: 'error', workspaceId, reason: 'missing_code' };
      }
      await this.adminOf(userId, st.workspaceId);
      const tokens = await this.oauthClient().exchangeCode(q.code, st.verifier);
      const zones = await this.api.listZones(tokens.accessToken);
      if (zones.length === 0) {
        return { status: 'error', workspaceId, reason: 'no_zones' };
      }
      const key = this.key();
      const access = sealSecret(tokens.accessToken, key);
      const refresh = tokens.refreshToken
        ? sealSecret(tokens.refreshToken, key)
        : null;
      const saved = await this.saveConnection(
        userId,
        st.workspaceId,
        st.label,
        {
          auth_type: 'OAUTH',
          token_ciphertext: access.ciphertext,
          token_iv: access.iv,
          token_tag: access.tag,
          token_last4: null,
          refresh_ciphertext: refresh?.ciphertext ?? null,
          refresh_iv: refresh?.iv ?? null,
          refresh_tag: refresh?.tag ?? null,
          token_expires_at: new Date(
            Date.now() + tokens.expiresInSeconds * 1000,
          ),
        },
      );
      await this.audit(userId, 'cloudflare.connected', st.workspaceId, {
        workspaceId: st.workspaceId,
        connectionId: saved.id,
        authType: 'OAUTH',
        accessibleZones: zones.length,
      });
      return { status: 'connected', workspaceId };
    } catch (e) {
      // Never log the error object: it could carry request details.
      this.logger.warn(
        `Cloudflare OAuth callback failed (${e instanceof Error ? e.name : 'error'})`,
      );
      return {
        status: 'error',
        workspaceId,
        reason: this.resolveOAuthCallbackReason(e),
      };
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

  /** Zones the chosen connection can see that could hold this domain. */
  async zonesFor(userId: string, domainId: string, connectionId?: string) {
    const { workspaceId, domain } = await this.ownedDomain(userId, domainId);
    await this.limit('zones', userId, 60);
    const bound = await this.prisma.cloudflare_domain_zones.findUnique({
      where: { domain_id: domain.id },
    });
    const conn = await this.pickConnection(
      workspaceId,
      connectionId ?? bound?.connection_id,
    );
    const token = await this.tokenOf(conn);
    const all = await this.wrap(() => this.api.listZones(token));
    return {
      connectionId: conn.id,
      accessibleZones: all.length,
      selectedZoneId: bound?.connection_id === conn.id ? bound.zone_id : null,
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

  async selectZone(
    userId: string,
    domainId: string,
    zoneId: string,
    connectionId?: string,
  ) {
    const { workspaceId, domain } = await this.ownedDomain(userId, domainId);
    await this.limit('select-zone', userId, 30);
    const existing = await this.prisma.cloudflare_domain_zones.findUnique({
      where: { domain_id: domain.id },
    });
    const conn = await this.pickConnection(
      workspaceId,
      connectionId ?? existing?.connection_id,
    );
    const token = await this.tokenOf(conn);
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
      connectionId: conn.id,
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
    if (bound?.workspace_id !== workspaceId) {
      throw new ConflictException(
        'Select the Cloudflare zone for this domain first.',
      );
    }
    const zone = await this.api.getZone(token, bound.zone_id);
    if (
      zone?.id !== bound.zone_id ||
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

  /** Checks and normalises the parameters an action needs. */
  private prepare(domain: { name: string }, req: FixRequest): FixRequest {
    if (
      req.action === 'DMARC_SET_POLICY' ||
      req.action === 'DKIM_ADD_RECORD' ||
      req.action === 'CUSTOM_DNS_RECORD'
    ) {
      const r = validateFixParams(req.action, req.params ?? {}, domain.name);
      if (!r.ok) throw new UnprocessableEntityException(r.error);
      return { action: req.action, params: r.params };
    }
    return { action: req.action, service: req.service };
  }

  private queriesFor(
    req: FixRequest,
    domainName: string,
  ): Array<[string, string]> {
    switch (req.action) {
      case 'DMARC_USE_HOSTED':
      case 'DMARC_SET_POLICY':
        return [
          ['CNAME', `_dmarc.${domainName}`],
          ['TXT', `_dmarc.${domainName}`],
        ];
      case 'DKIM_ADD_RECORD': {
        const name = `${req.params?.selector ?? ''}._domainkey.${domainName}`;
        return [
          ['CNAME', name],
          ['TXT', name],
        ];
      }
      case 'CUSTOM_DNS_RECORD': {
        const name = req.params?.name ?? domainName;
        return [
          ['TXT', name],
          ['CNAME', name],
          ['MX', name],
        ];
      }
      default:
        return [['TXT', domainName]];
    }
  }

  /** Every record at the names a fix may touch (and nothing else). */
  private async snapshot(
    token: string,
    zoneId: string,
    queries: Array<[string, string]>,
  ): Promise<CfRecord[]> {
    const groups = await Promise.all(
      queries.map(async ([type, name]) => {
        const rows = await this.api.listRecords(token, zoneId, type, name);
        return rows.filter(
          (r) => r.name.toLowerCase() === name && r.type === type,
        );
      }),
    );
    return groups.flat();
  }

  private async buildDmarcPolicyPlan(
    domain: { id: string; name: string },
    req: FixRequest,
    snap: CfRecord[],
  ): Promise<FixPlan> {
    const params = { ...req.params };
    // Enforcement (quarantine/reject) needs recent report evidence; p=none never does.
    const readiness =
      (params.policy ?? 'none') === 'none'
        ? null
        : await this.prisma.dmarc_readiness_snapshots.findFirst({
            where: { domain_id: domain.id },
            orderBy: { computed_at: 'desc' },
            select: { status: true, computed_at: true },
          });
    const block = dmarcEnforcementBlock(
      params.policy ?? 'none',
      readiness
        ? { status: readiness.status, computedAt: readiness.computed_at }
        : null,
    );
    if (block) return { blocked: block, changes: [] };
    // Always collect aggregate reports: default `rua` to the domain's reporting address.
    const hasRua = snap.some(
      (r) => r.type === 'TXT' && /(^|;)\s*rua\s*=/i.test(r.content),
    );
    if (!params.rua && !hasRua) {
      const reporting = await this.prisma.dmarc_reporting_addresses.findFirst({
        where: { domain_id: domain.id, active: true },
        select: { reporting_address: true },
      });
      if (reporting) params.rua = `mailto:${reporting.reporting_address}`;
    }
    return planDmarcPolicy(domain.name, snap, params);
  }

  private async verifySpfLookupLimit(spfAfter: string): Promise<string | null> {
    try {
      const lookups = await countSpfLookups(this.resolver, spfAfter);
      if (lookups > SPF_LOOKUP_LIMIT) {
        return `The result would need ${lookups} DNS lookups; the SPF limit is ${SPF_LOOKUP_LIMIT}. Use hosted SPF instead.`;
      }
      return null;
    } catch (e) {
      if (e instanceof SpfError) {
        return `Could not verify the SPF lookup limit: ${e.message}`;
      }
      throw e;
    }
  }

  private async buildSpfPlan(
    domain: { id: string; name: string },
    req: FixRequest,
    snap: CfRecord[],
  ): Promise<FixPlan> {
    if (req.action === 'SPF_USE_HOSTED') {
      return planSpfHosted(
        domain.name,
        snap,
        await this.hostedHost(domain.id, 'SPF'),
      );
    }
    const svc = req.service ? SPF_SERVICES[req.service] : undefined;
    if (!svc) {
      throw new BadRequestException('Choose a supported sending service.');
    }
    const plan = planSpfInclude(domain.name, snap, svc.include);
    const change = plan.changes[0];
    const spfAfter =
      change && change.op !== 'noop' && change.op !== 'delete'
        ? change.after
        : null;
    // Never publish an SPF record we could not prove is within the lookup limit.
    if (!plan.blocked && spfAfter && req.action === 'SPF_ADD_SERVICE') {
      const blocked = await this.verifySpfLookupLimit(spfAfter);
      if (blocked) return { blocked, changes: [] };
    }
    return plan;
  }

  private async buildPlan(
    domain: { id: string; name: string },
    req: FixRequest,
    snap: CfRecord[],
  ): Promise<FixPlan> {
    switch (req.action) {
      case 'DMARC_USE_HOSTED':
        return planDmarcHosted(
          domain.name,
          snap,
          await this.hostedHost(domain.id, 'DMARC'),
        );
      case 'DMARC_SET_POLICY':
        return this.buildDmarcPolicyPlan(domain, req, snap);
      case 'DKIM_ADD_RECORD':
        return planDkimRecord(domain.name, snap, req.params ?? {});
      case 'CUSTOM_DNS_RECORD':
        return planCustomRecord(domain.name, snap, req.params ?? {});
      default:
        return this.buildSpfPlan(domain, req, snap);
    }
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
   * Read-only preview using the connection bound to the domain's zone. Callers
   * must have authorised the caller already (workspace admin, or platform staff
   * acting on a customer's help request). The token is never returned.
   */
  async planFor(workspaceId: string, domainId: string, input: FixRequest) {
    const domain = await this.verifiedDomainIn(workspaceId, domainId);
    const req = this.prepare(domain, input);
    const { token } = await this.domainToken(workspaceId, domain.id);
    return this.wrap(async () => {
      const zone = await this.boundZone(token, workspaceId, domain);
      const snap = await this.snapshot(
        token,
        zone.id,
        this.queriesFor(req, domain.name),
      );
      const plan = await this.buildPlan(domain, req, snap);
      return { zone: zone.name, params: req.params ?? null, ...plan };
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
    input: FixRequest,
    actor: { userId: string; proposalId?: string; proposedBy?: string },
    expectedChanges?: unknown,
  ) {
    const domain = await this.verifiedDomainIn(workspaceId, domainId);
    const req = this.prepare(domain, input);
    const { token } = await this.domainToken(workspaceId, domain.id);
    const queries = this.queriesFor(req, domain.name);
    const { zone, plan, before } = await this.wrap(async () => {
      const z = await this.boundZone(token, workspaceId, domain);
      const snap = await this.snapshot(token, z.id, queries);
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
    return this.executePlan({
      workspaceId,
      domain,
      zone,
      token,
      queries,
      plan,
      before,
      label: req.action,
      service: req.service ?? null,
      actor,
    });
  }

  private async applyPlanOp(
    token: string,
    zoneId: string,
    c: PlanOp,
  ): Promise<PlanOp & { recordId?: string | null }> {
    if (c.op === 'create') {
      const created = await this.api.createRecord(token, zoneId, {
        type: c.type,
        name: c.name,
        content: c.after,
        ...(c.priority === undefined ? {} : { priority: c.priority }),
      });
      return { ...c, recordId: created?.id ?? null };
    }
    if (c.op === 'update') {
      await this.api.updateRecordContent(
        token,
        zoneId,
        c.recordId,
        c.after,
        c.type,
      );
      return c;
    }
    if (c.op === 'delete') {
      await this.api.deleteRecord(token, zoneId, c.recordId);
      return c;
    }
    return c;
  }

  private resolveExecutionOutcome(
    verification: VerificationResult | null,
    readFailed: boolean,
    outcomeUnknown: boolean,
    before: CfRecord[],
    after: CfRecord[],
  ): { status: ChangeStatus; error: string | null } {
    if (verification?.verified && verification.unrelatedUnchanged) {
      return { status: 'VERIFIED', error: null };
    }
    if (readFailed || !verification) {
      return {
        status: 'VERIFICATION_PENDING',
        error:
          'The change was sent, but Cloudflare could not be re-read to confirm it.',
      };
    }
    if (
      outcomeUnknown &&
      verifyApplied([], before, after).unrelatedUnchanged
    ) {
      // The write errored ambiguously and Cloudflare shows no difference at
      // all: nothing was applied.
      return {
        status: 'FAILED',
        error:
          'Cloudflare did not confirm the change and nothing was modified.',
      };
    }
    return {
      status: 'VERIFICATION_PENDING',
      error:
        verification.problems.join(' ').slice(0, 500) ||
        'The result could not be confirmed. Check the record in Cloudflare.',
    };
  }

  /**
   * Claims the per-domain lock, performs the writes, re-reads Cloudflare to
   * verify and records the outcome. Shared by apply and rollback.
   */
  private async executePlan(a: {
    workspaceId: string;
    domain: { id: string; name: string };
    zone: CfZone;
    token: string;
    queries: Array<[string, string]>;
    plan: FixPlan;
    before: CfRecord[];
    label: string;
    service: string | null;
    actor: { userId: string; proposalId?: string };
  }) {
    const { token, zone, plan, before, domain, actor } = a;
    const change = await this.claim(
      a.workspaceId,
      domain.id,
      zone,
      a.label,
      a.service,
      actor,
      plan,
    );
    // What we actually wrote, including ids of records we created.
    const written: Array<PlanOp & { recordId?: string | null }> = [];
    let outcomeUnknown = false;
    try {
      await plan.changes.reduce<Promise<void>>(async (prev, c) => {
        await prev;
        written.push(await this.applyPlanOp(token, zone.id, c));
      }, Promise.resolve());
    } catch (e) {
      const ambiguous =
        e instanceof CloudflareApiError &&
        (e.kind === 'TIMEOUT' || e.kind === 'NETWORK' || e.status >= 500);
      if (!ambiguous) {
        const partial = written.filter((w) => w.op !== 'noop').length;
        return this.fail(change.id, actor.userId, domain.id, e, partial, {
          workspaceId: a.workspaceId,
        });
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
        a.queries,
        plan,
        before,
      ));
      if (!verification.verified) {
        await sleep(VERIFY_RETRY_DELAY_MS);
        ({ verification, after } = await this.reread(
          token,
          zone.id,
          a.queries,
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

    const { status, error } = this.resolveExecutionOutcome(
      verification,
      readFailed,
      outcomeUnknown,
      before,
      after,
    );
    return this.finish({
      changeId: change.id,
      userId: actor.userId,
      domainId: domain.id,
      workspaceId: a.workspaceId,
      status,
      error,
      verification,
      changes: written.length > 0 ? written : plan.changes,
      action: a.label,
      service: a.service,
    });
  }

  /** Best-effort look at what public DNS serves now; never throws. */
  private async publicDns(changes: PlanOp[]) {
    const served = new Map<string, string[]>();
    const activeChanges = changes.filter(
      (c) => c.op !== 'noop' && c.op !== 'delete',
    );
    await Promise.all(
      activeChanges.map(async (c) => {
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
          if (e instanceof DnsLookupError) {
            served.set(`${c.type} ${c.name}`, []);
          }
        }
      }),
    );
    return comparePublicDns(changes, served);
  }

  private async reread(
    token: string,
    zoneId: string,
    queries: Array<[string, string]>,
    plan: FixPlan,
    before: CfRecord[],
  ): Promise<{ verification: VerificationResult; after: CfRecord[] }> {
    const after = await this.snapshot(token, zoneId, queries);
    return { verification: verifyApplied(plan.changes, before, after), after };
  }

  /** Takes the per-domain lock; the unique partial index makes it atomic. */
  private async claim(
    workspaceId: string,
    domainId: string,
    zone: CfZone,
    action: string,
    service: string | null,
    actor: { userId: string; proposalId?: string },
    plan: FixPlan,
  ) {
    const stale = await this.prisma.cloudflare_dns_changes.findMany({
      where: {
        domain_id: domainId,
        status: 'PENDING',
        created_at: { lt: new Date(Date.now() - STALE_PENDING_MS) },
      },
      select: { id: true },
    });
    if (stale.length > 0) {
      await this.prisma.cloudflare_dns_changes.updateMany({
        where: { id: { in: stale.map((s) => s.id) }, status: 'PENDING' },
        data: {
          status: 'VERIFICATION_PENDING',
          error: 'Interrupted before the result could be confirmed.',
          completed_at: new Date(),
        },
      });
      await Promise.all(
        stale.map((s) => this.scheduleVerification(s.id, workspaceId, domainId)),
      );
    }
    const serviceJobId = await openServiceJobIdForDomain(this.prisma, domainId);
    try {
      return await this.prisma.cloudflare_dns_changes.create({
        data: {
          workspace_id: workspaceId,
          domain_id: domainId,
          service_job_id: serviceJobId,
          applied_by_user_id: actor.userId,
          proposal_id: actor.proposalId ?? null,
          zone_id: zone.id,
          zone_name: zone.name,
          action,
          service,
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
    ctx: { workspaceId: string },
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
    if (writesDone > 0) {
      await this.scheduleVerification(changeId, ctx.workspaceId, domainId);
    }
    await this.audit(userId, 'cloudflare.dns_fix_failed', domainId, {
      domainId,
      changeId,
      message,
    });
    this.logger.warn(`Cloudflare apply failed for change ${changeId}`);
    throw mapped ?? e;
  }

  private async finish(p: {
    changeId: string;
    userId: string;
    domainId: string;
    workspaceId: string;
    status: ChangeStatus;
    error: string | null;
    verification: VerificationResult | null;
    changes: PlanOp[];
    action: string;
    service: string | null;
  }) {
    const row = await this.prisma.cloudflare_dns_changes.update({
      where: { id: p.changeId },
      data: {
        status: p.status,
        error: p.error,
        changes: p.changes,
        verification: p.verification
          ? (p.verification as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
        verified_at: p.status === 'VERIFIED' ? new Date() : null,
        completed_at: new Date(),
      },
    });
    await this.audit(
      p.userId,
      p.action === ROLLBACK_ACTION
        ? 'cloudflare.dns_fix_rolled_back'
        : 'cloudflare.dns_fix_applied',
      p.domainId,
      {
        domainId: p.domainId,
        changeId: p.changeId,
        action: p.action,
        service: p.service,
        status: p.status,
        changes: p.changes,
      },
    );
    if (p.status === 'VERIFICATION_PENDING') {
      await this.scheduleVerification(p.changeId, p.workspaceId, p.domainId);
    }
    if (p.status === 'FAILED') {
      throw new BadGatewayException(
        p.error ?? 'Cloudflare did not apply the change.',
      );
    }
    return {
      id: row.id,
      status: p.status,
      applied: p.changes.filter((c) => c.op !== 'noop').length,
      changes: p.changes,
      verification: p.verification,
      note: p.error,
    };
  }

  // ---- background verification -----------------------------------------

  /**
   * Queues a bounded series of re-checks for a change Cloudflare accepted but
   * that could not be confirmed yet. Never throws: a queue problem must not
   * turn an applied change into an error for the customer.
   */
  private async scheduleVerification(
    changeId: string,
    workspaceId: string,
    domainId: string,
  ): Promise<void> {
    if (!this.verifyQueue) return;
    const payload: CloudflareVerifyChangePayload = buildJobPayload({
      changeId,
      workspaceId,
      domainId,
      idempotencyKey: `cf-verify-${changeId}`,
    });
    try {
      await this.verifyQueue.add(CLOUDFLARE_JOBS.VERIFY_CHANGE, payload, {
        jobId: payload.idempotencyKey,
        delay: CLOUDFLARE_VERIFY_BACKOFF_MS,
        attempts: CLOUDFLARE_VERIFY_ATTEMPTS,
        backoff: { type: 'exponential', delay: CLOUDFLARE_VERIFY_BACKOFF_MS },
      });
    } catch {
      this.logger.warn(`Could not queue verification for change ${changeId}`);
    }
  }

  /**
   * One background re-check. Runs in the worker. VERIFIED/FAILED are final;
   * RETRY asks the queue to try again later (the caller turns it into a retry,
   * or, on the last attempt, `final` makes it a failure).
   */
  async recheckChange(
    changeId: string,
    opts: { final: boolean },
  ): Promise<'VERIFIED' | 'FAILED' | 'RETRY' | 'SKIPPED'> {
    const change = await this.prisma.cloudflare_dns_changes.findUnique({
      where: { id: changeId },
    });
    if (change?.status !== 'VERIFICATION_PENDING') return 'SKIPPED';
    const giveUp = (reason: string) => this.markUnverified(change, reason);
    const ops = readOps(change.changes);
    if (!ops) return giveUp('The recorded change could not be read.');
    const binding = await this.prisma.cloudflare_domain_zones.findUnique({
      where: { domain_id: change.domain_id },
    });
    if (binding?.zone_id !== change.zone_id) {
      return giveUp(
        'The Cloudflare zone for this domain was changed or removed.',
      );
    }
    const conn = await this.prisma.cloudflare_connections.findUnique({
      where: { id: binding.connection_id },
    });
    if (conn?.status !== 'ACTIVE') {
      return giveUp('The Cloudflare connection for this domain was removed.');
    }
    let problems: string[];
    let publicDns: ReturnType<typeof comparePublicDns> = 'UNKNOWN';
    try {
      const token = await this.tokenOf(conn);
      const records = await this.snapshot(
        token,
        change.zone_id,
        queriesForOps(ops),
      );
      problems = checkApplied(ops, records);
      if (problems.length === 0) publicDns = await this.publicDns(ops);
    } catch (e) {
      if (e instanceof ConflictException) {
        return giveUp('Cloudflare access expired or was revoked.');
      }
      if (opts.final) {
        return giveUp('Cloudflare could not be reached to confirm the change.');
      }
      return 'RETRY';
    }
    if (problems.length > 0) {
      return opts.final ? giveUp(problems.join(' ').slice(0, 400)) : 'RETRY';
    }
    if (publicDns === 'NOT_YET') {
      return opts.final
        ? giveUp(
            'Cloudflare has the record, but public DNS has not picked it up yet. Check again later.',
          )
        : 'RETRY';
    }
    await this.prisma.cloudflare_dns_changes.update({
      where: { id: change.id },
      data: {
        status: 'VERIFIED',
        error: null,
        verified_at: new Date(),
        verification: {
          verified: true,
          recheckedAt: new Date().toISOString(),
          publicDns,
          problems: [],
        },
      },
    });
    return 'VERIFIED';
  }

  /** Final failure of a background re-check: record it and tell the workspace. */
  private async markUnverified(
    change: {
      id: string;
      workspace_id: string;
      domain_id: string;
      action: string;
    },
    reason: string,
  ): Promise<'FAILED'> {
    await this.prisma.cloudflare_dns_changes.update({
      where: { id: change.id },
      data: { status: 'FAILED', error: reason.slice(0, 500) },
    });
    if (change.action === ROLLBACK_ACTION) {
      // The undo was not confirmed: let the original be rolled back again.
      await this.prisma.cloudflare_dns_changes.updateMany({
        where: { reverted_by_change_id: change.id },
        data: { reverted_at: null, reverted_by_change_id: null },
      });
    }
    const domain = await this.prisma.domains.findUnique({
      where: { id: change.domain_id },
      select: { name: true },
    });
    await this.alerts?.notifyAdmins({
      workspaceId: change.workspace_id,
      domainId: change.domain_id,
      type: 'DNS_CHANGE_VERIFICATION_FAILED',
      severity: 'HIGH',
      title: `${domain?.name ?? 'Your domain'}: a DNS change could not be confirmed`,
      body: 'A DNS change was sent to Cloudflare but we could not confirm that it is live. Your email authentication may not be what you expect.',
      recommendedAction:
        'Open the Cloudflare page in the dashboard, check the DNS history for this domain and fix or roll back the change.',
      payload: { changeId: change.id, domainId: change.domain_id },
      dedupeSeed: `verify-failed:${change.id}`,
    });
    this.logger.warn(`Cloudflare change ${change.id} could not be verified`);
    return 'FAILED';
  }

  // ---- rollback -----------------------------------------------------------

  /**
   * Restores the records a change touched to the state it recorded. Refuses
   * when anyone has edited those records since, and records the undo as its own
   * history row. Only workspace OWNER/ADMIN may do this.
   */
  async rollback(userId: string, domainId: string, changeId: string) {
    const { workspaceId, domain } = await this.ownedDomain(userId, domainId);
    await this.limit('rollback', userId, 20);
    const original = await this.prisma.cloudflare_dns_changes.findFirst({
      where: { id: changeId, domain_id: domain.id, workspace_id: workspaceId },
    });
    if (!original) throw new NotFoundException('Change not found.');
    if (original.action === ROLLBACK_ACTION) {
      throw new ConflictException('A rollback cannot be rolled back.');
    }
    if (original.reverted_at) {
      throw new ConflictException('This change was already rolled back.');
    }
    if (
      original.status !== 'VERIFIED' &&
      original.status !== 'VERIFICATION_PENDING'
    ) {
      throw new ConflictException('Only an applied change can be rolled back.');
    }
    const ops = readOps(original.changes);
    if (!ops || ops.every((o) => o.op === 'noop')) {
      throw new ConflictException('This change has nothing to roll back.');
    }
    const { token } = await this.domainToken(workspaceId, domain.id);
    const queries = queriesForOps(ops);
    const { zone, plan, before } = await this.wrap(async () => {
      const z = await this.boundZone(token, workspaceId, domain);
      if (z.id !== original.zone_id) {
        throw new ConflictException(
          'The domain now uses a different Cloudflare zone, so this change cannot be rolled back automatically.',
        );
      }
      const snap = await this.snapshot(token, z.id, queries);
      return { zone: z, before: snap, plan: planRollback(ops, snap) };
    });
    if (plan.conflict) throw new ConflictException(plan.conflict);
    if (plan.changes.length === 0) {
      throw new ConflictException('This change has nothing to roll back.');
    }
    const result = await this.executePlan({
      workspaceId,
      domain,
      zone,
      token,
      queries,
      plan: { blocked: null, changes: plan.changes },
      before,
      label: ROLLBACK_ACTION,
      service: null,
      actor: { userId },
    });
    if (result.id) {
      await this.prisma.cloudflare_dns_changes.update({
        where: { id: original.id },
        data: { reverted_at: new Date(), reverted_by_change_id: result.id },
      });
    }
    return result;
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
    const hostedEnabled =
      this.config.get<boolean>('HOSTED_DNS_ENABLED', false) === true;
    const hosted = hostedEnabled
      ? await this.prisma.hosted_dns_records.findMany({
          where: { domain_id: domainId, disabled_at: null },
          select: { kind: true },
        })
      : [];
    const hasHosted = (k: 'SPF' | 'DMARC') => hosted.some((h) => h.kind === k);
    const fixes = [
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
      ...(hostedEnabled
        ? [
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
          ]
        : []),
    ];
    return {
      services: Object.entries(SPF_SERVICES).map(([key, s]) => ({
        key,
        label: s.label,
      })),
      fixes,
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
    return rows.map((r) => {
      const ops = readOps(r.changes);
      const rollbackable =
        r.action !== ROLLBACK_ACTION &&
        !r.reverted_at &&
        (r.status === 'VERIFIED' || r.status === 'VERIFICATION_PENDING') &&
        Boolean(ops?.some((o) => o.op !== 'noop'));
      return {
        id: r.id,
        action: r.action,
        service: r.service,
        zoneName: r.zone_name,
        status: r.status,
        error: r.error,
        changes: r.changes,
        appliedBy: r.applied_by.email,
        viaProposal: Boolean(r.proposal_id),
        isRollback: r.action === ROLLBACK_ACTION,
        canRollback: rollbackable,
        revertedAt: r.reverted_at,
        revertedByChangeId: r.reverted_by_change_id,
        createdAt: r.created_at,
        completedAt: r.completed_at,
        verifiedAt: r.verified_at,
      };
    });
  }

  async isConnected(workspaceId: string): Promise<boolean> {
    return (await this.activeConnections(workspaceId)).length > 0;
  }

  private async audit(
    userId: string,
    action: string,
    entityId: string,
    after: Record<string, unknown>,
  ) {
    await this.prisma.audit_logs.create({
      data: withAuditContext({
        actor_user_id: userId,
        action,
        entity_type: action.startsWith('cloudflare.dns')
          ? 'domain'
          : 'workspace',
        entity_id: entityId,
        after: after as Prisma.InputJsonValue,
      }),
    });
  }
}
