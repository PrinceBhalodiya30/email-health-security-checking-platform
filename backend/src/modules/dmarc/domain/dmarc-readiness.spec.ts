import {
  buildActionableSenders,
  buildNextSteps,
  computeCoverageWindow,
  resolveReadinessStatus,
  resolveRecommendedNextPolicy,
} from './dmarc-readiness';

const base = {
  coverageDays: 10,
  meaningfulMessageCount: 500,
  minMessages: 100,
  nonBlockedCount: 3,
  hasBlockers: false,
  currentPolicy: 'none',
};

describe('resolveReadinessStatus', () => {
  it('is INSUFFICIENT_DATA when the policy could not be read', () => {
    expect(resolveReadinessStatus({ ...base, currentPolicy: 'unknown' })).toBe(
      'INSUFFICIENT_DATA',
    );
  });

  it('is INSUFFICIENT_DATA below 7 days of coverage', () => {
    expect(resolveReadinessStatus({ ...base, coverageDays: 6 })).toBe(
      'INSUFFICIENT_DATA',
    );
  });

  it('uses the supplied minimum message volume', () => {
    expect(
      resolveReadinessStatus({
        ...base,
        meaningfulMessageCount: 99,
        minMessages: 100,
      }),
    ).toBe('INSUFFICIENT_DATA');
    expect(
      resolveReadinessStatus({
        ...base,
        meaningfulMessageCount: 99,
        minMessages: 50,
      }),
    ).toBe('READY_FOR_QUARANTINE');
  });

  it('is INSUFFICIENT_DATA when every sender is blocked', () => {
    expect(resolveReadinessStatus({ ...base, nonBlockedCount: 0 })).toBe(
      'INSUFFICIENT_DATA',
    );
  });

  it('is ACTION_REQUIRED while blockers remain', () => {
    expect(resolveReadinessStatus({ ...base, hasBlockers: true })).toBe(
      'ACTION_REQUIRED',
    );
  });

  it('moves none -> quarantine, and quarantine/reject -> reject', () => {
    expect(resolveReadinessStatus(base)).toBe('READY_FOR_QUARANTINE');
    expect(
      resolveReadinessStatus({ ...base, currentPolicy: 'quarantine' }),
    ).toBe('READY_FOR_REJECT');
    expect(resolveReadinessStatus({ ...base, currentPolicy: 'reject' })).toBe(
      'READY_FOR_REJECT',
    );
  });
});

describe('resolveRecommendedNextPolicy', () => {
  it('returns null when the policy is unknown', () => {
    expect(
      resolveRecommendedNextPolicy('ACTION_REQUIRED', 'unknown'),
    ).toBeNull();
  });

  it('follows the readiness status when ready', () => {
    expect(resolveRecommendedNextPolicy('READY_FOR_REJECT', 'quarantine')).toBe(
      'reject',
    );
    expect(resolveRecommendedNextPolicy('READY_FOR_QUARANTINE', 'none')).toBe(
      'quarantine',
    );
  });

  it('otherwise recommends the next step up from the current policy', () => {
    expect(resolveRecommendedNextPolicy('ACTION_REQUIRED', 'none')).toBe(
      'quarantine',
    );
    expect(
      resolveRecommendedNextPolicy('INSUFFICIENT_DATA', 'quarantine'),
    ).toBe('reject');
  });
});

describe('computeCoverageWindow', () => {
  const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

  it('is empty without reports', () => {
    expect(computeCoverageWindow([])).toEqual({
      coverageStart: null,
      coverageEnd: null,
      coverageDays: 0,
    });
  });

  it('counts distinct UTC days; a report ending at midnight does not spill into the next day', () => {
    const result = computeCoverageWindow([
      { begin_date: day('2026-01-01'), end_date: day('2026-01-02') },
      { begin_date: day('2026-01-02'), end_date: day('2026-01-03') },
      // overlapping duplicate day must not double count
      { begin_date: day('2026-01-02'), end_date: day('2026-01-03') },
    ]);
    expect(result.coverageDays).toBe(2);
    expect(result.coverageStart).toEqual(day('2026-01-01'));
    expect(result.coverageEnd).toEqual(day('2026-01-03'));
  });

  it('counts every day a multi-day report spans', () => {
    expect(
      computeCoverageWindow([
        { begin_date: day('2026-01-01'), end_date: day('2026-01-04') },
      ]).coverageDays,
    ).toBe(3);
  });
});

describe('buildNextSteps', () => {
  it('explains an unreadable record separately from missing data', () => {
    expect(buildNextSteps('INSUFFICIENT_DATA', 'unknown', null, 0)[0]).toMatch(
      /could not read/i,
    );
    expect(buildNextSteps('INSUFFICIENT_DATA', 'none', null, 0)[0]).toMatch(
      /at least 7 days/,
    );
  });

  it('names the blocker count and the target policy', () => {
    expect(
      buildNextSteps('ACTION_REQUIRED', 'none', 'quarantine', 2)[0],
    ).toMatch(/Fix 2 failing sender\(s\).*p=none to p=quarantine/);
  });
});

describe('buildActionableSenders', () => {
  it('lets an ignored-but-failing sender override its failing entry', () => {
    const result = buildActionableSenders(
      [
        {
          id: 's1',
          provider_name: 'Mailer',
          failing_messages: 4,
          dmarc_sender_decisions: null,
        },
      ],
      [{ id: 's1', provider_name: 'Mailer', failing_messages: 4 }],
    );
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: 's1', status: 'IGNORED' });
  });

  it('distinguishes "failing" from "never passed" in the reason', () => {
    const [failing, neverPassed] = buildActionableSenders(
      [
        {
          id: 'a',
          provider_name: 'A',
          failing_messages: 3,
          dmarc_sender_decisions: { status: 'APPROVED' },
        },
        {
          id: 'b',
          provider_name: 'B',
          failing_messages: 0,
          dmarc_sender_decisions: null,
        },
      ],
      [],
    );
    expect(failing.reason).toMatch(/3 failing message/);
    expect(failing.status).toBe('APPROVED');
    expect(neverPassed.reason).toMatch(/No DMARC-passing messages/);
    expect(neverPassed.status).toBe('UNREVIEWED');
  });
});
