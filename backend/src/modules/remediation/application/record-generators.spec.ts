import {
  mergeSpfRecords,
  proposeDmarcFix,
  proposeSpfFix,
  generateDmarcRecord,
  generateMtaSts,
  generateSpfRecord,
  generateTlsRptRecord,
  RecordGeneratorInputError,
} from './record-generators';

describe('record generators', () => {
  describe('SPF', () => {
    it('builds a valid, ordered record with a soft-fail default', () => {
      const rec = generateSpfRecord({
        domain: 'shop.co.uk',
        includes: ['_spf.google.com', 'spf.klaviyo.com', '_spf.google.com'],
        ip4: ['203.0.113.0/24'],
        ip6: ['2001:db8::/32'],
        useMx: true,
      });
      expect(rec.value).toBe(
        'v=spf1 mx ip4:203.0.113.0/24 ip6:2001:db8::/32 include:_spf.google.com include:spf.klaviyo.com ~all',
      );
      expect(rec.host).toBe('@');
      expect(rec.fqdn).toBe('@.shop.co.uk');
      expect(rec.staticLookupCount).toBe(3);
      expect(rec.txtChunks).toEqual([rec.value]);
    });

    it('supports -all and never produces +all', () => {
      expect(
        generateSpfRecord({ includes: ['a.example.com'], policy: 'fail' })
          .value,
      ).toMatch(/ -all$/);
      expect(
        generateSpfRecord({ includes: ['a.example.com'] }).value,
      ).not.toContain('+all');
    });

    it('rejects invalid includes and addresses with every problem listed', () => {
      try {
        generateSpfRecord({
          includes: ['not a host', '1.2.3.4'],
          ip4: ['999.1.1.1', '10.0.0.0/40'],
          ip6: ['nope'],
        });
        fail('should have thrown');
      } catch (error) {
        expect(error).toBeInstanceOf(RecordGeneratorInputError);
        expect((error as RecordGeneratorInputError).problems).toHaveLength(5);
      }
    });

    it('warns when the visible lookups exceed or approach the 10-lookup limit', () => {
      const many = Array.from({ length: 11 }, (_, i) => `s${i}.example.com`);
      const over = generateSpfRecord({ includes: many });
      expect(over.staticLookupCount).toBe(11);
      expect(over.warnings.join(' ')).toContain('over the limit of 10');
      const near = generateSpfRecord({ includes: many.slice(0, 8) });
      expect(near.warnings.join(' ')).toContain('8 of 10');
    });

    it('splits values over 255 bytes into TXT chunks', () => {
      const ips = Array.from({ length: 40 }, (_, i) => `203.0.113.${i}`);
      const rec = generateSpfRecord({ ip4: ips });
      expect(rec.value.length).toBeGreaterThan(255);
      expect(rec.txtChunks.join('')).toBe(rec.value);
      expect(rec.txtChunks.every((c) => c.length <= 255)).toBe(true);
    });
  });

  describe('DMARC', () => {
    it('builds a monitoring record with reporting address', () => {
      const rec = generateDmarcRecord({
        domain: 'shop.co.uk',
        policy: 'none',
        rua: ['dmarc@shop.co.uk'],
      });
      expect(rec.value).toBe('v=DMARC1; p=none; rua=mailto:dmarc@shop.co.uk');
      expect(rec.host).toBe('_dmarc');
      expect(rec.fqdn).toBe('_dmarc.shop.co.uk');
      expect(rec.warnings.join(' ')).toContain('p=none only monitors');
    });

    it('builds enforcement records with options and omits defaults', () => {
      const rec = generateDmarcRecord({
        policy: 'quarantine',
        subdomainPolicy: 'reject',
        rua: ['a@x.com', 'b@x.com'],
        pct: 25,
        adkim: 's',
        aspf: 'r',
      });
      expect(rec.value).toBe(
        'v=DMARC1; p=quarantine; sp=reject; rua=mailto:a@x.com,mailto:b@x.com; pct=25; adkim=s',
      );
      expect(generateDmarcRecord({ policy: 'reject', pct: 100 }).value).toBe(
        'v=DMARC1; p=reject',
      );
    });

    it('explains the external reporting authorisation record', () => {
      const rec = generateDmarcRecord({
        domain: 'shop.co.uk',
        policy: 'none',
        rua: ['reports@vendor.example'],
      });
      expect(rec.notes.join(' ')).toContain(
        'shop.co.uk._report._dmarc.vendor.example',
      );
    });

    it('rejects bad policy, email and pct', () => {
      expect(() => generateDmarcRecord({ policy: 'block' as never })).toThrow(
        RecordGeneratorInputError,
      );
      expect(() =>
        generateDmarcRecord({ policy: 'none', rua: ['not-an-email'] }),
      ).toThrow(/not a valid email/);
      expect(() => generateDmarcRecord({ policy: 'none', pct: 101 })).toThrow(
        /pct/,
      );
    });
  });

  describe('MTA-STS', () => {
    const fixedNow = () => new Date('2026-12-11T09:05:07Z');

    it('builds the DNS record and a CRLF policy file', () => {
      const out = generateMtaSts(
        {
          domain: 'shop.co.uk',
          mode: 'testing',
          mx: ['aspmx.l.google.com', '*.googlemail.com'],
        },
        fixedNow,
      );
      expect(out.dnsRecord.host).toBe('_mta-sts');
      expect(out.dnsRecord.value).toBe('v=STSv1; id=20261211090507');
      expect(out.policyFile.url).toBe(
        'https://mta-sts.shop.co.uk/.well-known/mta-sts.txt',
      );
      expect(out.policyFile.content).toBe(
        'version: STSv1\r\nmode: testing\r\nmx: aspmx.l.google.com\r\nmx: *.googlemail.com\r\nmax_age: 86400\r\n',
      );
      expect(out.dnsRecord.warnings.join(' ')).toContain('testing mode');
    });

    it('defaults enforce to a one-week max_age and requires MX hosts', () => {
      const out = generateMtaSts(
        { domain: 'shop.co.uk', mode: 'enforce', mx: ['mx.example.net'] },
        fixedNow,
      );
      expect(out.policyFile.content).toContain('max_age: 604800');
      expect(() =>
        generateMtaSts({ domain: 'shop.co.uk', mode: 'enforce' }),
      ).toThrow(/at least one mail server/);
    });

    it('validates max_age, hostnames and id', () => {
      expect(() =>
        generateMtaSts({
          domain: 'shop.co.uk',
          mode: 'testing',
          mx: ['mx.example.net'],
          maxAgeSeconds: 10,
        }),
      ).toThrow(/max_age/);
      expect(() =>
        generateMtaSts({
          domain: 'shop.co.uk',
          mode: 'testing',
          mx: ['bad host'],
        }),
      ).toThrow(/not a valid mail server/);
      expect(() =>
        generateMtaSts({
          domain: 'shop.co.uk',
          mode: 'testing',
          mx: ['mx.example.net'],
          id: 'a b',
        }),
      ).toThrow(/policy id/);
    });
  });

  describe('TLS-RPT', () => {
    it('accepts mailto and https destinations', () => {
      const rec = generateTlsRptRecord({
        domain: 'shop.co.uk',
        rua: ['tls@shop.co.uk', 'https://reports.example.net/tlsrpt'],
      });
      expect(rec.value).toBe(
        'v=TLSRPTv1; rua=mailto:tls@shop.co.uk,https://reports.example.net/tlsrpt',
      );
      expect(rec.host).toBe('_smtp._tls');
      expect(rec.fqdn).toBe('_smtp._tls.shop.co.uk');
    });

    it('rejects empty, plain-http and malformed destinations', () => {
      expect(() => generateTlsRptRecord({ rua: [] })).toThrow(/at least one/);
      expect(() =>
        generateTlsRptRecord({ rua: ['http://x.example/a'] }),
      ).toThrow(/not a valid email/);
      expect(() => generateTlsRptRecord({ rua: ['nope'] })).toThrow(
        RecordGeneratorInputError,
      );
    });
  });

  describe('fixes derived from existing published records (preserve valid config)', () => {
    it('merges duplicate SPF records keeping every sender once', () => {
      const merged = mergeSpfRecords([
        'v=spf1 ip4:203.0.113.5 include:_spf.google.com -all',
        'v=spf1 include:_spf.google.com include:spf.klaviyo.com ~all',
      ]);
      expect(merged).toBe(
        'v=spf1 ip4:203.0.113.5 include:_spf.google.com include:spf.klaviyo.com ~all',
      );
      expect(mergeSpfRecords(['v=spf1 mx -all', 'v=spf1 a -all'])).toBe(
        'v=spf1 mx a -all',
      );
      expect(mergeSpfRecords(['v=spf1 include:a.example +all'])).toBe(
        'v=spf1 include:a.example ~all',
      );
    });

    it('SPF: fixes only the all-qualifier of a single record and keeps mechanisms', () => {
      expect(
        proposeSpfFix(
          ['v=spf1 ip4:203.0.113.0/24 include:_spf.google.com +all'],
          ['spf.other.com'],
        ),
      ).toBe('v=spf1 ip4:203.0.113.0/24 include:_spf.google.com ~all');
      expect(proposeSpfFix(['v=spf1 include:_spf.google.com'], [])).toBe(
        'v=spf1 include:_spf.google.com ~all',
      );
      // Already fine: no change is proposed.
      expect(
        proposeSpfFix(['v=spf1 include:_spf.google.com -all'], []),
      ).toBeNull();
      expect(
        proposeSpfFix(['v=spf1 include:_spf.google.com ~all'], []),
      ).toBeNull();
    });

    it('SPF: builds from known senders only when no record exists, never invents otherwise', () => {
      expect(proposeSpfFix([], ['_spf.google.com'])).toBe(
        'v=spf1 include:_spf.google.com ~all',
      );
      expect(proposeSpfFix([], [])).toBeNull();
      expect(
        proposeSpfFix(
          [],
          Array.from({ length: 9 }, (_, i) => `s${i}.example`),
        ),
      ).toBeNull();
    });

    it('SPF: never appends an all term to a redirect= record', () => {
      expect(
        proposeSpfFix(['v=spf1 redirect=_spf.example.com'], []),
      ).toBeNull();
      expect(
        mergeSpfRecords([
          'v=spf1 redirect=_spf.example.com',
          'v=spf1 include:a.example -all',
        ]),
      ).toBeNull();
    });

    it('SPF: refuses a merged record that exceeds the lookup limit', () => {
      const many = (prefix: string) =>
        `v=spf1 ${Array.from({ length: 6 }, (_, i) => `include:${prefix}${i}.example`).join(' ')} -all`;
      expect(mergeSpfRecords([many('a'), many('b')])).toBeNull();
    });

    it('DMARC: never proposes enforcement for a p=none record', () => {
      expect(
        proposeDmarcFix('v=DMARC1; p=none; rua=mailto:r@shop.co.uk; pct=50', {
          p: 'none',
          rua: 'mailto:r@shop.co.uk',
          pct: '50',
        }),
      ).toBeNull();
    });

    it('DMARC: never downgrades an enforcing policy', () => {
      expect(proposeDmarcFix('v=DMARC1; p=reject', { p: 'reject' })).toBeNull();
      // pct below 100 is partial enforcement: keep the policy, raise coverage.
      expect(
        proposeDmarcFix('v=DMARC1; p=quarantine; pct=25', {
          p: 'quarantine',
          pct: '25',
        }),
      ).toBe('v=DMARC1; p=quarantine; pct=100');
    });

    it('DMARC: missing/invalid record gets p=none and keeps any valid reporting tags', () => {
      expect(proposeDmarcFix(null, null)).toBe('v=DMARC1; p=none');
      expect(
        proposeDmarcFix('v=DMARC1; rua=mailto:r@shop.co.uk', {
          rua: 'mailto:r@shop.co.uk',
        }),
      ).toBe('v=DMARC1; p=none; rua=mailto:r@shop.co.uk');
    });
  });
});
