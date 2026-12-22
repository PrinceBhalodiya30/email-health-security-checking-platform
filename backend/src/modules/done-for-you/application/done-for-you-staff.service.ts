import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { buildCompletionReport, ReportScan } from '../domain/completion-report';
import {
  answersToStrings,
  appliedDnsChanges,
  buildPlatformEvidence,
  diffDnsRecords,
  outstandingFromChecks,
  platformNotesFromMetadata,
} from '../domain/completion-evidence';
import { completionBlockers } from '../domain/dfy-completion-gate';
import { emailKindForStatus } from '../domain/dfy-emails';
import { followUpFromMetadata } from '../domain/dfy-follow-up';
import {
  fixesApprovalFromMetadata,
  scopeFromMetadata,
} from '../domain/dfy-scope';
import { DoneForYouJobsService } from './done-for-you-jobs.service';
import { setMetadataKey } from './order-metadata.writer';
import {
  canTransition,
  deriveOrderStatus,
  JobStatusDb,
} from '../domain/order-status';
import { withAuditContext } from '../../../common/audit/with-audit-context';

export interface StaffJobUpdate {
  status?: JobStatusDb;
  assignedToUserId?: string | null;
  internalNotes?: string | null;
  /** Written by staff for the customer. The customer's own notes (customer_notes) are never edited here. */
  teamNotes?: string | null;
  beforeScanId?: string | null;
  afterScanId?: string | null;
  fixPlanId?: string | null;
  agreedFixes?: string[];
  platformEvidence?: { platform: string; note: string }[];
  platformEvidenceWaiver?: string;
}

const SCAN_DONE = ['COMPLETE', 'PARTIAL'] as const;

function reportScan(s: {
  id: string;
  score_total: number | null;
  grade: string | null;
  completed_at: Date | null;
}): ReportScan {
  return {
    scanId: s.id,
    score: s.score_total,
    grade: s.grade,
    completedAt: s.completed_at?.toISOString() ?? null,
  };
}

