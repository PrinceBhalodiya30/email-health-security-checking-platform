import {
  isValidDkimTxt,
  CfRecord,
  PlanOp,
  checkApplied,
  mergeDmarcPolicy,
  planCustomRecord,
  planDkimRecord,
  planDmarcPolicy,
  planRollback,
  queriesForOps,
  validateFixParams,
  verifyApplied,
} from './cloudflare-fix.logic';

const D = 'shop.example';
const rec = (
  id: string,
  type: string,
  name: string,
  content: string,
  priority?: number,
): CfRecord => ({
  id,
  type,
  name,
  content,
  ...(priority === undefined ? {} : { priority }),
});

describe('validateFixParams', () => {
  it('normalises DMARC policy and report addresses', () => {
    expect(
      validateFixParams(
        'DMARC_SET_POLICY',
        { policy: 'Reject', rua: 'a@x.com, mailto:b@y.org' },
        D,
      ),
    ).toEqual({
      ok: true,
      params: { policy: 'reject', rua: 'mailto:a@x.com,mailto:b@y.org' },
    });
    expect(
      validateFixParams('DMARC_SET_POLICY', { policy: 'none' }, D),
    ).toEqual({
      ok: true,
      params: { policy: 'none' },
    });
  });

  it.each([
    [{ policy: 'drop' }],
    [{}],
    [{ policy: 'none', rua: 'a@x.com;p=none' }],
    [{ policy: 'none', rua: 'a@x.com, b@x.com, c@x.com, d@x.com' }],
    [{ policy: { toString: (): string => 'none' } }],
  ])('rejects bad DMARC input %#', (raw) => {
    expect(validateFixParams('DMARC_SET_POLICY', raw as never, D).ok).toBe(
      false,
    );
  });

  const KEY = 'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQDabcdefghij';
  it('validates DKIM selector, type and value', () => {
    expect(
      validateFixParams(
        'DKIM_ADD_RECORD',
        { selector: 'S1', recordType: 'cname', value: 'S1.DK.Example.net.' },
        D,
      ),
    ).toEqual({
      ok: true,
      params: {
        selector: 's1',
        recordType: 'CNAME',
        value: 's1.dk.example.net',
      },
    });
    expect(
      validateFixParams(
        'DKIM_ADD_RECORD',
        {
          selector: 'k1',
          recordType: 'TXT',
          value: `"v=DKIM1; k=rsa; p=${KEY}"`,
        },
        D,
      ),
    ).toEqual({
      ok: true,
      params: {
        selector: 'k1',
        recordType: 'TXT',
        value: `v=DKIM1; k=rsa; p=${KEY}`,
      },
    });
    for (const bad of [
      { selector: 'a.b', recordType: 'TXT', value: 'v=DKIM1; p=x' },
      { selector: '-a', recordType: 'TXT', value: 'v=DKIM1; p=x' },
      { selector: 'a', recordType: 'MX', value: 'x.example' },
      { selector: 'a', recordType: 'TXT', value: 'hello' },
      { selector: 'a', recordType: 'CNAME', value: 'not a host' },
      { selector: 'a', recordType: 'TXT', value: 'v=DKIM1; p=x\nINJECT' },
    ]) {
      expect(validateFixParams('DKIM_ADD_RECORD', bad, D).ok).toBe(false);
    }
  });

  it('allows only the custom record names and types on the allowlist, always inside the domain', () => {
    const ok = (raw: Record<string, unknown>) =>
      validateFixParams('CUSTOM_DNS_RECORD', raw, D);
    expect(
      ok({ recordType: 'TXT', name: '@', value: 'site-verification=abc' }),
    ).toMatchObject({
      ok: true,
      params: { name: D, recordType: 'TXT' },
    });
    expect(
      ok({ recordType: 'MX', name: D, value: 'mx.mail.example', priority: 10 }),
    ).toMatchObject({
      ok: true,
      params: { priority: 10, value: 'mx.mail.example' },
    });
    expect(
      ok({
        recordType: 'TXT',
        name: '_smtp._tls',
        value: 'v=TLSRPTv1; rua=mailto:t@x.com',
      }),
    ).toMatchObject({
      ok: true,
      params: { name: `_smtp._tls.${D}` },
    });
    expect(
      ok({ recordType: 'CNAME', name: `mta-sts.${D}`, value: 'x.example.net' })
        .ok,
    ).toBe(true);
    for (const bad of [
      { recordType: 'A', name: '@', value: '1.2.3.4' },
      { recordType: 'CNAME', name: '@', value: 'x.example.net' },
      { recordType: 'TXT', name: 'www', value: 'x' },
      { recordType: 'TXT', name: '_dmarc', value: 'v=DMARC1; p=none' },
      { recordType: 'TXT', name: '@', value: 'v=spf1 include:evil -all' },
      { recordType: 'TXT', name: 'x.other.com', value: 'x' },
      { recordType: 'TXT', name: '*.', value: 'x' },
      { recordType: 'MX', name: '@', value: 'mx.example.net', priority: 70000 },
      { recordType: 'TXT', name: '@', value: '' },
    ]) {
      expect(ok(bad).ok).toBe(false);
    }
  });
});

