import { evaluateStale, waitingSince } from './dfy-stale';

const now = new Date('2026-12-31T00:00:00Z');
const ago = (d: number) => new Date(now.getTime() - d * 24 * 3_600_000);

describe('evaluateStale', () => {
  it.each([
    [4, null],
    [5, 'REMINDER_1'],
    [9, 'REMINDER_1'],
    [10, 'REMINDER_2'],
    [29, 'REMINDER_2'],
    [30, 'CLOSE'],
    [90, 'CLOSE'],
  ])('after %i days', (days, expected) => {
    expect(evaluateStale('AWAITING_ACCESS', ago(days), now)).toBe(expected);
  });
  it('ignores jobs that are not waiting on the customer', () => {
    expect(evaluateStale('IN_PROGRESS', ago(60), now)).toBeNull();
    expect(evaluateStale('DONE', ago(60), now)).toBeNull();
  });
});

describe('waitingSince', () => {
  const fallback = ago(1);
  it('uses the recorded time for the same status', () => {
    const since = ago(7).toISOString();
    expect(
      waitingSince(
        { waiting: { status: 'AWAITING_CUSTOMER', since } },
        'AWAITING_CUSTOMER',
        fallback,
      ),
    ).toEqual(new Date(since));
  });
  it('falls back when missing, for another status, or invalid', () => {
    expect(waitingSince({}, 'AWAITING_ACCESS', fallback)).toBe(fallback);
    expect(
      waitingSince(
        { waiting: { status: 'AWAITING_ACCESS', since: ago(7).toISOString() } },
        'AWAITING_CUSTOMER',
        fallback,
      ),
    ).toBe(fallback);
    expect(
      waitingSince(
        { waiting: { status: 'AWAITING_ACCESS', since: 'x' } },
        'AWAITING_ACCESS',
        fallback,
      ),
    ).toBe(fallback);
  });
});