/** Platform-ADMIN (service team) management of Done for You service jobs. */
@Injectable()
export class DoneForYouStaffService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jobs: DoneForYouJobsService,
  ) {}

  async listJobs(query: {
    status?: JobStatusDb;
    search?: string;
    page: number;
    limit: number;
  }) {
    const search = query.search?.trim();
    const where: Prisma.service_jobsWhereInput = {
      orders: { status: { in: ['PAID', 'PARTIALLY_REFUNDED', 'REFUNDED'] } },
      ...(query.status ? { status: query.status } : {}),
      ...(search
        ? {
            OR: [
              {
                orders: {
                  domain_name: { contains: search, mode: 'insensitive' },
                },
              },
              {
                orders: {
                  customer_email: { contains: search, mode: 'insensitive' },
                },
              },
            ],
          }
        : {}),
    };
    const [total, rows] = await Promise.all([
      this.prisma.service_jobs.count({ where }),
      this.prisma.service_jobs.findMany({
        where,
        orderBy: { created_at: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        include: {
          orders: {
            select: {
              id: true,
              status: true,
              domain_name: true,
              customer_email: true,
              workspace_id: true,
              paid_at: true,
            },
          },
        },
      }),
    ]);
    return {
      total,
      page: query.page,
      limit: query.limit,
      items: rows.map((j) => ({
        id: j.id,
        status: j.status,
        orderId: j.order_id,
        orderStatus: j.orders.status,
        domainName: j.orders.domain_name,
        customerEmail: j.orders.customer_email,
        workspaceId: j.orders.workspace_id,
        assignedToUserId: j.assigned_to_user_id,
        paidAt: j.orders.paid_at?.toISOString() ?? null,
        createdAt: j.created_at.toISOString(),
      })),
    };
  }

  async getJob(jobId: string) {
    const j = await this.prisma.service_jobs.findUnique({
      where: { id: jobId },
      include: {
        orders: true,
        scans_service_jobs_before_scan_idToscans: true,
        scans_service_jobs_after_scan_idToscans: true,
        // DNS work done while this job was open (linked when it was created).
        dns_fix_proposals: {
          orderBy: { created_at: 'desc' },
          take: 20,
          select: {
            id: true,
            status: true,
            action: true,
            service: true,
            created_at: true,
            applied_at: true,
          },
        },
        cloudflare_dns_changes: {
          orderBy: { created_at: 'desc' },
          take: 20,
          select: {
            id: true,
            status: true,
            action: true,
            service: true,
            changes: true,
            created_at: true,
            verified_at: true,
            reverted_at: true,
          },
        },
      },
    });
    if (!j) throw new NotFoundException('Service job not found.');
    const meta =
      j.orders.metadata &&
      typeof j.orders.metadata === 'object' &&
      !Array.isArray(j.orders.metadata)
        ? (j.orders.metadata as Record<string, unknown>)
        : {};
    return {
      id: j.id,
      status: j.status,
      customerStatus: deriveOrderStatus(j.orders.status, j.status),
      orderId: j.order_id,
      orderStatus: j.orders.status,
      workspaceId: j.workspace_id,
      domainId: j.domain_id,
      domainName: j.orders.domain_name,
      customerEmail: j.orders.customer_email,
      assignedToUserId: j.assigned_to_user_id,
      dnsHost: j.dns_host,
      accessNotes: j.access_notes,
      /** Read-only for staff: what the customer wrote. */
      customerNotes: j.customer_notes,
      teamNotes: j.team_notes,
      internalNotes: j.internal_notes,
      beforeScanId: j.before_scan_id,
      afterScanId: j.after_scan_id,
      fixPlanId: j.fix_plan_id,
      agreedFixes: Array.isArray(meta.agreedFixes) ? meta.agreedFixes : [],
      agreedFixesApproval: fixesApprovalFromMetadata(
        meta,
        Array.isArray(meta.agreedFixes) ? (meta.agreedFixes as string[]) : [],
      ),
      platforms: scopeFromMetadata(meta)?.platforms ?? [],
      otherPlatformName: scopeFromMetadata(meta)?.otherPlatformName ?? null,
      platformEvidence: platformNotesFromMetadata(meta),
      dnsActivity: {
        proposals: j.dns_fix_proposals.map((p) => ({
          id: p.id,
          status: p.status,
          action: p.action,
          service: p.service,
          createdAt: p.created_at.toISOString(),
          appliedAt: p.applied_at?.toISOString() ?? null,
        })),
        changes: j.cloudflare_dns_changes.map((c) => ({
          id: c.id,
          status: c.status,
          action: c.action,
          service: c.service,
          recordCount: Array.isArray(c.changes) ? c.changes.length : 0,
          createdAt: c.created_at.toISOString(),
          verifiedAt: c.verified_at?.toISOString() ?? null,
          revertedAt: c.reverted_at?.toISOString() ?? null,
        })),
      },
      authorisation: scopeFromMetadata(meta)?.authorisation ?? null,
      followUp: followUpFromMetadata(meta),
      startedAt: j.started_at?.toISOString() ?? null,
      completedAt: j.completed_at?.toISOString() ?? null,
      createdAt: j.created_at.toISOString(),
      completionReport: meta.completionReport ?? null,
    };
  }

  private assertJobCanBeUpdated(
    job: { status: JobStatusDb; orders: { status: string } },
    dto: StaffJobUpdate,
  ): JobStatusDb {
    if (job.status === 'DONE' || job.status === 'CANCELED') {
      throw new ConflictException('This job is closed and cannot be changed.');
    }
    if (
      job.orders.status === 'REFUNDED' &&
      dto.status !== undefined &&
      dto.status !== 'CANCELED'
    ) {
      throw new ConflictException(
        'The order was refunded: the job can only be cancelled.',
      );
    }
    if (
      dto.status === 'DONE' &&
      job.orders.status !== 'PAID' &&
      job.orders.status !== 'PARTIALLY_REFUNDED'
    ) {
      throw new ConflictException('Only a paid order can be marked complete.');
    }
    const target = dto.status ?? job.status;
    if (!canTransition(job.status, target)) {
      throw new ConflictException(
        `A job cannot move from ${job.status} to ${target}.`,
      );
    }
    return target;
  }

  private async assertDomainScan(
    tx: Prisma.TransactionClient,
    domainId: string | null,
    scanId: string,
  ): Promise<void> {
    const scan = await tx.scans.findFirst({
      where: {
        id: scanId,
        domain_id: domainId,
        status: { in: [...SCAN_DONE] },
      },
    });
    if (!scan) {
      throw new ConflictException(
        'The scan must be a completed scan of this job’s domain.',
      );
    }
  }

  private async assertFixPlanForDomain(
    tx: Prisma.TransactionClient,
    domainId: string | null,
    fixPlanId: string,
  ): Promise<void> {
    const plan = await tx.fix_plans.findFirst({
      where: { id: fixPlanId, scans: { domain_id: domainId } },
      select: { id: true },
    });
    if (!plan) {
      throw new ConflictException(
        'The fix plan must belong to this job’s domain.',
      );
    }
  }

  private async assertAdminAssignee(
    tx: Prisma.TransactionClient,
    userId: string,
  ): Promise<void> {
    const staff = await tx.users.findFirst({
      where: { id: userId, role: 'ADMIN' },
      select: { id: true },
    });
    if (!staff) {
      throw new ConflictException('Jobs can only be assigned to admins.');
    }
  }

  private async applyScanAndRelationUpdates(
    tx: Prisma.TransactionClient,
    job: { domain_id: string | null; before_scan_id: string | null },
    dto: StaffJobUpdate,
    data: Prisma.service_jobsUncheckedUpdateInput,
  ): Promise<void> {
    if (dto.beforeScanId) {
      await this.assertDomainScan(tx, job.domain_id, dto.beforeScanId);
    }
    if (dto.beforeScanId !== undefined) data.before_scan_id = dto.beforeScanId;

    if (dto.afterScanId) {
      const beforeId = data.before_scan_id ?? job.before_scan_id;
      if (dto.afterScanId === beforeId) {
        throw new ConflictException(
          'The after-scan must differ from the before-scan.',
        );
      }
      await this.assertDomainScan(tx, job.domain_id, dto.afterScanId);
    }
    if (dto.afterScanId !== undefined) data.after_scan_id = dto.afterScanId;

    if (dto.fixPlanId) {
      await this.assertFixPlanForDomain(tx, job.domain_id, dto.fixPlanId);
    }
    if (dto.fixPlanId !== undefined) data.fix_plan_id = dto.fixPlanId;

    if (dto.assignedToUserId) {
      await this.assertAdminAssignee(tx, dto.assignedToUserId);
    }
    if (dto.assignedToUserId !== undefined) {
      data.assigned_to_user_id = dto.assignedToUserId;
    }
  }

  private async buildJobFieldUpdate(
    tx: Prisma.TransactionClient,
    job: {
      domain_id: string | null;
      before_scan_id: string | null;
      status: JobStatusDb;
      started_at: Date | null;
    },
    dto: StaffJobUpdate,
    target: JobStatusDb,
  ): Promise<Prisma.service_jobsUncheckedUpdateInput> {
    const data: Prisma.service_jobsUncheckedUpdateInput = {};
    await this.applyScanAndRelationUpdates(tx, job, dto, data);
    if (dto.internalNotes !== undefined) {
      data.internal_notes = dto.internalNotes;
    }
    if (dto.teamNotes !== undefined) {
      data.team_notes = dto.teamNotes;
    }
    if (target !== job.status) {
      data.status = target;
      if (target === 'IN_PROGRESS' && !job.started_at) {
        data.started_at = new Date();
      }
    }
    return data;
  }

  private async prepareJobCompletion(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    job: {
      id: string;
      domain_id: string | null;
      before_scan_id: string | null;
      after_scan_id: string | null;
      fix_plan_id: string | null;
      started_at: Date | null;
      created_at: Date;
      team_notes: string | null;
      orders: { domain_name: string | null };
    },
    data: Prisma.service_jobsUncheckedUpdateInput,
    meta: Record<string, unknown>,
    dto: StaffJobUpdate,
  ): Promise<void> {
    const beforeId = (data.before_scan_id ?? job.before_scan_id) as
      | string
      | null;
    const afterId = (data.after_scan_id ?? job.after_scan_id) as string | null;
    if (!beforeId || !afterId) {
      throw new ConflictException(
        'Record the before-scan and the after-scan before completing the job.',
      );
    }
    const agreed = Array.isArray(meta.agreedFixes)
      ? (meta.agreedFixes as string[])
      : [];
    if (agreed.length === 0) {
      throw new ConflictException(
        'Record the fixes agreed with the customer before completing the job.',
      );
    }
    const planId = (data.fix_plan_id ?? job.fix_plan_id) as string | null;
    const [before, after, steps, dnsRows, afterChecks] = await Promise.all([
      tx.scans.findUniqueOrThrow({ where: { id: beforeId } }),
      tx.scans.findUniqueOrThrow({ where: { id: afterId } }),
      planId
        ? tx.fix_plan_steps.findMany({
            where: { fix_plan_id: planId },
            orderBy: { step_order: 'asc' },
            select: { title: true },
          })
        : Promise.resolve([]),
      tx.dns_records.findMany({
        where: { scan_id: { in: [beforeId, afterId] } },
        select: {
          scan_id: true,
          query_name: true,
          record_type: true,
          rcode: true,
          answers: true,
        },
      }),
      tx.scan_checks.findMany({
        where: { scan_id: afterId },
        select: { check_type: true, status: true, summary: true },
      }),
    ]);
    if (
      before.completed_at &&
      after.completed_at &&
      after.completed_at.getTime() <= before.completed_at.getTime()
    ) {
      throw new ConflictException(
        'The after-scan must be completed later than the before-scan.',
      );
    }
    const startedAt = job.started_at ?? (data.started_at as Date | undefined);
    if (
      startedAt &&
      after.completed_at &&
      after.completed_at.getTime() < startedAt.getTime()
    ) {
      throw new ConflictException(
        'The after-scan must be run after the work started.',
      );
    }
    const dnsChanges = await tx.cloudflare_dns_changes.findMany({
      where: {
        reverted_at: null,
        OR: [
          { service_job_id: job.id },
          ...(job.domain_id
            ? [
                {
                  domain_id: job.domain_id,
                  created_at: { gte: job.created_at },
                },
              ]
            : []),
        ],
      },
      select: {
        status: true,
        verified_at: true,
        completed_at: true,
        created_at: true,
        action: true,
        service: true,
        changes: true,
      },
      orderBy: { created_at: 'asc' },
    });
    const waiver = dto.platformEvidenceWaiver?.trim() || null;
    const blockers = completionBlockers({
      approvalPresent: fixesApprovalFromMetadata(meta, agreed) !== null,
      dnsChanges: dnsChanges.map((c) => ({
        status: c.status,
        verifiedAt: c.verified_at,
        completedAt: c.completed_at,
      })),
      afterScanCompletedAt: after.completed_at,
      scopePlatforms: scopeFromMetadata(meta)?.platforms ?? [],
      evidencePlatforms: platformNotesFromMetadata(meta).map((n) => n.platform),
      platformWaiver: waiver,
    });
    if (blockers.length > 0) {
      throw new ConflictException(
        `This job cannot be completed yet: ${blockers.join(' ')}`,
      );
    }
    if (waiver) {
      await tx.audit_logs.create({
        data: withAuditContext({
          actor_user_id: actorUserId,
          action: 'done_for_you.platform_evidence_waived',
          entity_type: 'service_job',
          entity_id: job.id,
          before: {},
          after: { reason: waiver },
        }),
      });
    }
    const observed = (scanId: string) =>
      dnsRows
        .filter((r) => r.scan_id === scanId)
        .map((r) => ({
          name: r.query_name,
          type: r.record_type,
          rcode: r.rcode,
          answers: answersToStrings(r.answers),
        }));
    const completedAt = new Date();
    data.completed_at = completedAt;
    meta.completionReport = buildCompletionReport({
      domain: job.orders.domain_name ?? '',
      before: reportScan(before),
      after: reportScan(after),
      agreedFixes: agreed,
      fixPlanSteps: steps.map((s) => s.title),
      teamNotes:
        (data.team_notes as string | null | undefined) ?? job.team_notes,
      now: completedAt,
      dnsEvidence: diffDnsRecords(observed(beforeId), observed(afterId)),
      outstanding: outstandingFromChecks(
        afterChecks.map((c) => ({
          checkType: c.check_type,
          status: c.status,
          summary: c.summary,
        })),
      ),
      appliedChanges: appliedDnsChanges(
        dnsChanges.filter((c) => c.status === 'VERIFIED'),
      ),
      platformEvidence: buildPlatformEvidence(
        scopeFromMetadata(meta)?.platforms ?? [],
        platformNotesFromMetadata(meta),
      ),
    });
  }

  private async auditJobUpdate(
    tx: Prisma.TransactionClient,
    actorUserId: string,
    job: {
      id: string;
      status: JobStatusDb;
      assigned_to_user_id: string | null;
      before_scan_id: string | null;
      after_scan_id: string | null;
      fix_plan_id: string | null;
      orders: { metadata: unknown };
    },
    dto: StaffJobUpdate,
    target: JobStatusDb,
  ): Promise<void> {
    const priorMeta =
      job.orders.metadata &&
      typeof job.orders.metadata === 'object' &&
      !Array.isArray(job.orders.metadata)
        ? (job.orders.metadata as Record<string, unknown>)
        : {};
    const changed: Record<
      string,
      {
        before: Prisma.InputJsonValue | null;
        after: Prisma.InputJsonValue | null;
      }
    > = {};
    const track = (
      key: string,
      before: Prisma.InputJsonValue | null | undefined,
      after: Prisma.InputJsonValue | null | undefined,
    ) => {
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        changed[key] = { before: before ?? null, after: after ?? null };
      }
    };
    track('status', job.status, target);
    if (dto.assignedToUserId !== undefined) {
      track('assignedToUserId', job.assigned_to_user_id, dto.assignedToUserId);
    }
    if (dto.beforeScanId !== undefined) {
      track('beforeScanId', job.before_scan_id, dto.beforeScanId);
    }
    if (dto.afterScanId !== undefined) {
      track('afterScanId', job.after_scan_id, dto.afterScanId);
    }
    if (dto.fixPlanId !== undefined) {
      track('fixPlanId', job.fix_plan_id, dto.fixPlanId);
    }
    if (dto.agreedFixes !== undefined) {
      track(
        'agreedFixes',
        (priorMeta.agreedFixes as string[] | undefined) ?? [],
        dto.agreedFixes,
      );
    }
    await tx.audit_logs.create({
      data: withAuditContext({
        actor_user_id: actorUserId,
        action: 'done_for_you.job_updated',
        entity_type: 'service_job',
        entity_id: job.id,
        before: { status: job.status },
        after: { status: target, fields: Object.keys(dto), changes: changed },
      }),
    });
  }

  private mergePlatformEvidence(
    meta: Record<string, unknown>,
    incoming: NonNullable<StaffJobUpdate['platformEvidence']>,
  ) {
    const existing = new Map(
      platformNotesFromMetadata(meta).map((n) => [n.platform, n]),
    );
    const now = new Date().toISOString();
    return incoming.map((e) => ({
      platform: e.platform,
      note: e.note,
      recordedAt:
        existing.get(e.platform)?.note === e.note
          ? existing.get(e.platform)?.recordedAt || now
          : now,
    }));
  }

  private shouldPromptFixesApproval(
    originalMetadata: unknown,
    nextFixes: unknown,
    target: JobStatusDb,
  ): boolean {
    if (
      target === 'AWAITING_CUSTOMER' ||
      target === 'DONE' ||
      target === 'CANCELED'
    ) {
      return false;
    }
    if (!Array.isArray(nextFixes) || nextFixes.length === 0) return false;
    const origMeta =
      originalMetadata &&
      typeof originalMetadata === 'object' &&
      !Array.isArray(originalMetadata)
        ? (originalMetadata as Record<string, unknown>)
        : {};
    const prevFixes = Array.isArray(origMeta.agreedFixes)
      ? origMeta.agreedFixes
      : [];
    return JSON.stringify(prevFixes) !== JSON.stringify(nextFixes);
  }

  async updateJob(actorUserId: string, jobId: string, dto: StaffJobUpdate) {
    let moved: { orderId: string; status: JobStatusDb; at: Date } | null = null;
    let fixesApprovalPrompt: { orderId: string; at: Date } | null = null;
    await this.prisma.$transaction(async (tx) => {
      // Serialise concurrent staff edits of one job: the second waits, re-reads the new state and
      // fails the transition check instead of both passing it and double-sending emails.
      await tx.$queryRaw`SELECT id FROM service_jobs WHERE id = ${jobId} FOR UPDATE`;
      const job = await tx.service_jobs.findUnique({
        where: { id: jobId },
        include: { orders: true },
      });
      if (!job) throw new NotFoundException('Service job not found.');
      const target = this.assertJobCanBeUpdated(job, dto);
      const data = await this.buildJobFieldUpdate(tx, job, dto, target);

      const meta =
        job.orders.metadata &&
        typeof job.orders.metadata === 'object' &&
        !Array.isArray(job.orders.metadata)
          ? { ...(job.orders.metadata as Record<string, unknown>) }
          : {};
      if (dto.agreedFixes !== undefined) meta.agreedFixes = dto.agreedFixes;
      if (dto.platformEvidence !== undefined) {
        meta.platformEvidence = this.mergePlatformEvidence(
          meta,
          dto.platformEvidence,
        );
      }
      if (target === 'DONE') {
        await this.prepareJobCompletion(tx, actorUserId, job, data, meta, dto);
      }

      await tx.service_jobs.update({ where: { id: job.id }, data });
      if (target !== job.status) {
        moved = { orderId: job.order_id, status: target, at: new Date() };
      }
      if (dto.agreedFixes !== undefined) {
        await setMetadataKey(tx, job.order_id, 'agreedFixes', meta.agreedFixes);
        if (
          this.shouldPromptFixesApproval(
            job.orders.metadata,
            meta.agreedFixes,
            target,
          )
        ) {
          fixesApprovalPrompt = { orderId: job.order_id, at: new Date() };
        }
      }
      if (dto.platformEvidence !== undefined) {
        await setMetadataKey(
          tx,
          job.order_id,
          'platformEvidence',
          meta.platformEvidence,
        );
      }
      if (target === 'DONE') {
        await setMetadataKey(
          tx,
          job.order_id,
          'completionReport',
          meta.completionReport,
        );
      }
      await this.auditJobUpdate(tx, actorUserId, job, dto, target);
    });
    await this.notifyStatusChange(jobId, moved);
    if (fixesApprovalPrompt) {
      const prompt = fixesApprovalPrompt as { orderId: string; at: Date };
      await this.jobs.enqueueStatusEmail(
        prompt.orderId,
        'AWAITING_CUSTOMER',
        `fixes-${prompt.at.getTime()}`,
        prompt.at,
      );
    }
    return this.getJob(jobId);
  }

  /**
   * Re-opens a mistakenly completed job (DONE only). The old completion report is cleared so the
   * customer never sees "complete" for work that is not, and the reason is audited. Cancelled
   * jobs and refunded orders stay closed.
   */
  async reopenJob(actorUserId: string, jobId: string, reason: string) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM service_jobs WHERE id = ${jobId} FOR UPDATE`;
      const job = await tx.service_jobs.findUnique({
        where: { id: jobId },
        include: { orders: { select: { status: true } } },
      });
      if (!job) throw new NotFoundException('Service job not found.');
      if (job.status !== 'DONE') {
        throw new ConflictException('Only a completed job can be re-opened.');
      }
      if (
        job.orders.status === 'REFUNDED' ||
        job.orders.status === 'PARTIALLY_REFUNDED'
      ) {
        throw new ConflictException(
          'A refunded order cannot be re-opened. Review the refund first.',
        );
      }
      await tx.service_jobs.update({
        where: { id: job.id },
        data: { status: 'IN_PROGRESS', completed_at: null },
      });
      await setMetadataKey(tx, job.order_id, 'completionReport', null);
      await tx.audit_logs.create({
        data: withAuditContext({
          actor_user_id: actorUserId,
          action: 'done_for_you.job_reopened',
          entity_type: 'service_job',
          entity_id: job.id,
          before: {
            status: 'DONE',
            completedAt: job.completed_at?.toISOString() ?? null,
          },
          after: { status: 'IN_PROGRESS', reason: reason.trim() },
        }),
      });
    });
    return this.getJob(jobId);
  }

  /** After the transaction has committed: queue the customer email and, on DONE, the follow-up scan. */
  private async notifyStatusChange(
    jobId: string,
    moved: { orderId: string; status: JobStatusDb; at: Date } | null,
  ): Promise<void> {
    if (!moved) return;
    await this.jobs.recordWaiting(moved.orderId, moved.status, moved.at);
    const kind = emailKindForStatus(moved.status);
    if (kind) {
      await this.jobs.enqueueStatusEmail(
        moved.orderId,
        kind,
        String(moved.at.getTime()),
        moved.at,
      );
    }
    if (moved.status === 'DONE') {
      await this.jobs.scheduleFollowUp(jobId, moved.orderId, moved.at);
    }
  }
}