describe('planDmarcPolicy / mergeDmarcPolicy', () => {
  const N = `_dmarc.${D}`;
  it('keeps unrelated tags and changes only p (and rua when given)', () => {
    expect(
      mergeDmarcPolicy(
        'v=DMARC1; p=none; sp=none; rua=mailto:a@x.com; pct=25',
        'reject',
      ),
    ).toBe('v=DMARC1; p=reject; sp=none; rua=mailto:a@x.com; pct=25');
    expect(
      mergeDmarcPolicy(
        'v=DMARC1; p=none; rua=mailto:a@x.com',
        'reject',
        'mailto:b@y.org',
      ),
    ).toBe('v=DMARC1; p=reject; rua=mailto:b@y.org');
    expect(mergeDmarcPolicy(null, 'none', 'mailto:b@y.org')).toBe(
      'v=DMARC1; p=none; rua=mailto:b@y.org',
    );
  });

  it('creates, updates, no-ops and refuses ambiguous states', () => {
    expect(planDmarcPolicy(D, [], { policy: 'none' }).changes[0]).toMatchObject(
      { op: 'create', name: N },
    );
    const one = [rec('1', 'TXT', N, '"v=DMARC1; p=none"')];
    expect(
      planDmarcPolicy(D, one, { policy: 'reject' }).changes[0],
    ).toMatchObject({
      op: 'update',
      recordId: '1',
      before: 'v=DMARC1; p=none',
      after: 'v=DMARC1; p=reject',
    });
    expect(planDmarcPolicy(D, one, { policy: 'none' }).changes[0].op).toBe(
      'noop',
    );
    expect(
      planDmarcPolicy(D, [...one, rec('2', 'TXT', N, 'v=DMARC1; p=reject')], {
        policy: 'none',
      }).blocked,
    ).toMatch(/more than one/);
    expect(
      planDmarcPolicy(D, [rec('3', 'CNAME', N, 'x.hosted.test')], {
        policy: 'none',
      }).blocked,
    ).toMatch(/CNAME/);
  });
});

describe('planDkimRecord', () => {
  const N = `s1._domainkey.${D}`;
  const p = {
    selector: 's1',
    recordType: 'CNAME' as const,
    value: 'dk.example.net',
  };
  it('creates, updates in place, no-ops, and refuses a CNAME/TXT clash', () => {
    expect(planDkimRecord(D, [], p).changes[0]).toMatchObject({
      op: 'create',
      type: 'CNAME',
      name: N,
    });
    expect(
      planDkimRecord(D, [rec('1', 'CNAME', N, 'old.example.net')], p)
        .changes[0],
    ).toMatchObject({
      op: 'update',
      before: 'old.example.net',
    });
    expect(
      planDkimRecord(D, [rec('1', 'CNAME', N, 'dk.example.net.')], p).changes[0]
        .op,
    ).toBe('noop');
    expect(
      planDkimRecord(D, [rec('2', 'TXT', N, 'v=DKIM1; p=x')], p).blocked,
    ).toMatch(/cannot coexist/);
    expect(
      planDkimRecord(
        D,
        [rec('2', 'CNAME', N, 'x'), rec('3', 'CNAME', N, 'y')],
        p,
      ).blocked,
    ).toMatch(/more than one/);
  });
});

