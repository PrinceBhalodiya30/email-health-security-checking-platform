import {
  answersToStrings,
  buildPlatformEvidence,
  diffDnsRecords,
  outstandingFromChecks,
  platformNotesFromMetadata,
} from './completion-evidence';

const rec = (
  name: string,
  type: string,
  answers: string[],
  rcode = 'NOERROR',
) => ({
  name,
  type,
  rcode,
  answers,
});

describe('diffDnsRecords', () => {
  it('reports added, changed and removed records, and ignores unchanged ones', () => {
    const d = diffDnsRecords(
      [
        rec('shop.example', 'TXT', ['v=spf1 -all']),
        rec('_dmarc.shop.example', 'TXT', ['v=DMARC1; p=none']),
        rec('old.shop.example', 'TXT', ['gone']),
        rec('same.shop.example', 'TXT', ['x']),
      ],
      [
        rec('shop.example', 'TXT', ['v=spf1 include:_spf.google.com -all']),
        rec('_dmarc.shop.example', 'TXT', ['v=DMARC1; p=none']),
        rec('same.shop.example', 'TXT', ['x']),
        rec('s1._domainkey.shop.example', 'CNAME', [
          's1.domainkey.example.net',
        ]),
        rec('old.shop.example', 'TXT', [], 'NODATA'),
      ],
    );
    const by = Object.fromEntries(d.changes.map((c) => [c.name, c.change]));
    expect(by).toEqual({
      'shop.example': 'CHANGED',
      's1._domainkey.shop.example': 'ADDED',
      'old.shop.example': 'REMOVED',
    });
    expect(d.note).toContain('may include changes not made by us');
  });

  it('does not treat a failed lookup as a removal', () => {
    const d = diffDnsRecords(
      [rec('shop.example', 'TXT', ['v=spf1 -all'])],
      [rec('shop.example', 'TXT', [], 'SERVFAIL')],
    );
    expect(d.changes).toEqual([]);
  });

  it('is order-insensitive and merges duplicate rows', () => {
    const d = diffDnsRecords(
      [rec('a.example', 'TXT', ['1', '2'])],
      [rec('a.example', 'TXT', ['2']), rec('a.example', 'TXT', ['1'])],
    );
    expect(d.changes).toEqual([]);
  });

  it('caps the list and flags truncation', () => {
    const after = Array.from({ length: 50 }, (_, i) =>
      rec(`h${i}.example`, 'TXT', ['v']),
    );
    const d = diffDnsRecords([], after);
    expect(d.changes).toHaveLength(40);
    expect(d.truncated).toBe(true);
  });

  it('strips control characters and truncates long values', () => {
    const d = diffDnsRecords(
      [],
      [rec('a.example', 'TXT', [`x\u0000\n${'y'.repeat(400)}`])],
    );
    expect(d.changes[0].after[0].length).toBeLessThanOrEqual(300);
    expect(d.changes[0].after[0].includes('\u0000')).toBe(false);
    expect(d.changes[0].after[0].includes('\n')).toBe(false);
  });
});

describe('answersToStrings', () => {
  it('handles strings, chunk arrays and objects', () => {
    expect(
      answersToStrings(['a', ['b', 'c'], { data: 'd' }, { exchange: 'mx' }]),
    ).toEqual(['a', 'bc', 'd', 'mx']);
    expect(answersToStrings(null)).toEqual([]);
  });
});

describe('outstandingFromChecks', () => {
  it('lists only open items, worst first, and never lists PASS or INFO', () => {
    const r = outstandingFromChecks([
      { checkType: 'SPF', status: 'PASS', summary: 'ok' },
      { checkType: 'BIMI', status: 'INFO', summary: null },
      { checkType: 'MTA_STS', status: 'SKIPPED', summary: 'not run' },
      { checkType: 'DKIM', status: 'WARN', summary: 'one selector' },
      { checkType: 'DMARC', status: 'FAIL', summary: 'p=none' },
      { checkType: 'TLS_RPT', status: 'ERROR', summary: null },
    ]);
    expect(r.items.map((i) => `${i.checkType}:${i.status}`)).toEqual([
      'DMARC:FAIL',
      'DKIM:WARNING',
      'MTA_STS:NOT_ASSESSED',
      'TLS_RPT:NOT_ASSESSED',
    ]);
  });
});

describe('platform evidence', () => {
  it('says so when no evidence was recorded for a platform in scope', () => {
    const rows = buildPlatformEvidence(
      ['KLAVIYO', 'SHOPIFY'],
      [
        {
          platform: 'KLAVIYO',
          note: 'DKIM verified in Klaviyo',
          recordedAt: '2026-12-20T00:00:00Z',
        },
      ],
    );
    expect(rows).toEqual([
      {
        platform: 'KLAVIYO',
        note: 'DKIM verified in Klaviyo',
        recordedAt: '2026-12-20T00:00:00Z',
      },
      { platform: 'SHOPIFY', note: null, recordedAt: null },
    ]);
  });

  it('reads notes from order metadata and ignores malformed entries', () => {
    expect(
      platformNotesFromMetadata({
        platformEvidence: [
          { platform: 'A', note: 'n', recordedAt: 't' },
          5,
          { platform: 1 },
        ],
      }),
    ).toEqual([{ platform: 'A', note: 'n', recordedAt: 't' }]);
    expect(platformNotesFromMetadata({})).toEqual([]);
  });
});
