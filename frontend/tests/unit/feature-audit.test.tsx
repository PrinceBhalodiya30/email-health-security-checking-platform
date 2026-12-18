import { render, screen, fireEvent } from '@testing-library/react';
import {
  DNS_HOST_STEPS,
  describeDnsProvider,
  getDnsHostInstructions,
  getDnsHostInstructionsForProvider,
  getSuggestedDnsRecord,
  mapCheckEvidence,
  mergeSpfRecords,
  SELECTABLE_DNS_PROVIDERS,
} from '@/features/reports/utils/check-evidence-mapper';
import { FAQ_ITEMS, LandingFaq } from '@/features/marketing/components/landing-faq';
import { isValidDeveloperEmail } from '@/features/reports/components/email-fixes-card';
import { readShareExpiry } from '@/features/reports/components/shared-report-view';
import { LookupReport, splitList } from '@/features/tools/record-generators';

/* ---------------------------------- 1.7 ---------------------------------- */
describe('1.7 DNS provider instructions', () => {
  const REQUIRED = [
    'GoDaddy',
    'Cloudflare',
    '123 Reg',
    'Namecheap',
    'Amazon Route 53',
    'Squarespace',
    'Wix',
    'Hostinger',
    'Fasthosts',
    'Shopify',
  ];

  it('offers every required provider in the selector', () => {
    for (const name of REQUIRED) {
      expect(SELECTABLE_DNS_PROVIDERS).toContain(name);
    }
  });

  it('gives each required provider its own, provider-named, distinct instructions', () => {
    const seen = new Set<string>();
    for (const name of REQUIRED) {
      const { provider, steps } = getDnsHostInstructionsForProvider(name);
      expect(provider).toBe(name);
      expect(DNS_HOST_STEPS[name]).toBeDefined();
      // Names the product (Route 53 is written "Route 53" in its steps).
      expect(steps.toLowerCase()).toContain(
        name === 'Amazon Route 53' ? 'route 53' : name.toLowerCase(),
      );
      expect(steps.length).toBeGreaterThan(80);
      expect(seen.has(steps)).toBe(false);
      seen.add(steps);
    }
    expect(seen.size).toBe(REQUIRED.length);
  });

  it.each([
    ['ns01.domaincontrol.com', 'GoDaddy'],
    ['dana.ns.cloudflare.com', 'Cloudflare'],
    ['ns.123-reg.co.uk', '123 Reg'],
    ['dns1.registrar-servers.com', 'Namecheap'],
    ['ns-1234.awsdns-56.org', 'Amazon Route 53'],
    ['ns1.squarespacedns.com', 'Squarespace'],
    ['ns10.wixdns.net', 'Wix'],
    ['ns1.dns-parking.com', 'Hostinger'],
    ['ns1.fasthosts.co.uk', 'Fasthosts'],
    ['ns1.fasthosts.net.uk', 'Fasthosts'],
    ['ns1.shopify.com', 'Shopify'],
  ])('detects %s as %s from nameservers and returns that provider\'s steps', (ns, expected) => {
    expect(describeDnsProvider([ns])).toBe(`DNS appears to be managed by ${expected}`);
    const guide = getDnsHostInstructions([`${ns}.`]);
    expect(guide.provider).toBe(expected);
    expect(guide.steps).toBe(DNS_HOST_STEPS[expected]);
  });

  it('falls back to a generic, honest instruction for an unknown host', () => {
    const guide = getDnsHostInstructions(['ns1.some-small-host.net']);
    expect(guide.provider).toBe('some-small-host.net');
    expect(guide.steps).toContain('some-small-host.net');
  });
});

