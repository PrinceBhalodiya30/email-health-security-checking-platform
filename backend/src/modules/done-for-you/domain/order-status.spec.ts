import {
  canTransition,
  deriveOrderStatus,
  deriveProgress,
} from './order-status';

describe('deriveOrderStatus', () => {
  it('maps unpaid and terminal order states directly', () => {
    expect(deriveOrderStatus('PENDING', null)).toBe('PENDING_PAYMENT');
    expect(deriveOrderStatus('FAILED', null)).toBe('PAYMENT_FAILED');
    expect(deriveOrderStatus('CANCELED', null)).toBe('CANCELLED');
    expect(deriveOrderStatus('REFUNDED', 'DONE')).toBe('REFUNDED');
    expect(deriveOrderStatus('PARTIALLY_REFUNDED', 'IN_PROGRESS')).toBe(
      'PARTIALLY_REFUNDED',
    );
  });

  it('derives paid-order progress from the service job', () => {
    expect(deriveOrderStatus('PAID', null)).toBe('PAID');
    expect(deriveOrderStatus('PAID', 'QUEUED')).toBe('PAID');
    expect(deriveOrderStatus('PAID', 'AWAITING_ACCESS')).toBe('IN_PROGRESS');
    expect(deriveOrderStatus('PAID', 'IN_PROGRESS')).toBe('IN_PROGRESS');
    expect(deriveOrderStatus('PAID', 'AWAITING_CUSTOMER')).toBe('IN_PROGRESS');
    expect(deriveOrderStatus('PAID', 'DONE')).toBe('COMPLETED');
    expect(deriveOrderStatus('PAID', 'CANCELED')).toBe('CANCELLED');
  });

  it('never shows progress before payment', () => {
    expect(deriveProgress('PENDING', null).percent).toBe(0);
    expect(deriveProgress('PENDING', 'IN_PROGRESS').percent).toBe(0);
    expect(deriveProgress('PAID', 'DONE').percent).toBe(100);
    expect(deriveProgress('PAID', 'AWAITING_ACCESS').waitingOnCustomer).toBe(
      true,
    );
  });
});

describe('canTransition', () => {
  it('allows the working path and forbids leaving terminal states', () => {
    expect(canTransition('QUEUED', 'IN_PROGRESS')).toBe(true);
    expect(canTransition('IN_PROGRESS', 'DONE')).toBe(true);
    expect(canTransition('QUEUED', 'DONE')).toBe(false);
    expect(canTransition('DONE', 'IN_PROGRESS')).toBe(false);
    expect(canTransition('CANCELED', 'QUEUED')).toBe(false);
    expect(canTransition('DONE', 'DONE')).toBe(true);
  });
});
