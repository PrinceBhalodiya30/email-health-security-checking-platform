import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  DONE_FOR_YOU_FOLLOW_UP_DELAY_MS,
  DONE_FOR_YOU_JOBS,
  DONE_FOR_YOU_QUEUE,
} from '../../../infrastructure/queue/queue.constants';
import type {
  DoneForYouEmailKind,
  RunDoneForYouFollowUpPayload,
  SendDoneForYouEmailPayload,
} from '../../../infrastructure/queue/queue.types';
import type { FollowUpState } from '../domain/dfy-follow-up';
import { isWaitingStatus } from '../domain/dfy-stale';
import { OrderMetadataWriter } from './order-metadata.writer';
import { buildJobPayload } from '../../../infrastructure/queue/job-payload';

type DoneForYouJobData =
  SendDoneForYouEmailPayload | RunDoneForYouFollowUpPayload;

/**
 * Producer side (API process): creates Done for You background jobs and returns promptly. The
 * worker executes them. Enqueueing is best-effort and never fails the staff or payment action
 * that triggered it; a failure is logged and leaves a retry marker that the hourly worker sweep sends later.
 */
@Injectable()
export class DoneForYouJobsService {
  private readonly logger = new Logger(DoneForYouJobsService.name);

  constructor(
    @InjectQueue(DONE_FOR_YOU_QUEUE)
    private readonly queue: Queue<DoneForYouJobData>,
    private readonly metadata: OrderMetadataWriter,
  ) {}

  /** Same (order, kind, eventKey) yields the same jobId, so repeats collapse to one email. */
  async enqueueStatusEmail(
    orderId: string,
    kind: DoneForYouEmailKind,
    eventKey: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    const jobId = `dfy-email-${orderId}-${kind}-${eventKey}`;
    try {
      await this.queue.add(
        DONE_FOR_YOU_JOBS.SEND_STATUS_EMAIL,
        buildJobPayload(
          { orderId, kind, eventKey, idempotencyKey: jobId },
          { now },
        ),
        {
          jobId,
          // Provider outages last minutes, not seconds; the sweep covers anything longer.
          attempts: 6,
          backoff: { type: 'exponential', delay: 30_000 },
        },
      );
      return true;
    } catch (error) {
      this.logger.warn(
        `Could not queue Done for You ${kind} email for order=${orderId}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      // Redis may be down but PostgreSQL is not: leave a durable marker so the hourly sweep
      // sends this email later with the same eventKey (no duplicate if it was already sent).
      await this.markEmailForRetry(orderId, kind, eventKey, now);
      return false;
    }
  }

  async markEmailForRetry(
    orderId: string,
    kind: DoneForYouEmailKind,
    eventKey: string,
    now: Date = new Date(),
  ): Promise<void> {
    try {
      await this.metadata.mergeKey(orderId, 'emailRetry', {
        [kind]: { eventKey, failedAt: now.toISOString() },
      });
    } catch (error) {
      this.logger.error(
        `Could not record email retry marker kind=${kind} order=${orderId}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  /** Records when the job started waiting on the customer, or clears it when it stops. */
  async recordWaiting(
    orderId: string,
    status: string,
    since: Date,
  ): Promise<void> {
    try {
      await this.metadata.mergeKey(
        orderId,
        'waiting',
        isWaitingStatus(status)
          ? { status, since: since.toISOString() }
          : { status: null, since: null },
      );
    } catch (error) {
      // The sweep falls back to the job's updated_at, so this is safe to lose.
      this.logger.warn(
        `Could not record waiting time for order=${orderId}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
    }
  }

  /**
   * One follow-up scan, FOLLOW_UP_DELAY after completion. The jobId is per service job so a
   * repeated call cannot schedule a second scan.
   */
  async scheduleFollowUp(
    jobId: string,
    orderId: string,
    now: Date = new Date(),
  ): Promise<boolean> {
    const queueJobId = `dfy-followup-${jobId}`;
    const dueAt = new Date(now.getTime() + DONE_FOR_YOU_FOLLOW_UP_DELAY_MS);
    try {
      await this.queue.add(
        DONE_FOR_YOU_JOBS.RUN_FOLLOW_UP_SCAN,
        buildJobPayload({ jobId, idempotencyKey: queueJobId }, { now }),
        { jobId: queueJobId, delay: DONE_FOR_YOU_FOLLOW_UP_DELAY_MS },
      );
      const state: FollowUpState = {
        status: 'SCHEDULED',
        dueAt: dueAt.toISOString(),
        scanId: null,
        completedAt: null,
        afterScore: null,
        followUpScore: null,
        regressed: false,
        reason: null,
      };
      await this.metadata.mergeKey(orderId, 'followUp', { ...state });
      return true;
    } catch (error) {
      this.logger.warn(
        `Could not schedule Done for You follow-up scan for job=${jobId}: ${error instanceof Error ? error.message : 'unknown'}`,
      );
      return false;
    }
  }
}
