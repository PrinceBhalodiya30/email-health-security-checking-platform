import {
  appendRuaToValidRecord,
  buildReplacementDmarcRecord,
  parseDmarcTags,
  validateExistingDmarcRecord,
} from './dmarc-record-tags';

describe('parseDmarcTags', () => {
  it('lower-cases keys, trims values and ignores segments without a key', () => {
    expect(
      parseDmarcTags('v=DMARC1;=x; P=Reject ; junk; rua=mailto:a@b.c'),
    ).toEqual({
      v: 'DMARC1',
      p: 'Reject',
      rua: 'mailto:a@b.c',
    });
  });
});

describe('appendRuaToValidRecord', () => {
  it('adds a rua tag when none exists', () => {
    expect(appendRuaToValidRecord('v=DMARC1; p=none', 'mailto:r@x.io')).toBe(
      'v=DMARC1; p=none; rua=mailto:r@x.io',
    );
  });

  it('preserves existing rua destinations and appends ours', () => {
    expect(
      appendRuaToValidRecord(
        'v=DMARC1; p=none; rua=mailto:old@x.io',
        'mailto:r@x.io',
      ),
    ).toBe('v=DMARC1; p=none; rua=mailto:old@x.io,mailto:r@x.io');
  });

  it('does not duplicate an address already present (case-insensitive)', () => {
    expect(
      appendRuaToValidRecord(
        'v=DMARC1; p=none; rua=MAILTO:R@x.io',
        'mailto:r@x.io',
      ),
    ).toBe('v=DMARC1; p=none; rua=MAILTO:R@x.io');
  });
});

describe('validateExistingDmarcRecord', () => {
  it('accepts a minimal valid record', () => {
    expect(validateExistingDmarcRecord('v=DMARC1; p=reject')).toEqual({
      valid: true,
      warning: null,
    });
  });

  it.each([
    ['p=none', /must start with v=DMARC1/],
    ['v=DMARC1; p', /invalid tag syntax/],
    ['v=DMARC1; p=none; p=reject', /duplicate "p=" tag/],
    ['v=DMARC1; rua=mailto:a@b.c', /missing a valid policy/],
    ['v=DMARC1; p=bogus', /missing a valid policy/],
  ])('rejects %j', (record, warning) => {
    const result = validateExistingDmarcRecord(record);
    expect(result.valid).toBe(false);
    expect(result.warning).toMatch(warning);
  });
});

describe('buildReplacementDmarcRecord', () => {
  it('builds a clean p=none record when nothing is published', () => {
    expect(buildReplacementDmarcRecord(null, 'mailto:r@x.io')).toEqual({
      newRecord: 'v=DMARC1; p=none; rua=mailto:r@x.io',
      malformedRecord: false,
      warning: null,
    });
    expect(buildReplacementDmarcRecord(null, null).newRecord).toBe(
      'v=DMARC1; p=none',
    );
  });

  it('replaces a malformed record and says why', () => {
    const result = buildReplacementDmarcRecord('v=DMARC1; p=bogus', null);
    expect(result.malformedRecord).toBe(true);
    expect(result.newRecord).toBe('v=DMARC1; p=none');
    expect(result.warning).toMatch(/missing a valid policy/);
  });

  it('keeps a valid record untouched when there is no reporting address', () => {
    expect(
      buildReplacementDmarcRecord('  v=DMARC1; p=quarantine  ', null).newRecord,
    ).toBe('v=DMARC1; p=quarantine');
  });
});