/* ---------------------------------- 1.8 ---------------------------------- */
describe('1.8 exact DNS fix records from existing records', () => {
  const spf = (records: string[], status = 'WARN') => [
    { checkType: 'SPF', status, observedValue: records.join(' | '), evidenceSummary: { spfRecords: records } },
  ];

  it('changes only the qualifier and preserves existing mechanisms', () => {
    const rec = getSuggestedDnsRecord(
      'SPF',
      spf(['v=spf1 ip4:203.0.113.0/24 include:_spf.google.com +all']),
    );
    expect(rec).toMatchObject({
      recordType: 'TXT',
      host: '@',
      currentValue: 'v=spf1 ip4:203.0.113.0/24 include:_spf.google.com +all',
      value: 'v=spf1 ip4:203.0.113.0/24 include:_spf.google.com ~all',
    });
  });

  it('merges duplicate SPF records instead of dropping one', () => {
    const rec = getSuggestedDnsRecord(
      'SPF',
      spf(['v=spf1 include:a.example ~all', 'v=spf1 include:b.example -all']),
    );
    expect(rec?.value).toBe('v=spf1 include:a.example include:b.example ~all');
    expect(mergeSpfRecords(['v=spf1 mx -all', 'v=spf1 mx -all'])).toBe('v=spf1 mx -all');
  });

  it('proposes nothing (not a copy of the current value) when SPF needs no text change', () => {
    expect(getSuggestedDnsRecord('SPF', spf(['v=spf1 include:_spf.google.com ~all']))).toBeNull();
    expect(getSuggestedDnsRecord('SPF', spf([]))).toBeNull();
  });

  it('DMARC: keeps existing rua when upgrading p=none and when rebuilding an invalid record', () => {
    const upgrade = getSuggestedDnsRecord('DMARC', [
      {
        checkType: 'DMARC',
        status: 'WARN',
        observedValue: 'v=DMARC1; p=none; rua=mailto:r@shop.co.uk',
        evidenceSummary: {
          dmarcRecords: ['v=DMARC1; p=none; rua=mailto:r@shop.co.uk'],
          tags: { p: 'none', rua: 'mailto:r@shop.co.uk' },
        },
      },
    ]);
    expect(upgrade).toMatchObject({
      host: '_dmarc',
      currentValue: 'v=DMARC1; p=none; rua=mailto:r@shop.co.uk',
      value: 'v=DMARC1; p=quarantine; rua=mailto:r@shop.co.uk',
    });
    const rebuilt = getSuggestedDnsRecord('DMARC', [
      {
        checkType: 'DMARC',
        status: 'FAIL',
        observedValue: 'v=DMARC1; rua=mailto:r@shop.co.uk',
        evidenceSummary: { tags: { rua: 'mailto:r@shop.co.uk' } },
      },
    ]);
    expect(rebuilt?.value).toBe('v=DMARC1; p=none; rua=mailto:r@shop.co.uk');
    expect(
      getSuggestedDnsRecord('DMARC', [
        { checkType: 'DMARC', status: 'FAIL', observedValue: null, evidenceSummary: null },
      ])?.value,
    ).toBe('v=DMARC1; p=none');
  });
});

/* --------------------------------- 1.9 / 1.10 -------------------------------- */
describe('1.9 / 1.10 TLS evidence display', () => {
  const evidence = {
    website: {
      host: 'shop.co.uk',
      certificate: {
        status: 'PASS',
        detail: 'Certificate is trusted and valid for 120 more day(s).',
        issuer: 'R11',
        validTo: '2027-04-10T00:00:00.000Z',
        daysRemaining: 120,
        tlsVersion: 'TLSv1.3',
      },
      httpToHttpsRedirect: { status: 'PASS', detail: 'HTTP requests are permanently redirected to https://shop.co.uk.' },
      hsts: {
        status: 'WARNING',
        detail: 'The site does not send a Strict-Transport-Security (HSTS) header.',
        header: null,
      },
    },
    mailServers: {
      overall: 'SKIPPED',
      note: 'Mail-server TLS was not assessed: port 25 could not be reached from the scanner. This is not a failure.',
      hosts: [
        {
          host: 'mx1.shop.co.uk',
          status: 'SKIPPED',
          skippedReason: 'Could not connect to port 25 (ETIMEDOUT)',
        },
        {
          host: 'mx2.shop.co.uk',
          status: 'PASS',
          startTlsOffered: true,
          tlsVersion: 'TLSv1.3',
          certificate: { trusted: true, daysRemaining: 60 },
        },
      ],
    },
  };

  it('shows certificate, redirect, HSTS and mail-server rows, with SKIPPED labelled as not a failure', () => {
    const rows = mapCheckEvidence('TLS_CERTIFICATE', evidence) ?? [];
    const byLabel = Object.fromEntries(rows.map((r) => [r.label, r]));
    expect(byLabel['Website certificate'].value).toContain('Pass');
    expect(byLabel['Certificate expires']).toBeDefined();
    expect(byLabel['HTTP to HTTPS redirect'].value).toContain('permanently redirected');
    expect(byLabel['HSTS (Strict-Transport-Security)'].highlight).toBe('warn');
    expect(byLabel['Mail-server TLS (port 25)'].value).toContain('Skipped (not a failure)');
    expect(byLabel['Mail server mx1.shop.co.uk'].value).toContain('Skipped (not a failure)');
    expect(byLabel['Mail server mx1.shop.co.uk'].value).toContain('ETIMEDOUT');
    expect(byLabel['Mail server mx1.shop.co.uk'].highlight).toBeUndefined();
    expect(byLabel['Mail server mx2.shop.co.uk'].value).toContain('negotiated TLSv1.3');
    expect(byLabel['Mail server mx2.shop.co.uk'].value).toContain('certificate trusted');
  });
});

/* ---------------------------------- 1.12 / 1.13 ---------------------------------- */
describe('1.12 share link expiry display and 1.13 developer email validation', () => {
  it('reads the expiry out of a share token for display', () => {
    const payload = Buffer.from(JSON.stringify({ v: 1, s: 'x', i: 1, e: 1_800_000_000_000 })).toString('base64url');
    expect(readShareExpiry(`${payload}.sig`)?.getTime()).toBe(1_800_000_000_000);
    expect(readShareExpiry('garbage')).toBeNull();
  });

  it('validates the developer email', () => {
    expect(isValidDeveloperEmail('dev@agency.co.uk')).toBe(true);
    expect(isValidDeveloperEmail(' dev@agency.co.uk ')).toBe(true);
    for (const bad of ['', 'dev', 'dev@', '@agency.com', 'dev agency@x.com', 'a@b', `${'a'.repeat(250)}@x.com`]) {
      expect(isValidDeveloperEmail(bad)).toBe(false);
    }
  });
});

