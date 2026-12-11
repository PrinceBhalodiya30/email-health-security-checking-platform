import { SenderComplianceService } from './sender-compliance.service';

describe('SenderComplianceService', () => {
  const service = new SenderComplianceService();

  it('marks Klaviyo as PARTLY_SET_UP when detected in SPF without matching DKIM key', () => {
    const platforms = service.detectSendingPlatforms([
      {
        checkType: 'SPF',
        status: 'PASS',
        observedValue: 'v=spf1 include:klaviyo.com ~all',
        evidenceSummary: {
          includeMechanisms: ['klaviyo.com'],
        },
      },
      {
        checkType: 'DKIM',
        status: 'NOT_ASSESSED',
        observedValue: null,
        evidenceSummary: {
          foundSelectors: [],
        },
      },
      {
        checkType: 'MX',
        status: 'PASS',
        observedValue: 'aspmx.l.google.com',
        evidenceSummary: {
          exchanges: ['aspmx.l.google.com'],
        },
      },
    ]);

    const klaviyo = platforms.find((p) => p.platform === 'Klaviyo');
    expect(klaviyo).toBeDefined();
    expect(klaviyo?.authStatus).toBe('PARTLY_SET_UP');
    expect(klaviyo?.missingAuth).toContain('DKIM');

    const google = platforms.find((p) => p.platform === 'Google Workspace');
    expect(google).toBeDefined();
    expect(google?.authStatus).toBe('NOT_AUTHENTICATED');
  });

  it('marks platform as FULLY_SET_UP when both SPF include and matching DKIM selector are present', () => {
    const platforms = service.detectSendingPlatforms([
      {
        checkType: 'SPF',
        status: 'PASS',
        observedValue: 'v=spf1 include:klaviyo.com ~all',
        evidenceSummary: { includeMechanisms: ['klaviyo.com'] },
      },
      {
        checkType: 'DKIM',
        status: 'PASS',
        observedValue: 'kl',
        evidenceSummary: { foundSelectors: [{ selector: 'kl' }] },
      },
    ]);

    expect(platforms[0]?.authStatus).toBe('FULLY_SET_UP');
    expect(platforms[0]?.missingAuth).toBeNull();
  });

  it('does not call a platform fully set up when SPF is only a warning', () => {
    const platforms = service.detectSendingPlatforms([
      {
        checkType: 'SPF',
        status: 'WARN',
        observedValue: 'v=spf1 include:klaviyo.com',
        evidenceSummary: { includeMechanisms: ['klaviyo.com'] },
      },
      {
        checkType: 'DKIM',
        status: 'PASS',
        observedValue: 'kl',
        evidenceSummary: { foundSelectors: [{ selector: 'kl' }] },
      },
    ]);

    const klaviyo = platforms.find(
      (platform) => platform.platform === 'Klaviyo',
    );
    expect(klaviyo?.authStatus).toBe('PARTLY_SET_UP');
  });

  it('flags missing DMARC as failing Gmail/Yahoo/Outlook sender rules and marks platform-only rules clearly', () => {
    const rules = service.evaluateBulkSenderRules([
      {
        checkType: 'SPF',
        status: 'PASS',
        observedValue: 'v=spf1 ~all',
        evidenceSummary: null,
      },
      {
        checkType: 'DKIM',
        status: 'PASS',
        observedValue: 'google',
        evidenceSummary: null,
      },
      {
        checkType: 'DMARC',
        status: 'FAIL',
        observedValue: null,
        evidenceSummary: null,
      },
    ]);

    const dmarcRule = rules.find((r) => r.id === 'dmarc');
    expect(dmarcRule?.status).toBe('FAIL');

    const unsub = rules.find((r) => r.id === 'one-click-unsubscribe');
    expect(unsub?.status).toBe('PLATFORM_CHECK');
    expect(unsub?.statusLabel).toBe('Check in your email platform');

    const spam = rules.find((r) => r.id === 'spam-complaint-rate');
    expect(spam?.status).toBe('PLATFORM_CHECK');
  });

  it('does not claim message alignment from valid SPF, DKIM, and DMARC DNS records', () => {
    const rules = service.evaluateBulkSenderRules([
      {
        checkType: 'SPF',
        status: 'PASS',
        observedValue: 'v=spf1 include:mail.example ~all',
        evidenceSummary: null,
      },
      {
        checkType: 'DKIM',
        status: 'PASS',
        observedValue: 's1',
        evidenceSummary: null,
      },
      {
        checkType: 'DMARC',
        status: 'PASS',
        observedValue: 'v=DMARC1; p=quarantine',
        evidenceSummary: { policy: 'quarantine' },
      },
    ]);

    const alignment = rules.find((r) => r.id === 'alignment');
    expect(alignment?.status).toBe('PLATFORM_CHECK');
    expect(alignment?.statusLabel).toBe('Check in your email platform');
    expect(alignment?.verifiableViaDns).toBe(false);
  });

  it('does not label message alignment as failed solely because DMARC is missing', () => {
    const rules = service.evaluateBulkSenderRules([
      {
        checkType: 'SPF',
        status: 'PASS',
        observedValue: 'v=spf1 ~all',
        evidenceSummary: null,
      },
      {
        checkType: 'DKIM',
        status: 'PASS',
        observedValue: 's1',
        evidenceSummary: null,
      },
      {
        checkType: 'DMARC',
        status: 'FAIL',
        observedValue: null,
        evidenceSummary: null,
      },
    ]);

    const alignment = rules.find((r) => r.id === 'alignment');
    expect(alignment?.status).toBe('PLATFORM_CHECK');
    expect(alignment?.verifiableViaDns).toBe(false);
  });

  it('does not infer a platform from a DKIM selector shared by several platforms (s1)', () => {
    const platforms = service.detectSendingPlatforms([
      {
        checkType: 'SPF',
        status: 'PASS',
        observedValue: 'v=spf1 include:_spf.google.com ~all',
        evidenceSummary: { includeMechanisms: ['_spf.google.com'] },
      },
      {
        checkType: 'DKIM',
        status: 'PASS',
        observedValue: 's1',
        evidenceSummary: { foundSelectors: [{ selector: 's1' }] },
      },
    ]);
    const names = platforms.map((p) => p.platform);
    expect(names).toContain('Google Workspace');
    expect(names).not.toContain('Shopify');
    expect(names).not.toContain('Klaviyo');
    expect(names).not.toContain('SendGrid');
  });

  it('still counts a shared selector when the platform is evidenced by SPF', () => {
    const platforms = service.detectSendingPlatforms([
      {
        checkType: 'SPF',
        status: 'PASS',
        observedValue: 'v=spf1 include:sendgrid.net ~all',
        evidenceSummary: { includeMechanisms: ['sendgrid.net'] },
      },
      {
        checkType: 'DKIM',
        status: 'PASS',
        observedValue: 's1',
        evidenceSummary: { foundSelectors: [{ selector: 's1' }] },
      },
    ]);
    const sendgrid = platforms.find((p) => p.platform === 'SendGrid');
    expect(sendgrid?.authStatus).toBe('FULLY_SET_UP');
    expect(platforms.map((p) => p.platform)).not.toContain('Shopify');
  });

  it('detects Shopify, Mailchimp, Microsoft 365 and Google Workspace from SPF/MX evidence with setup steps', () => {
    const platforms = service.detectSendingPlatforms([
      {
        checkType: 'SPF',
        status: 'PASS',
        observedValue: null,
        evidenceSummary: {
          includeMechanisms: [
            'shops.shopify.com',
            'servers.mcsv.net',
            'spf.protection.outlook.com',
          ],
        },
      },
      {
        checkType: 'MX',
        status: 'PASS',
        observedValue: null,
        evidenceSummary: { exchanges: ['aspmx.l.google.com'] },
      },
    ]);
    for (const name of [
      'Shopify',
      'Mailchimp',
      'Microsoft 365',
      'Google Workspace',
    ]) {
      const hit = platforms.find((p) => p.platform === name);
      expect(hit).toBeDefined();
      expect(hit?.setupSteps.length).toBeGreaterThan(40);
      expect(hit?.evidence.length).toBeGreaterThan(0);
    }
    expect(
      platforms.find((p) => p.platform === 'Google Workspace')?.authStatus,
    ).toBe('NOT_AUTHENTICATED');
  });
});
