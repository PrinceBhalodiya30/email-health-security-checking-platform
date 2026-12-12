import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { openSecret, sealSecret } from '../../../common/crypto/secret-box';
import { registrableDomain } from '../../../common/domain/registrable-domain';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import {
  DNS_RESOLVER,
  DnsResolver,
} from '../../../infrastructure/dns/dns-resolver.interface';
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
  planDmarcHosted,
  planSpfHosted,
  planSpfInclude,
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

@Injectable()
export class CloudflareService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: WorkspaceAccessService,
    private readonly config: ConfigService,
    private readonly hosted: HostedDnsService,
    @Inject(CLOUDFLARE_API) private readonly api: CloudflareApi,
    @Inject(DNS_RESOLVER) private readonly resolver: DnsResolver,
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

  private async adminOf(userId: string, workspaceId: string) {
    const membership = await this.access.assertMembership(userId, workspaceId);
    this.access.assertCanAdmin(membership);
  }

  // ---- connection -----------------------------------------------------

  async status(userId: string, workspaceId: string) {
    await this.access.assertMembership(userId, workspaceId);
    const row = await this.prisma.cloudflare_connections.findUnique({
      where: { workspace_id: workspaceId },
    });
    return {
      configured: Boolean(
        (
          this.config.get<string>('CLOUDFLARE_TOKEN_ENCRYPTION_KEY') ?? ''
        ).trim(),
      ),
      connected: Boolean(row && !row.revoked_at),
      tokenLast4: row && !row.revoked_at ? row.token_last4 : null,
      lastVerifiedAt: row?.last_verified_at ?? null,
    };
  }

  async connect(userId: string, workspaceId: string, token: string) {
    await this.adminOf(userId, workspaceId);
    const key = this.key();
    let valid: boolean;
    try {
      valid = await this.api.verifyToken(token);
    } catch {
      throw new BadGatewayException(
        'Could not reach Cloudflare to verify the token.',
      );
    }
    if (!valid)
      throw new BadRequestException('Cloudflare rejected this API token.');
    const sealed = sealSecret(token, key);
    const data = {
      token_ciphertext: sealed.ciphertext,
      token_iv: sealed.iv,
      token_tag: sealed.tag,
      token_last4: token.slice(-4),
      last_verified_at: new Date(),
      revoked_at: null,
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
    });
    return this.status(userId, workspaceId);
  }

  async disconnect(userId: string, workspaceId: string) {
    await this.adminOf(userId, workspaceId);
    await this.prisma.cloudflare_connections.deleteMany({
      where: { workspace_id: workspaceId },
    });
    await this.audit(userId, 'cloudflare.disconnected', workspaceId, {
      workspaceId,
    });
    return { connected: false };
  }

  private async token(workspaceId: string): Promise<string> {
    const row = await this.prisma.cloudflare_connections.findUnique({
      where: { workspace_id: workspaceId },
    });
    if (!row || row.revoked_at) {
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

  // ---- fixes ----------------------------------------------------------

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

  private async findZone(token: string, domainName: string): Promise<CfZone> {
    const candidates = [
      ...new Set([domainName, registrableDomain(domainName) ?? domainName]),
    ];
    for (const name of candidates) {
      const zones = await this.api.findZones(token, name);
      // Cloudflare filters by name, but we still require an exact match.
      const exact = zones.find((z) => z.name.toLowerCase() === name);
      if (exact) return exact;
    }
    throw new NotFoundException(
      'This domain is not in the connected Cloudflare account.',
    );
  }

  private async records(
    token: string,
    zoneId: string,
    type: string,
    name: string,
  ): Promise<CfRecord[]> {
    return (await this.api.listRecords(token, zoneId, type, name)).filter(
      (r) => r.name.toLowerCase() === name && r.type === type,
    );
  }

  private async buildPlan(
    token: string,
    zone: CfZone,
    domain: { id: string; name: string },
    req: FixRequest,
  ): Promise<{ plan: FixPlan; spfAfter: string | null }> {
    if (req.action === 'DMARC_USE_HOSTED') {
      const hostedRow = await this.hostedHost(domain.id, 'DMARC');
      const at = [
        ...(await this.records(
          token,
          zone.id,
          'CNAME',
          `_dmarc.${domain.name}`,
        )),
        ...(await this.records(token, zone.id, 'TXT', `_dmarc.${domain.name}`)),
      ];
      return {
        plan: planDmarcHosted(domain.name, at, hostedRow),
        spfAfter: null,
      };
    }
    const txt = await this.records(token, zone.id, 'TXT', domain.name);
    let plan: FixPlan;
    if (req.action === 'SPF_USE_HOSTED') {
      plan = planSpfHosted(
        domain.name,
        txt,
        await this.hostedHost(domain.id, 'SPF'),
      );
    } else {
      const svc = req.service ? SPF_SERVICES[req.service] : undefined;
      if (!svc)
        throw new BadRequestException('Choose a supported sending service.');
      plan = planSpfInclude(domain.name, txt, svc.include);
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
    return { plan, spfAfter };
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

  private async wrap<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof CloudflareApiError) {
        if (e.status === 401 || e.status === 403) {
          throw new UnprocessableEntityException(
            'Cloudflare denied access. Check the token permissions (Zone → DNS → Edit).',
          );
        }
        throw new BadGatewayException('Cloudflare returned an error.');
      }
      throw e;
    }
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

  /**
   * Read-only preview using the workspace's stored token. Callers must have
   * authorised the caller already (workspace admin, or platform staff acting
   * on a customer's help request). The token is never returned.
   */
  async planFor(workspaceId: string, domainId: string, req: FixRequest) {
    const domain = await this.verifiedDomainIn(workspaceId, domainId);
    const token = await this.token(workspaceId);
    return this.wrap(async () => {
      const zone = await this.findZone(token, domain.name);
      const { plan } = await this.buildPlan(token, zone, domain, req);
      return { zone: zone.name, ...plan };
    });
  }

  /** Recomputes the plan at apply time: a stale preview is never trusted. */
  async applyFor(
    workspaceId: string,
    domainId: string,
    req: FixRequest,
    actor: { userId: string; proposalId?: string; proposedBy?: string },
    expectedChanges?: unknown,
  ) {
    const domain = await this.verifiedDomainIn(workspaceId, domainId);
    const token = await this.token(workspaceId);
    return this.wrap(async () => {
      const zone = await this.findZone(token, domain.name);
      const { plan } = await this.buildPlan(token, zone, domain, req);
      if (plan.blocked) throw new UnprocessableEntityException(plan.blocked);
      if (
        expectedChanges !== undefined &&
        JSON.stringify(expectedChanges) !== JSON.stringify(plan.changes)
      ) {
        throw new ConflictException(
          'Your DNS changed since this fix was proposed. Ask support to propose it again.',
        );
      }
      for (const change of plan.changes) {
        if (change.op === 'create') {
          await this.api.createRecord(token, zone.id, {
            type: change.type,
            name: change.name,
            content: change.after,
          });
        } else if (change.op === 'update') {
          await this.api.updateRecordContent(
            token,
            zone.id,
            change.recordId,
            change.after,
          );
        }
      }
      await this.audit(actor.userId, 'cloudflare.dns_fix_applied', domain.id, {
        domainId: domain.id,
        action: req.action,
        service: req.service ?? null,
        proposalId: actor.proposalId ?? null,
        proposedBy: actor.proposedBy ?? null,
        changes: plan.changes,
      });
      return {
        applied: plan.changes.filter((c) => c.op !== 'noop').length,
        changes: plan.changes,
      };
    });
  }

  async plan(userId: string, domainId: string, req: FixRequest) {
    const { workspaceId, domain } = await this.ownedDomain(userId, domainId);
    return this.planFor(workspaceId, domain.id, req);
  }

  async apply(userId: string, domainId: string, req: FixRequest) {
    const { workspaceId, domain } = await this.ownedDomain(userId, domainId);
    return this.applyFor(workspaceId, domain.id, req, { userId });
  }

  async isConnected(workspaceId: string): Promise<boolean> {
    const row = await this.prisma.cloudflare_connections.findUnique({
      where: { workspace_id: workspaceId },
    });
    return Boolean(row && !row.revoked_at);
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
