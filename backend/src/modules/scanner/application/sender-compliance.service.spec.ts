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
});
