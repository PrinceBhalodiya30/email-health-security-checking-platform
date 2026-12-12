import { validateDmarcRecordStrict } from './dmarc-record-validation';

const RUA = 'mailto:dmarc-abc@reports.example.net';

describe('validateDmarcRecordStrict', () => {
  it('accepts a well-formed record containing the reporting address', () => {
    const r = validateDmarcRecordStrict(`v=DMARC1; p=none; rua=${RUA}`, RUA);
    expect(r).toEqual({ valid: true, errors: [], warnings: [] });
  });

  it('is case-insensitive for the reporting address and mailto scheme', () => {
    expect(
      validateDmarcRecordStrict(
        'v=DMARC1; p=reject; rua=MAILTO:DMARC-ABC@reports.example.net',
        RUA,
      ).valid,
    ).toBe(true);
  });

  it('rejects a record missing the reporting address', () => {
    const r = validateDmarcRecordStrict(
      'v=DMARC1; p=none; rua=mailto:a@b.co',
      RUA,
    );
    expect(r.valid).toBe(false);
    expect(r.errors.join(' ')).toMatch(/reporting address is missing/);
  });

  it.each([
    ['no version', 'p=none'],
    ['bad policy', 'v=DMARC1; p=bogus'],
    ['missing policy', 'v=DMARC1; rua=mailto:a@b.co'],
    ['duplicate tag', 'v=DMARC1; p=none; p=reject'],
    ['bad pct', 'v=DMARC1; p=none; pct=150'],
    ['bad adkim', 'v=DMARC1; p=none; adkim=x'],
    ['bad rua', 'v=DMARC1; p=none; rua=http://evil.example'],
    ['quotes', 'v=DMARC1; p=none; rua="mailto:a@b.co"'],
    ['newline', 'v=DMARC1; p=none;\nrua=mailto:a@b.co'],
  ])('rejects %s', (_name, record) => {
    expect(validateDmarcRecordStrict(record).valid).toBe(false);
  });

  it('warns (but allows) records over 255 characters', () => {
    const long = `v=DMARC1; p=none; rua=${RUA}; ruf=${Array.from({ length: 12 }, (_, i) => `mailto:forensics${i}@seller.example`).join(',')}`;
    const r = validateDmarcRecordStrict(long, RUA);
    expect(r.valid).toBe(true);
    expect(r.warnings.join(' ')).toMatch(/255/);
  });
});
