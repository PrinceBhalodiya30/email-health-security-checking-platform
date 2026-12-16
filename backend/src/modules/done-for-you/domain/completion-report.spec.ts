import { buildCompletionReport } from './completion-report';

const scan = (score: number | null) => ({
  scanId: 's',
  score,
  grade: null,
  completedAt: null,
});
const base = {
  domain: 'shop.example',
  agreedFixes: ['Publish SPF'],
  fixPlanSteps: [],
  teamNotes: null,
  now: new Date('2026-01-01T00:00:00Z'),
};

describe('buildCompletionReport', () => {
  it('reports the score change and is honest when it did not improve', () => {
    expect(
      buildCompletionReport({ ...base, before: scan(40), after: scan(85) })
        .scoreChange,
    ).toBe(45);
    expect(
      buildCompletionReport({ ...base, before: scan(60), after: scan(50) })
        .summary,
    ).toMatch(/\(-10\)/);
  });

  it('does not invent a change when a score is missing', () => {
    const r = buildCompletionReport({
      ...base,
      before: scan(null),
      after: scan(80),
    });
    expect(r.scoreChange).toBeNull();
    expect(r.summary).not.toMatch(/moved|\+/);
  });
});
