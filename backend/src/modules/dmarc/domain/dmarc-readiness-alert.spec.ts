import {
  readinessAlertCopy,
  shouldAlertReadiness,
} from './dmarc-readiness-alert';

describe('shouldAlertReadiness', () => {
  it.each([
    [null, 'READY_FOR_QUARANTINE', 'none', true],
    ['INSUFFICIENT_DATA', 'READY_FOR_QUARANTINE', 'none', true],
    ['ACTION_REQUIRED', 'READY_FOR_QUARANTINE', 'none', true],
    ['ACTION_REQUIRED', 'READY_FOR_REJECT', 'quarantine', true],
    ['READY_FOR_QUARANTINE', 'READY_FOR_REJECT', 'quarantine', true],
    ['READY_FOR_QUARANTINE', 'READY_FOR_QUARANTINE', 'none', false],
    ['READY_FOR_REJECT', 'READY_FOR_QUARANTINE', 'none', false],
    ['READY_FOR_QUARANTINE', 'ACTION_REQUIRED', 'none', false],
    [null, 'INSUFFICIENT_DATA', 'none', false],
    [null, 'ACTION_REQUIRED', 'none', false],
    ['ACTION_REQUIRED', 'READY_FOR_REJECT', 'reject', false],
  ] as const)('%s -> %s (policy %s) = %s', (prev, cur, policy, expected) => {
    expect(shouldAlertReadiness(prev, cur, policy)).toBe(expected);
  });
});

describe('readinessAlertCopy', () => {
  it('hedges and states what it was based on', () => {
    const c = readinessAlertCopy('shop.example', 'READY_FOR_QUARANTINE', {
      passing: 3,
      failing: 0,
      unknown: 1,
    });
    expect(c.title).toContain('quarantine');
    expect(c.body).toContain('may be ready');
    expect(c.body).toContain('does not guarantee');
    expect(c.body).not.toMatch(/\bsafe\b/);
  });
});
