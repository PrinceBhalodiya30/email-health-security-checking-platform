/**
 * Done for You status rules (pure, no framework). The database keeps the order as PAID once paid;
 * the customer-facing state is derived from the linked service job, so no enum change is needed.
 */
export type OrderStatusDb =
  | 'PENDING'
  | 'PAID'
  | 'FAILED'
  | 'CANCELED'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED';

export type JobStatusDb =
  | 'QUEUED'
  | 'AWAITING_ACCESS'
  | 'IN_PROGRESS'
  | 'AWAITING_CUSTOMER'
  | 'DONE'
  | 'CANCELED';

export type CustomerOrderStatus =
  | 'PENDING_PAYMENT'
  | 'PAYMENT_FAILED'
  | 'PAID'
  | 'IN_PROGRESS'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'PARTIALLY_REFUNDED'
  | 'REFUNDED';

export function deriveOrderStatus(
  order: OrderStatusDb,
  job: JobStatusDb | null,
): CustomerOrderStatus {
  switch (order) {
    case 'PENDING':
      return 'PENDING_PAYMENT';
    case 'FAILED':
      return 'PAYMENT_FAILED';
    case 'CANCELED':
      return 'CANCELLED';
    case 'REFUNDED':
      return 'REFUNDED';
    case 'PARTIALLY_REFUNDED':
      return 'PARTIALLY_REFUNDED';
    case 'PAID':
      if (job === 'DONE') return 'COMPLETED';
      if (job === 'CANCELED') return 'CANCELLED';
      if (job === 'IN_PROGRESS' || job === 'AWAITING_CUSTOMER') {
        return 'IN_PROGRESS';
      }
      if (job === 'AWAITING_ACCESS') return 'IN_PROGRESS';
      return 'PAID';
  }
}

export interface OrderProgress {
  percent: number;
  stage: string;
  /** True when the team is waiting for something from the customer. */
  waitingOnCustomer: boolean;
}

export function deriveProgress(
  order: OrderStatusDb,
  job: JobStatusDb | null,
): OrderProgress {
  const status = deriveOrderStatus(order, job);
  const waiting = job === 'AWAITING_ACCESS' || job === 'AWAITING_CUSTOMER';
  switch (status) {
    case 'PENDING_PAYMENT':
    case 'PAYMENT_FAILED':
      return {
        percent: 0,
        stage: 'Waiting for payment',
        waitingOnCustomer: false,
      };
    case 'CANCELLED':
      return { percent: 0, stage: 'Cancelled', waitingOnCustomer: false };
    case 'COMPLETED':
      return { percent: 100, stage: 'Completed', waitingOnCustomer: false };
    default:
      break;
  }
  switch (job) {
    case 'AWAITING_ACCESS':
      return {
        percent: 25,
        stage: 'Waiting for your DNS details',
        waitingOnCustomer: true,
      };
    case 'IN_PROGRESS':
      return {
        percent: 55,
        stage: 'Fixes in progress',
        waitingOnCustomer: false,
      };
    case 'AWAITING_CUSTOMER':
      return {
        percent: 55,
        stage: 'Waiting for your reply',
        waitingOnCustomer: waiting,
      };
    default:
      return {
        percent: 10,
        stage: 'Payment received, queued',
        waitingOnCustomer: false,
      };
  }
}

const TRANSITIONS: Record<JobStatusDb, JobStatusDb[]> = {
  QUEUED: ['AWAITING_ACCESS', 'IN_PROGRESS', 'CANCELED'],
  AWAITING_ACCESS: ['IN_PROGRESS', 'AWAITING_CUSTOMER', 'CANCELED'],
  IN_PROGRESS: ['AWAITING_CUSTOMER', 'AWAITING_ACCESS', 'DONE', 'CANCELED'],
  AWAITING_CUSTOMER: ['IN_PROGRESS', 'CANCELED'],
  DONE: [],
  CANCELED: [],
};

export function canTransition(from: JobStatusDb, to: JobStatusDb): boolean {
  return from === to || TRANSITIONS[from].includes(to);
}
