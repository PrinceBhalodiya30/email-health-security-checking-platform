export interface SenderPlatformEntry {
  platform: string;
  pattern: RegExp;
  selectors: string[];
  managed?: boolean;
}

export const SENDER_PLATFORMS: SenderPlatformEntry[] = [
  {
    platform: 'Shopify',
    pattern: /shopify/i,
    selectors: ['dkim', 's1', 's2', 'shopify'],
  },
  {
    platform: 'Klaviyo',
    pattern: /klaviyo/i,
    selectors: ['kl', 'kl2', 'k1', 'k2', 's1', 's2'],
  },
  {
    platform: 'SendGrid',
    pattern: /sendgrid/i,
    selectors: ['s1', 's2', 'smtpapi'],
  },
  {
    platform: 'Mailchimp',
    pattern: /mcsv\.net|rsgsv\.net|mcdlv\.net|mailchimp/i,
    selectors: ['k1', 'k2', 'k3'],
  },
  {
    platform: 'Microsoft 365',
    pattern: /protection\.outlook\.com|outlook\.com/i,
    selectors: ['selector1', 'selector2'],
  },
  {
    platform: 'Google Workspace',
    pattern: /_spf\.google\.com|google\.com/i,
    selectors: ['google'],
  },
  {
    platform: 'Proofpoint',
    pattern: /pphosted\.com|ppe-hosted\.com/i,
    selectors: [],
  },
  {
    platform: 'Mimecast',
    pattern: /mimecast/i,
    selectors: [],
  },
  {
    platform: 'Salesforce',
    pattern: /salesforce\.com/i,
    selectors: [],
  },
  {
    platform: 'Mandrill',
    pattern: /mandrillapp\.com/i,
    selectors: [],
  },
  {
    platform: 'Mailgun',
    pattern: /mailgun\.org/i,
    selectors: ['mailo', 'smtp', 'k1'],
  },
  {
    platform: 'Amazon SES',
    pattern: /amazonses\.com/i,
    selectors: [],
  },
  {
    platform: 'Zendesk',
    pattern: /zendesk\.com/i,
    selectors: ['zendesk1', 'zendesk2'],
  },
  {
    platform: 'Postmark',
    pattern: /postmarkapp\.com|mtasv\.net/i,
    selectors: [],
  },
  {
    platform: 'Brevo',
    pattern: /sendinblue\.com|brevo\.com/i,
    selectors: ['mail'],
  },
  {
    platform: 'Omnisend',
    pattern: /omnisend\.com/i,
    selectors: [],
  },
  {
    platform: 'HubSpot',
    pattern: /hubspotemail\.net|hubspot\.net/i,
    selectors: ['hs1', 'hs2', 'hubspot'],
  },
  {
    platform: 'Freshdesk',
    pattern: /freshdesk\.com/i,
    selectors: [],
  },
  {
    platform: 'Zoho Mail',
    pattern: /zoho\.(?:com|eu|co\.uk)/i,
    selectors: [],
  },
  {
    platform: 'SparkPost',
    pattern: /sparkpostmail\.com/i,
    selectors: [],
  },
  {
    platform: 'Dotdigital',
    pattern: /dotmailer\.co\.uk|dotdigital\.com/i,
    selectors: [],
  },
  {
    platform: 'Mailjet',
    pattern: /mailjet\.com/i,
    selectors: [],
  },
  {
    platform: 'ActiveCampaign',
    pattern: /emsd\d*\.com|activecampaign\.com/i,
    selectors: [],
  },
  {
    platform: 'Campaign Monitor',
    pattern: /cmail\d*\.com|createsend\.com/i,
    selectors: [],
  },
  {
    platform: 'Constant Contact',
    pattern: /constantcontact\.com/i,
    selectors: [],
  },
  {
    platform: 'Xero',
    pattern: /xero\.com/i,
    selectors: [],
  },
  {
    platform: 'QuickBooks',
    pattern: /intuit\.com|quickbooks\.com/i,
    selectors: [],
  },
  {
    platform: 'PayPal',
    pattern: /paypal\.com/i,
    selectors: [],
  },
  {
    platform: 'Trustpilot',
    pattern: /trustpilot\.com/i,
    selectors: [],
  },
  {
    platform: 'Gorgias',
    pattern: /gorgias\.com/i,
    selectors: [],
  },
  {
    platform: 'Intercom',
    pattern: /intercom\.io/i,
    selectors: [],
  },
  {
    platform: 'Red Sift OnDMARC',
    pattern: /(?:^|\.)ondmarc\.com$/i,
    selectors: [],
    managed: true,
  },
];

export const MANAGED_SENDER_PLATFORMS = new Set(
  SENDER_PLATFORMS.filter((entry) => entry.managed).map(
    (entry) => entry.platform,
  ),
);

export function detectSpfSenders(includes: string[]): string[] {
  const senders = new Set<string>();
  for (const inc of includes) {
    const match = SENDER_PLATFORMS.find((entry) => entry.pattern.test(inc));
    if (match) {
      senders.add(match.platform);
    } else {
      senders.add('other service');
    }
  }
  return [...senders];
}