describe('planCustomRecord', () => {
  it('adds TXT without disturbing other apex TXT records, and never edits one in place', () => {
    const apex = [rec('1', 'TXT', D, 'google-site-verification=abc')];
    const plan = planCustomRecord(D, apex, {
      recordType: 'TXT',
      name: D,
      value: 'other=1',
    });
    expect(plan.changes).toEqual([
      { op: 'create', type: 'TXT', name: D, after: 'other=1' },
    ]);
    expect(
      planCustomRecord(D, apex, {
        recordType: 'TXT',
        name: D,
        value: 'google-site-verification=abc',
      }).changes[0].op,
    ).toBe('noop');
    const N = `_mta-sts.${D}`;
    expect(
      planCustomRecord(D, [rec('2', 'TXT', N, 'v=STSv1; id=1')], {
        recordType: 'TXT',
        name: N,
        value: 'v=STSv1; id=2',
      }).blocked,
    ).toMatch(/already has a TXT/);
  });

  it('handles MX duplicates by priority and CNAME conflicts', () => {
    const mx = [rec('1', 'MX', D, 'mx.a.example', 10)];
    expect(
      planCustomRecord(D, mx, {
        recordType: 'MX',
        name: D,
        value: 'mx.a.example',
        priority: 10,
      }).changes[0].op,
    ).toBe('noop');
    expect(
      planCustomRecord(D, mx, {
        recordType: 'MX',
        name: D,
        value: 'mx.a.example',
        priority: 20,
      }).changes[0],
    ).toMatchObject({
      op: 'create',
      priority: 20,
    });
    const N = `mta-sts.${D}`;
    expect(
      planCustomRecord(D, [rec('3', 'TXT', N, 'x')], {
        recordType: 'CNAME',
        name: N,
        value: 'h.example.net',
      }).blocked,
    ).toMatch(/cannot coexist/);
    expect(
      planCustomRecord(D, [rec('4', 'CNAME', N, 'old.example.net')], {
        recordType: 'CNAME',
        name: N,
        value: 'h.example.net',
      }).changes[0],
    ).toMatchObject({ op: 'update', before: 'old.example.net' });
  });
});

describe('planRollback', () => {
  const upd: PlanOp = {
    op: 'update',
    type: 'TXT',
    name: D,
    recordId: 'r1',
    before: 'v=spf1 -all',
    after: 'v=spf1 include:a.example -all',
  };
  const created = {
    op: 'create',
    type: 'TXT',
    name: `_dmarc.${D}`,
    after: 'v=DMARC1; p=none',
    recordId: 'r2',
  } as PlanOp;

  it('inverts updates and creations when the records are still as the change left them', () => {
    const now = [
      rec('r1', 'TXT', D, 'v=spf1 include:a.example -all'),
      rec('r2', 'TXT', `_dmarc.${D}`, 'v=DMARC1; p=none'),
    ];
    expect(planRollback([upd, created], now)).toEqual({
      conflict: null,
      changes: [
        {
          op: 'update',
          type: 'TXT',
          name: D,
          recordId: 'r1',
          before: 'v=spf1 include:a.example -all',
          after: 'v=spf1 -all',
        },
        {
          op: 'delete',
          type: 'TXT',
          name: `_dmarc.${D}`,
          recordId: 'r2',
          before: 'v=DMARC1; p=none',
        },
      ],
    });
  });

  it('reports a conflict when a record changed, vanished, or the created id is unknown', () => {
    expect(
      planRollback([upd], [rec('r1', 'TXT', D, 'v=spf1 include:other -all')])
        .conflict,
    ).toMatch(/changed after/);
    expect(planRollback([upd], []).conflict).toMatch(/changed after/);
    expect(
      planRollback(
        [created],
        [rec('x', 'TXT', `_dmarc.${D}`, 'v=DMARC1; p=reject')],
      ).conflict,
    ).toMatch(/changed after/);
  });

  it('finds a created record by content when its id was not stored, but only when unambiguous', () => {
    const noId = { ...created, recordId: null } as unknown as PlanOp;
    const one = [rec('z', 'TXT', `_dmarc.${D}`, 'v=DMARC1; p=none')];
    expect(planRollback([noId], one).changes[0]).toMatchObject({
      op: 'delete',
      recordId: 'z',
    });
    expect(
      planRollback(
        [noId],
        [...one, rec('y', 'TXT', `_dmarc.${D}`, 'v=DMARC1; p=none')],
      ).conflict,
    ).not.toBeNull();
  });

  it('ignores noop ops', () => {
    expect(
      planRollback(
        [
          {
            op: 'noop',
            type: 'TXT',
            name: D,
            before: 'a',
            after: 'a',
            reason: 'x',
          },
        ],
        [],
      ),
    ).toEqual({
      conflict: null,
      changes: [],
    });
  });
});

