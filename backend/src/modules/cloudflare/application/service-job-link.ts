import { HttpException, HttpStatus } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

/** Order states that still entitle the customer to hands-on Done for You work. */
export const ACTIVE_DFY_ORDER_STATUSES = [
  'PAID',
  'PARTIALLY_REFUNDED',
] as const;

/** Job states that are finished; no further staff DNS work is covered. */
export const CLOSED_DFY_JOB_STATUSES = ['DONE', 'CANCELED'] as const;

/**
 * The single definition of an "open, paid Done for You job". Shared by request
 * gating, staff actions and the service-job editor so the rule cannot drift.
 */
export function paidOpenServiceJobWhere(): Prisma.service_jobsWhereInput {
  return {
    status: { notIn: [...CLOSED_DFY_JOB_STATUSES] },
    orders: { status: { in: [...ACTIVE_DFY_ORDER_STATUSES] } },
  };
}

export const DONE_FOR_YOU_REQUIRED_CODE = 'DONE_FOR_YOU_REQUIRED';
const DONE_FOR_YOU_REQUIRED_MESSAGE =
  'Staff-assisted DNS help is part of Done for You. Order Done for You for this domain to request it. You can still fix DNS yourself with Cloudflare.';

/**
 * The open (not done, not cancelled) paid Done for You job for a domain, if any. Used to tag DNS
 * proposals and changes made while a job is running so staff and the handover can see them together.
 *
 * Best-effort metadata: a lookup failure returns null and must never block or fail a DNS operation.
 * NOT for access control: use findPaidServiceJobForDomain, which fails closed.
 */
export async function openServiceJobIdForDomain(
  prisma: PrismaService,
  domainId: string,
): Promise<string | null> {
  try {
    const job = await prisma.service_jobs.findFirst({
      where: { domain_id: domainId, ...paidOpenServiceJobWhere() },
      orderBy: { created_at: 'desc' },
      select: { id: true },
    });
    return job?.id ?? null;
  } catch {
    return null;
  }
}

/**
 * Access-control lookup: the open paid Done for You job covering this domain in
 * this workspace. Unlike the metadata helper, a database error propagates (a 500,
 * never a misleading "you have not paid"), and the job must belong to the workspace.
 */
export async function findPaidServiceJobForDomain(
  prisma: PrismaService,
  domainId: string,
  workspaceId: string,
): Promise<{ id: string } | null> {
  return prisma.service_jobs.findFirst({
    where: {
      domain_id: domainId,
      workspace_id: workspaceId,
      ...paidOpenServiceJobWhere(),
    },
    orderBy: { created_at: 'desc' },
    select: { id: true },
  });
}

export function doneForYouRequiredException(): HttpException {
  return new HttpException(
    {
      statusCode: HttpStatus.PAYMENT_REQUIRED,
      error: 'Payment Required',
      message: DONE_FOR_YOU_REQUIRED_MESSAGE,
      code: DONE_FOR_YOU_REQUIRED_CODE,
    },
    HttpStatus.PAYMENT_REQUIRED,
  );
}
