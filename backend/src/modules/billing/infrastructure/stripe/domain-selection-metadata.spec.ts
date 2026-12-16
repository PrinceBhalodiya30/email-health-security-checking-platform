import {
  decodeDomainSelection,
  encodeDomainSelection,
} from './domain-selection-metadata';

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('domain selection metadata', () => {
  it('round-trips up to 25 ids with every value under Stripe’s 500 character limit', () => {
    const ids = Array.from({ length: 25 }, (_, i) => uuid(i));
    const meta = encodeDomainSelection(ids);
    for (const v of Object.values(meta))
      expect(v.length).toBeLessThanOrEqual(500);
    expect(decodeDomainSelection(meta)).toEqual(ids);
  });

  it('de-duplicates and handles empty or missing metadata', () => {
    expect(encodeDomainSelection([])).toEqual({});
    expect(decodeDomainSelection(undefined)).toEqual([]);
    expect(decodeDomainSelection({})).toEqual([]);
    expect(
      decodeDomainSelection(encodeDomainSelection([uuid(1), uuid(1)])),
    ).toEqual([uuid(1)]);
  });
});