describe('verification helpers for delete ops and re-checks', () => {
  const del: PlanOp = {
    op: 'delete',
    type: 'TXT',
    name: D,
    recordId: 'r2',
    before: 'x',
  };
  it('verifyApplied: a delete is verified only when the record is gone', () => {
    const before = [rec('r2', 'TXT', D, 'x'), rec('r9', 'TXT', D, 'keep')];
    expect(
      verifyApplied([del], before, [rec('r9', 'TXT', D, 'keep')]),
    ).toMatchObject({ verified: true, unrelatedUnchanged: true });
    expect(verifyApplied([del], before, before).verified).toBe(false);
  });

  it('checkApplied reports what is missing and ignores noops', () => {
    const up: PlanOp = {
      op: 'update',
      type: 'TXT',
      name: D,
      recordId: 'r1',
      before: 'a',
      after: 'b',
    };
    expect(checkApplied([up], [rec('r1', 'TXT', D, '"b"')])).toEqual([]);
    expect(checkApplied([up], [rec('r1', 'TXT', D, 'a')])[0]).toMatch(
      /expected value/,
    );
    expect(checkApplied([del], [rec('r2', 'TXT', D, 'x')])[0]).toMatch(
      /still present/,
    );
    expect(
      checkApplied(
        [
          {
            op: 'noop',
            type: 'TXT',
            name: D,
            before: 'a',
            after: 'a',
            reason: '',
          },
        ],
        [],
      ),
    ).toEqual([]);
  });

  it('queriesForOps lists each (type, name) once', () => {
    const a: PlanOp = { op: 'create', type: 'TXT', name: D, after: '1' };
    const b: PlanOp = { op: 'create', type: 'TXT', name: D, after: '2' };
    expect(queriesForOps([a, b, del])).toEqual([['TXT', D]]);
  });
});

describe('isValidDkimTxt', () => {
  const key = 'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQC' + 'A'.repeat(20);
  it('accepts a normal key record', () => {
    expect(isValidDkimTxt(`v=DKIM1; k=rsa; p=${key}`)).toBe(true);
    expect(isValidDkimTxt(`k=rsa; p=${key}`)).toBe(true);
  });
  it('refuses revoked, malformed, duplicate or misordered records', () => {
    expect(isValidDkimTxt('v=DKIM1; k=rsa; p=')).toBe(false);
    expect(isValidDkimTxt('v=DKIM1')).toBe(false);
    expect(isValidDkimTxt(`v=DKIM2; p=${key}`)).toBe(false);
    expect(isValidDkimTxt(`k=dsa; p=${key}`)).toBe(false);
    expect(isValidDkimTxt(`p=${key}; p=${key}`)).toBe(false);
    expect(isValidDkimTxt(`k=rsa; v=DKIM1; p=${key}`)).toBe(false);
    expect(isValidDkimTxt('hello p= world')).toBe(false);
    expect(isValidDkimTxt('v=DKIM1; p=not base64!!')).toBe(false);
  });
});
