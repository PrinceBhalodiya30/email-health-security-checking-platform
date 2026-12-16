import {
  buildPlainEnglishSummary,
  describeDnsProvider,
  getDnsHostInstructions,
  getSpoofRiskExample,
  getSuggestedDnsRecord,
  mapCheckEvidence,
} from '@/features/reports/utils/check-evidence-mapper';

describe('mapCheckEvidence contract tests (real scan fixtures + edge cases)', () => {
  it('maps real shopify.com evidence for all 12 check types without empty panels where data exists', () => {
    const mxRows = mapCheckEvidence('MX', {
      nullMx: false,
      records: [
        { type: 'MX', exchange: 'aspmx.l.google.com', priority: 1 },
        { type: 'MX', exchange: 'alt2.aspmx.l.google.com', priority: 5 },
      ],
      hostChecks: [
        { exchange: 'aspmx.l.google.com', resolves: true },
        { exchange: 'alt2.aspmx.l.google.com', resolves: true },
      ],
      unresolvableHosts: [],
      detectedMailProvider: 'Google Workspace',
      singleMxResilienceAdvisory: false,
    });
    expect(mxRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Mail servers',
          copyValue: expect.any(String),
        }),
        expect.objectContaining({ label: 'Resolves', value: 'Yes' }),
        expect.objectContaining({
          label: 'Mail provider',
          value: 'Google Workspace',
        }),
        expect.objectContaining({ label: 'Null MX', value: 'No' }),
      ]),
    );

    const spfRows = mapCheckEvidence('SPF', {
      spfRecords: [
        'v=spf1 include:_spf.google.com include:mail.zendesk.com include:sendgrid.net ~all',
      ],
      allQualifier: '~',
      detectedSenders: ['Google Workspace', 'Zendesk', 'SendGrid'],
      totalLookupCount: 4,
      truncatedAtLimit: false,
      redirectTarget: null,
    });
    expect(spfRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Record',
          copyValue: expect.stringContaining('v=spf1'),
        }),
        expect.objectContaining({
          label: 'Services your SPF allows',
          value: 'Google Workspace, Zendesk, SendGrid',
        }),
        expect.objectContaining({ label: 'Ends with', value: '~all' }),
        expect.objectContaining({
          label: 'Lookups used',
          value: 'Uses 4 of 10 allowed lookups',
        }),
      ]),
    );

    const dkimRows = mapCheckEvidence('DKIM', {
      foundSelectors: [{ selector: 'google', validKey: true }],
      checkedSelectors: ['google', 'default'],
    });
    expect(dkimRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Selectors found', value: 'google' }),
        expect.objectContaining({ label: 'Key valid', value: 'Yes' }),
        expect.objectContaining({
          label: 'Selectors tried',
          value: 'google, default',
        }),
      ]),
    );

    const dmarcRows = mapCheckEvidence('DMARC', {
      raw: 'v=DMARC1; p=reject; rua=mailto:dmarc@shopify.com',
      policy: 'reject',
      enforced: true,
    });
    expect(dmarcRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Record',
          copyValue: 'v=DMARC1; p=reject; rua=mailto:dmarc@shopify.com',
        }),
        expect.objectContaining({ label: 'Policy (p)', value: 'reject' }),
        expect.objectContaining({ label: 'Enforced', value: 'Yes' }),
      ]),
    );

    const mtaRows = mapCheckEvidence('MTA_STS', {
      dnsTxt: null,
      policyFetched: false,
    });
    expect(mtaRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'TXT record found', value: 'No' }),
        expect.objectContaining({ label: 'Policy fetched', value: 'No' }),
      ]),
    );

    const tlsRows = mapCheckEvidence('TLS_RPT', {
      records: [],
      otherTxtRecordCount: 2,
    });
    expect(tlsRows).toEqual([
      { label: 'Reporting record found', value: 'No' },
    ]);

    const dnssecRows = mapCheckEvidence('DNSSEC', {
      adFlag: false,
      status: 'INSECURE',
    });
    expect(dnssecRows).toEqual([
      { label: 'DNSSEC status', value: 'Not signed' },
    ]);

    const caaRows = mapCheckEvidence('CAA', {
      records: [{ issue: 'pki.goog', critical: 0 }],
      issuers: ['pki.goog'],
    });
    expect(caaRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Records found', value: '1' }),
        expect.objectContaining({
          label: 'Allowed issuers',
          value: 'pki.goog',
        }),
      ]),
    );

    const blocklistsRows = mapCheckEvidence('BLOCKLISTS', {
      configuredProviders: ['bl.spamcop.net', 'zen.spamhaus.org'],
      unavailableCount: 0,
      results: [
        {
          provider: 'bl.spamcop.net',
          target: '173.194.41.26',
          status: 'NOT_LISTED',
          observedAt: '2026-12-03T07:27:44.545Z',
          detail: null,
        },
      ],
    });
    expect(blocklistsRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Blocklists checked',
          value: '2 (bl.spamcop.net, zen.spamhaus.org)',
        }),
        expect.objectContaining({
          label: 'bl.spamcop.net',
          value: '173.194.41.26 — Not listed',
        }),
        expect.objectContaining({ label: 'Checked at' }),
      ]),
    );
    expect(
      blocklistsRows?.some((r) => r.label === 'Lists that were unavailable'),
    ).toBe(false);

    const lookalikeRows = mapCheckEvidence('LOOKALIKE_DOMAINS', {
      sampledCount: 5,
      activeSignals: [
        {
          candidate: 'shopifys.com',
          kind: 'TYPO',
          hasA: false,
          hasMx: true,
          sharedDnsInfrastructure: false,
        },
        {
          candidate: 'shopify.net',
          kind: 'TLD_SWAP',
          hasA: false,
          hasMx: true,
          sharedDnsInfrastructure: true,
        },
      ],
      potentialImpersonationCount: 2,
    });
    expect(lookalikeRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Variations we tested', value: '5' }),
        expect.objectContaining({
          label: 'Similar domains found',
          value: '2',
        }),
        expect.objectContaining({
          label: 'shopifys.com',
          value: 'typo, can receive email',
        }),
        expect.objectContaining({
          label: 'shopify.net',
          value:
            'different ending, can receive email, shares hosting with your domain',
        }),
      ]),
    );

    const forgottenRows = mapCheckEvidence('FORGOTTEN_SERVICES', {
      checkedSubdomains: ['www.shopify.com', 'mail.shopify.com'],
      suspectedDangling: [],
    });
    expect(forgottenRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Subdomains checked',
          value: 'www.shopify.com, mail.shopify.com',
        }),
        expect.objectContaining({
          label: 'Suspected problems',
          value: 'None',
        }),
      ]),
    );

    const expiryRows = mapCheckEvidence('DOMAIN_EXPIRY', {
      expiresAt: '2027-03-11T04:00:00.000Z',
      daysRemaining: 98,
      registrar: 'MarkMonitor Inc.',
    });
    expect(expiryRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Expires on' }),
        expect.objectContaining({ label: 'Days remaining', value: '98' }),
        expect.objectContaining({
          label: 'Registrar',
          value: 'MarkMonitor Inc.',
        }),
      ]),
    );
  });

  it('handles BLOCKLISTS LISTED, NOT_LISTED, UNAVAILABLE, and unavailableCount > 0', () => {
    const rows = mapCheckEvidence('BLOCKLISTS', {
      configuredProviders: [
        'bl.spamcop.net',
        'zen.spamhaus.org',
        'b.barracudacentral.org',
      ],
      unavailableCount: 1,
      results: [
        {
          provider: 'bl.spamcop.net',
          target: '198.51.100.1',
          status: 'LISTED',
          observedAt: '2026-12-03T07:00:00.000Z',
        },
        {
          provider: 'zen.spamhaus.org',
          target: '198.51.100.1',
          status: 'NOT_LISTED',
          observedAt: '2026-12-03T07:00:00.000Z',
        },
        {
          provider: 'b.barracudacentral.org',
          target: '198.51.100.1',
          status: 'UNAVAILABLE',
          observedAt: '2026-12-03T07:00:00.000Z',
        },
      ],
    });
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'bl.spamcop.net',
          value: '198.51.100.1 — LISTED',
          highlight: 'error',
        }),
        expect.objectContaining({
          label: 'zen.spamhaus.org',
          value: '198.51.100.1 — Not listed',
        }),
        expect.objectContaining({
          label: 'b.barracudacentral.org',
          value: "198.51.100.1 — Couldn't check (provider unavailable)",
          highlight: 'warn',
        }),
        expect.objectContaining({
          label: 'Lists that were unavailable',
          value: '1',
        }),
      ]),
    );
  });

  it('handles MX partial hostChecks resolution, LOOKALIKE missing kind, DNSSEC SECURE/BOGUS, and MTA-STS policy', () => {
    const mxPartial = mapCheckEvidence('MX', {
      hostChecks: [
        { exchange: 'mx1.example.com', resolves: true },
        { exchange: 'mx2.example.com', resolves: false },
      ],
      unresolvableHosts: ['mx2.example.com'],
    });
    expect(mxPartial).toEqual([
      { label: 'Resolves', value: "Some don't: mx2.example.com" },
    ]);

    const lookalikeNoKind = mapCheckEvidence('LOOKALIKE_DOMAINS', {
      sampledCount: 4,
      activeSignals: [
        {
          candidate: 'example.co',
          hasA: false,
          hasMx: true,
          sharedDnsInfrastructure: false,
        },
      ],
    });
    expect(lookalikeNoKind).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'example.co',
          value: 'can receive email',
        }),
      ]),
    );

    expect(mapCheckEvidence('DNSSEC', { status: 'SECURE' })).toEqual([
      { label: 'DNSSEC status', value: 'Signed and valid' },
    ]);
    expect(mapCheckEvidence('DNSSEC', { status: 'BOGUS' })).toEqual([
      { label: 'DNSSEC status', value: 'Signed but broken' },
    ]);

    const mtaWithPolicy = mapCheckEvidence('MTA_STS', {
      dnsTxt: 'v=STSv1; id=20261203',
      policyFetched: true,
      policy: {
        version: 'STSv1',
        mode: 'testing',
        max_age: 604800,
        mx: ['mail.example.com'],
      },
    });
    expect(mtaWithPolicy).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Policy mode',
          value: 'testing (only reports problems and does not block)',
        }),
        expect.objectContaining({ label: 'Policy lifetime', value: '7 days' }),
        expect.objectContaining({
          label: 'Mail servers listed in the policy',
          value: 'mail.example.com',
        }),
      ]),
    );
  });

  it('handles SPF truncatedAtLimit below 10 vs at/above 10, and renders managed Red Sift OnDMARC note', () => {
    const underLimitTruncated = mapCheckEvidence('SPF', {
      totalLookupCount: 7,
      truncatedAtLimit: true,
    });
    expect(underLimitTruncated).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Lookups used',
          value:
            'We counted at least 7 of 10 lookups; we stopped checking early.',
        }),
      ]),
    );

    const atLimitTruncated = mapCheckEvidence('SPF', {
      totalLookupCount: 10,
      truncatedAtLimit: true,
    });
    expect(atLimitTruncated).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Lookups used',
          value: 'Uses 10 of 10 allowed lookups (limit reached)',
        }),
      ]),
    );

    const nextUkSpf = mapCheckEvidence('SPF', {
      spfRecords: [
        'v=spf1 ip4:74.121.49.60 include:_u.next.co.uk._spf.smart.ondmarc.com -all',
      ],
      detectedSenders: ['Red Sift OnDMARC'],
      managedSenders: ['Red Sift OnDMARC'],
      allQualifier: '-',
      totalLookupCount: 7,
      truncatedAtLimit: false,
    });
    expect(nextUkSpf).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Services your SPF allows',
          value: 'Red Sift OnDMARC',
        }),
        expect.objectContaining({
          label: 'SPF management',
          value:
            "Managed by Red Sift OnDMARC (the individual senders aren't visible here)",
        }),
        expect.objectContaining({
          label: 'Lookups used',
          value: 'Uses 7 of 10 allowed lookups',
        }),
      ]),
    );
  });

  it('labels Blocklists targets with mail server or sending address in SPF and formats UK dates', () => {
    const rows = mapCheckEvidence('BLOCKLISTS', {
      configuredProviders: ['zen.spamhaus.org'],
      results: [
        {
          provider: 'zen.spamhaus.org',
          target: '198.51.100.1',
          source: 'MX',
          status: 'NOT_LISTED',
          observedAt: '2026-04-16T08:30:00.000Z',
        },
        {
          provider: 'zen.spamhaus.org',
          target: '74.121.49.60',
          source: 'SPF',
          status: 'LISTED',
          observedAt: '2026-04-16T08:30:00.000Z',
        },
      ],
    });
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'zen.spamhaus.org',
          value: '198.51.100.1 (mail server) — Not listed',
        }),
        expect.objectContaining({
          label: 'zen.spamhaus.org',
          value: '74.121.49.60 (sending address in SPF) — LISTED',
          highlight: 'error',
        }),
      ]),
    );

    const expiryRows = mapCheckEvidence('DOMAIN_EXPIRY', {
      expiresAt: '2027-04-16T00:00:00.000Z',
      daysRemaining: 365,
    });
    expect(expiryRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Expires on',
          value: '16/04/2027',
        }),
      ]),
    );
  });

  it('shows exact Lookalike tested count and detects DNS provider or registrable host from nameservers', () => {
    const lookalikeRows = mapCheckEvidence('LOOKALIKE_DOMAINS', {
      sampledCount: 3,
      activeSignals: [{ candidate: 'next.com', kind: 'TLD_SWAP', hasA: true }],
    });
    expect(lookalikeRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Variations we tested',
          value: '3',
        }),
      ]),
    );

    expect(
      describeDnsProvider(['udns1.cscdns.net', 'udns2.cscdns.uk']),
    ).toBe('DNS appears to be managed by CSC');
    expect(
      describeDnsProvider(['ns1.cloudflare.com', 'ns2.cloudflare.com']),
    ).toBe('DNS appears to be managed by Cloudflare');
    expect(
      describeDnsProvider(['ns1.custom-shop-dns.co.uk']),
    ).toBe('Nameservers are hosted at custom-shop-dns.co.uk');
    expect(describeDnsProvider([])).toBeNull();
  });

  it('builds plain-English summary, spoof preview, and DNS-host fix records', () => {
    expect(
      buildPlainEnglishSummary({
        domain: 'shop.co.uk',
        isIntentionalNoEmailDomain: false,
        dkimUnassessed: false,
        mainRecommendations: [],
      }).headline,
    ).toBe('Email for shop.co.uk is well protected. Nothing urgent to fix.');

    expect(
      buildPlainEnglishSummary({
        domain: 'shop.co.uk',
        isIntentionalNoEmailDomain: false,
        dkimUnassessed: true,
        mainRecommendations: [{ severity: 'HIGH' }, { severity: 'CRITICAL' }],
      }).headline,
    ).toBe('2 urgent things to fix first');

    const spoof = getSpoofRiskExample(
      'shop.co.uk',
      [
        {
          checkType: 'DMARC',
          status: 'WARNING',
          evidenceSummary: { tags: { p: 'none' } },
        },
      ],
      false,
    );
    expect(spoof?.fromAddress).toBe('orders@shop.co.uk');
    expect(spoof?.reason).toContain('p=none');

    const host = getDnsHostInstructions(['ns1.cloudflare.com']);
    expect(host.provider).toBe('Cloudflare');
    expect(host.steps).toContain('Cloudflare');

    const dmarcRecord = getSuggestedDnsRecord('DMARC', [
      { checkType: 'DMARC', status: 'FAIL', evidenceSummary: null },
    ]);
    expect(dmarcRecord).toEqual({
      recordType: 'TXT',
      host: '_dmarc',
      value: 'v=DMARC1; p=none',
      currentValue: null,
      ttl: '3600 (1 hour)',
    });

    const spfRows = mapCheckEvidence('SPF', {
      detectedSenders: ['other service'],
      includes: ['spf.custom-esp.co.uk'],
    });

    expect(spfRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Included sender domains',
          value: 'spf.custom-esp.co.uk',
        }),
      ]),
    );
  });

  it('does not present provider-dependent DNS placeholders as exact records', () => {
    const checks = [
      { checkType: 'MX', status: 'FAIL', evidenceSummary: null },
      { checkType: 'DKIM', status: 'FAIL', evidenceSummary: null },
      { checkType: 'SPF', status: 'FAIL', evidenceSummary: null },
    ];

    expect(getSuggestedDnsRecord('MX', checks)).toBeNull();
    expect(getSuggestedDnsRecord('DKIM', checks)).toBeNull();
    expect(getSuggestedDnsRecord('SPF', checks)).toBeNull();
  });

  it('suggests exact DMARC pct, TLS-RPT and MTA-STS records', () => {
    const pct = getSuggestedDnsRecord('DMARC', [
      {
        checkType: 'DMARC',
        status: 'WARNING',
        observedValue: 'v=DMARC1; p=reject; pct=25; rua=mailto:a@x.com',
        evidenceSummary: { tags: { p: 'reject', pct: '25' } },
      },
    ]);
    expect(pct?.value).toBe('v=DMARC1; p=reject; pct=100; rua=mailto:a@x.com');

    const rpt = getSuggestedDnsRecord(
      'TLS_RPT',
      [{ checkType: 'TLS_RPT', status: 'WARNING', evidenceSummary: null }],
      'shop.example',
    );
    expect(rpt).toMatchObject({
      host: '_smtp._tls',
      value: 'v=TLSRPTv1; rua=mailto:tls-reports@shop.example',
    });

    const sts = getSuggestedDnsRecord('MTA_STS', [
      { checkType: 'MTA_STS', status: 'FAIL', evidenceSummary: null },
    ]);
    expect(sts?.host).toBe('_mta-sts');
    expect(sts?.value).toMatch(/^v=STSv1; id=\d{14}$/);
  });

  it('derives CAA from the certificate issuer and MX from one detected provider only', () => {
    const checks = [
      {
        checkType: 'TLS_CERTIFICATE',
        status: 'PASS',
        evidenceSummary: { website: { certificate: { issuer: "Let's Encrypt" } } },
      },
      { checkType: 'SPF', status: 'PASS', evidenceSummary: { detectedSenders: ['Microsoft 365'] } },
      { checkType: 'CAA', status: 'WARN', evidenceSummary: null },
      { checkType: 'MX', status: 'FAIL', evidenceSummary: null },
    ];
    expect(getSuggestedDnsRecord('CAA', checks, 'shop.example')?.value).toBe('0 issue "letsencrypt.org"');
    expect(getSuggestedDnsRecord('MX', checks, 'shop.example')?.value).toBe(
      '0 shop-example.mail.protection.outlook.com.',
    );
    const unknown = [
      { checkType: 'TLS_CERTIFICATE', status: 'PASS', evidenceSummary: { website: { certificate: { issuer: 'Private CA' } } } },
      { checkType: 'SPF', status: 'PASS', evidenceSummary: { detectedSenders: ['Google Workspace', 'Microsoft 365'] } },
      { checkType: 'CAA', status: 'WARN', evidenceSummary: null },
      { checkType: 'MX', status: 'FAIL', evidenceSummary: null },
    ];
    expect(getSuggestedDnsRecord('CAA', unknown, 'shop.example')).toBeNull();
    expect(getSuggestedDnsRecord('MX', unknown, 'shop.example')).toBeNull();
  });

  it('renders real discovered subdomains and suspected dangling details without dumping static probes', () => {
    const cleanRows = mapCheckEvidence('FORGOTTEN_SERVICES', {
      checkedCount: 18,
      discoveredSubdomains: ['checkout.myshop.co.uk', 'account.myshop.co.uk'],
      suspectedDangling: [],
    });
    expect(cleanRows).toEqual([
      { label: 'Subdomains checked', value: '18 subdomains' },
      {
        label: 'Real subdomains found',
        value: 'checkout.myshop.co.uk, account.myshop.co.uk',
        monospace: true,
      },
      { label: 'Suspected problems', value: 'None' },
    ]);

    const issueRows = mapCheckEvidence('FORGOTTEN_SERVICES', {
      checkedCount: 15,
      discoveredSubdomains: ['old.myshop.co.uk'],
      suspectedDangling: [
        {
          subdomain: 'old.myshop.co.uk',
          cnameTarget: 'old-app.herokuapp.com',
          serviceHint: 'Heroku',
        },
      ],
    });
    expect(issueRows).toEqual(
      expect.arrayContaining([
        { label: 'Suspected problems', value: '1' },
        {
          label: 'old.myshop.co.uk',
          value: 'old-app.herokuapp.com (Heroku)',
          monospace: true,
        },
      ]),
    );
  });

  it('shows where a DMARC policy was found when it came from the main domain (item 1)', () => {
    const fallbackRows = mapCheckEvidence('DMARC', {
      raw: 'v=DMARC1; p=reject; sp=quarantine',
      policy: 'quarantine',
      policySource: 'sp',
      enforced: true,
      queriedName: 'next.co.uk',
      fallbackUsed: true,
    });
    expect(fallbackRows).toEqual(
      expect.arrayContaining([
        { label: 'Policy found at', value: 'next.co.uk', monospace: true },
        {
          label: 'Policy used',
          value: 'the subdomain policy (sp) from the main domain',
        },
      ]),
    );

    const directRows = mapCheckEvidence('DMARC', {
      raw: 'v=DMARC1; p=reject',
      policy: 'reject',
      policySource: 'p',
      enforced: true,
      queriedName: 'next.co.uk',
      fallbackUsed: true,
    });
    expect(directRows).toEqual(
      expect.arrayContaining([
        { label: 'Policy found at', value: 'next.co.uk', monospace: true },
      ]),
    );
    expect(directRows?.some((r) => r.label === 'Policy used')).toBe(false);
  });

  it('maps Stage 2 DKIM, MX, DMARC, and blocklist evidence fields', () => {
    const dkimRows = mapCheckEvidence('DKIM', {
      foundSelectors: [
        {
          selector: 'google',
          validKey: true,
          keyType: 'rsa',
          keyBits: 2048,
          flags: 's',
          revoked: false,
          keyNote: null,
        },
      ],
    });
    expect(dkimRows).toEqual(
      expect.arrayContaining([
        { label: 'Key type', value: 'rsa', monospace: true },
        { label: 'Key size', value: '2048 bits' },
      ]),
    );

    const mxRows = mapCheckEvidence('MX', {
      implicitMxCandidates: ['A 93.184.216.34'],
      implicitMxNote:
        'No MX record was found. Some mail systems fall back to your website address, but that is unreliable.',
      cnameTargets: ['mail.example.com'],
      privateMxTargets: ['internal.example.com'],
    });
    expect(mxRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Implicit MX candidates' }),
        expect.objectContaining({ label: 'MX names pointing to CNAMEs' }),
        expect.objectContaining({ label: 'MX names with private addresses' }),
      ]),
    );

    const dmarcRows = mapCheckEvidence('DMARC', {
      pct: 10,
      reportingAuthorisation: [
        {
          externalDomain: 'ondmarc.com',
          authorised: false,
          lookupError: false,
          note: 'Reports may not be delivered to ondmarc.com',
        },
      ],
    });
    expect(dmarcRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Percentage of mail (pct)',
          value: expect.stringContaining('10%'),
        }),
        expect.objectContaining({
          label: 'Report authorisation: ondmarc.com',
        }),
      ]),
    );

    const blocklistRows = mapCheckEvidence('BLOCKLISTS', {
      policyNote:
        'This address is in a range that is not supposed to send mail directly. That is normal if you send through a mail provider.',
      policyListedCount: 1,
      results: [
        {
          provider: 'zen.spamhaus.org',
          target: '93.184.216.34',
          status: 'POLICY_LISTED',
        },
      ],
    });
    expect(blocklistRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Address policy' }),
        expect.objectContaining({ label: 'zen.spamhaus.org' }),
      ]),
    );
  });

  it('lists only valid DKIM selectors and separates revoked selectors', () => {
    const rows = mapCheckEvidence('DKIM', {
      foundSelectors: [
        {
          selector: 's1',
          validKey: true,
          keyType: 'rsa',
          keyBits: 2048,
          revoked: false,
        },
        {
          selector: 'old',
          validKey: false,
          keyType: 'rsa',
          keyBits: null,
          revoked: true,
        },
      ],
    });

    expect(rows).toEqual(
      expect.arrayContaining([
        {
          label: 'Selectors found',
          value: 's1 - 2048-bit',
          monospace: true,
        },
        {
          label: 'Revoked (empty key)',
          value: 'old',
          highlight: 'warn',
        },
      ]),
    );
    expect(rows?.some((row) => row.label === 'Key valid' && row.value === 'Yes'))
      .toBe(true);
  });

  it('shows one plain line for an intentional no-email domain with only revoked DKIM keys', () => {
    const rows = mapCheckEvidence('DKIM', {
      intentionalNoEmailDomain: true,
      foundSelectors: [
        { selector: 'default', validKey: false, revoked: true },
        { selector: 'google', validKey: false, revoked: true },
        { selector: 'selector1', validKey: false, revoked: true },
        { selector: 'selector2', validKey: false, revoked: true },
        { selector: 'k1', validKey: false, revoked: true },
        { selector: 's1', validKey: false, revoked: true },
        { selector: 's2', validKey: false, revoked: true },
        { selector: 'dkim', validKey: false, revoked: true },
        { selector: 'mail', validKey: false, revoked: true },
        { selector: 'zoho', validKey: false, revoked: true },
      ],
      checkedSelectors: [
        'default',
        'google',
        'selector1',
        'selector2',
        'k1',
        's1',
        's2',
        'dkim',
        'mail',
        'zoho',
      ],
    });

    expect(rows).toEqual([
      {
        label: '',
        value:
          'This domain publishes empty DKIM keys, which is correct for a domain that sends no email.',
      },
    ]);
  });

  it('shows the 2048-bit recommendation for 1024-bit DKIM keys', () => {
    const rows = mapCheckEvidence('DKIM', {
      foundSelectors: [
        {
          selector: 'selector1',
          validKey: true,
          keyType: 'rsa',
          keyBits: 1024,
          revoked: false,
          keyNote: 'works, but 2048 bits is recommended',
        },
      ],
    });

    expect(rows).toEqual(
      expect.arrayContaining([
        {
          label: 'Selectors found',
          value: 'selector1 - 1024-bit',
          monospace: true,
        },
        {
          label: 'Key advisory',
          value: '2048-bit keys are recommended',
          highlight: 'warn',
        },
      ]),
    );
  });

  it('maps Stage 3 MTA-STS, CAA, dangling fallback, and RDAP source rows', () => {
    expect(
      mapCheckEvidence('MTA_STS', {
        dnsTxt: 'v=STSv1; id=20261204',
        policyFetched: true,
        policy: {
          mode: 'testing',
          max_age: 86400,
          mx: ['*.google.com'],
        },
        mismatchedMxHosts: ['mx.example.com'],
        contentType: 'text/plain',
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'MX mismatch' }),
        expect.objectContaining({ label: 'Policy content type' }),
      ]),
    );

    expect(
      mapCheckEvidence('CAA', {
        records: [{ critical: 0, issue: ';' }],
        issuers: [],
        noIssuance: true,
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Certificate issuance',
          value: 'No certificate authority is allowed to issue certificates',
        }),
      ]),
    );

    expect(
      mapCheckEvidence('DOMAIN_EXPIRY', {
        expiresAt: '2027-05-01T00:00:00.000Z',
        daysRemaining: 148,
        source: 'rdap.org fallback',
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          label: 'Expiry source',
          value: expect.stringContaining('rdap.org fallback'),
        }),
      ]),
    );
  });

  it('shows when the expiry data was checked (item 2)', () => {
    const rows = mapCheckEvidence('DOMAIN_EXPIRY', {
      expiresAt: '2027-05-01T00:00:00.000Z',
      daysRemaining: 148,
      registrar: 'Example Registrar',
      observedAt: '2026-12-04T09:30:00.000Z',
    });
    const checkedAtRow = rows?.find((r) => r.label === 'Checked at');
    expect(checkedAtRow).toBeDefined();
    expect(typeof checkedAtRow?.value).toBe('string');
    expect(checkedAtRow?.value.length).toBeGreaterThan(0);
  });
});