/* ----------------------------------- 1.14 ----------------------------------- */
describe('1.14 generator UI helpers', () => {
  it('splits comma/space/newline separated lists', () => {
    expect(splitList('a.com, b.com\nc.com  d.com;e.com')).toEqual(['a.com', 'b.com', 'c.com', 'd.com', 'e.com']);
    expect(splitList('')).toEqual([]);
  });

  const base = {
    valid: true,
    invalidTokens: [],
    topLevelLookupCount: 1,
    lookupLimit: 10 as const,
    truncated: false,
    voidLookupCount: 0,
    loopDetected: false,
    loopChain: [],
    lookupErrors: [],
    breakdown: [
      { domain: 'shop.co.uk', depth: 0, lookups: 1 },
      { domain: 'a.test', depth: 1, lookups: 10 },
    ],
  };

  it('reports nested lookups over the limit', () => {
    render(<LookupReport analysis={{ ...base, totalLookupCount: 11, exceedsLimit: true }} />);
    expect(screen.getByTestId('lookup-summary').textContent).toContain('over the limit of 10');
    expect(screen.getByText('a.test')).toBeTruthy();
  });

  it('reports within-limit counts', () => {
    render(<LookupReport analysis={{ ...base, totalLookupCount: 4, exceedsLimit: false }} />);
    expect(screen.getByTestId('lookup-summary').textContent).toContain('4 of 10 allowed DNS lookups');
  });
});

/* ----------------------------------- 1.16 ----------------------------------- */
describe('1.16 FAQ', () => {
  it('has no blank questions or answers and no duplicate ids/questions', () => {
    expect(FAQ_ITEMS.length).toBeGreaterThanOrEqual(10);
    const ids = new Set<string>();
    const questions = new Set<string>();
    for (const item of FAQ_ITEMS) {
      expect(item.question.trim().length).toBeGreaterThan(10);
      expect(item.answer.trim().length).toBeGreaterThan(80);
      expect(item.question.trim().endsWith('?')).toBe(true);
      expect(ids.has(item.id)).toBe(false);
      expect(questions.has(item.question)).toBe(false);
      ids.add(item.id);
      questions.add(item.question);
    }
  });

  it('does not keep stale claims', () => {
    const text = FAQ_ITEMS.map((i) => i.answer).join(' ');
    expect(text).not.toContain('100% read-only public DNS and RDAP');
  });

  it('shows a non-empty answer for every question when it is opened', () => {
    render(<LandingFaq />);
    // Only the first questions show by default; the rest sit behind a toggle.
    fireEvent.click(screen.getByRole('button', { name: /more questions/i }));
    const buttons = screen
      .getAllByRole('button')
      .filter((b) => b.hasAttribute('aria-controls'));
    expect(buttons).toHaveLength(FAQ_ITEMS.length);
    for (const item of FAQ_ITEMS) {
      // The first item starts open; clicking it would close it.
      if (!document.getElementById(item.id)) {
        fireEvent.click(screen.getByRole('button', { name: item.question }));
      }
      const panel = document.getElementById(item.id);
      expect(panel).not.toBeNull();
      expect((panel?.textContent ?? '').trim()).toBe(item.answer);
    }
  });
});

describe('TLS_CERTIFICATE evidence is never presented as a complete PASS when parts were skipped', () => {
  const host = (status: string) => ({ host: 'mx.example.com', status, skippedReason: status === 'SKIPPED' ? 'port 25 blocked' : null });
  it('labels a partly assessed mail result as partial and lists what was not assessed', () => {
    const rows = mapCheckEvidence('TLS_CERTIFICATE', {
      website: { host: 'example.com', certificate: { status: 'PASS', detail: 'ok' } },
      mailServers: {
        overall: 'PASS',
        note: '1 of 3 mail server(s) could be assessed; the rest were skipped.',
        hosts: [host('PASS'), host('SKIPPED'), host('SKIPPED')],
      },
      skippedParts: ['mail-server STARTTLS for 2 of 3 mail server(s) (skipped)'],
    });
    const mail = rows?.find((r) => r.label === 'Mail-server TLS (port 25)');
    expect(mail?.value).toContain('Pass (partial: 1 of 3 assessed)');
    const notAssessed = rows?.find((r) => r.label === 'Not assessed');
    expect(notAssessed?.value).toContain('2 of 3 mail server(s)');
    expect(notAssessed?.highlight).toBe('warn');
  });

  it('shows an all-skipped mail result as skipped, not as a pass or a failure', () => {
    const rows = mapCheckEvidence('TLS_CERTIFICATE', {
      mailServers: { overall: 'SKIPPED', note: 'not a failure', hosts: [host('SKIPPED')] },
      skippedParts: ['mail-server STARTTLS (skipped)'],
    });
    const mail = rows?.find((r) => r.label === 'Mail-server TLS (port 25)');
    expect(mail?.value).not.toMatch(/^Pass/);
    expect(mail?.highlight).toBeUndefined();
  });
});
