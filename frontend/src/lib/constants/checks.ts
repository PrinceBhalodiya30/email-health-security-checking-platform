export interface CheckMetadata {
  checkType: string;
  label: string;
  recordHint: string;
  category: 'DELIVERY' | 'SECURITY';
  description: string;
}

export const DIAGNOSTIC_CHECKS: CheckMetadata[] = [
  {
    checkType: 'MX',
    label: 'MX Records',
    recordHint: 'MX @',
    category: 'DELIVERY',
    description:
      'Shows which mail servers your domain lists for incoming email. A valid setup helps other mail systems route messages.',
  },
  {
    checkType: 'SPF',
    label: 'SPF Policy',
    recordHint: 'v=spf1 TXT',
    category: 'SECURITY',
    description:
      'Lists which email services (like Shopify, Klaviyo, or Google) are allowed to send emails using your store domain.',
  },
  {
    checkType: 'DKIM',
    label: 'DKIM Keys',
    recordHint: '_domainkey TXT',
    category: 'SECURITY',
    description:
      'Adds a signature mail providers can use to check whether a message matches your domain’s signing setup.',
  },
  {
    checkType: 'DMARC',
    label: 'DMARC Policy',
    recordHint: '_dmarc TXT',
    category: 'SECURITY',
    description:
      'Tells participating mail providers what action to take when a message fails your DMARC policy.',
  },
  {
    checkType: 'MTA_STS',
    label: 'MTA-STS',
    recordHint: '_mta-sts + HTTPS',
    category: 'DELIVERY',
    description:
      'Requires supporting mail servers to use encrypted TLS connections when delivering email to your domain.',
  },
  {
    checkType: 'TLS_RPT',
    label: 'TLS-RPT',
    recordHint: '_smtp._tls TXT',
    category: 'DELIVERY',
    description:
      'Provides an address where other mail servers can send alerts if encrypted email delivery to your store fails.',
  },
  {
    checkType: 'DNSSEC',
    label: 'DNSSEC',
    recordHint: 'Validating DoH',
    category: 'SECURITY',
    description:
      'Checks whether DNSSEC signatures are present and validate for your domain; DNSSEC does not prevent every redirection or attack.',
  },
  {
    checkType: 'CAA',
    label: 'CAA Records',
    recordHint: 'CAA @',
    category: 'SECURITY',
    description:
      'Restricts which SSL certificate providers are allowed to issue HTTPS certificates for your store domain.',
  },
  {
    checkType: 'BLOCKLISTS',
    label: 'Blocklists',
    recordHint: 'DNSBL',
    category: 'DELIVERY',
    description:
      "Checks up to 3 of your mail servers' IPv4 and IPv6 addresses, direct SPF IPs, and your domain against public IP and domain-based spam blocklists.",
  },
  {
    checkType: 'LOOKALIKE_DOMAINS',
    label: 'Lookalike Domains',
    recordHint: 'Typo / TLD sample',
    category: 'SECURITY',
    description:
      'Checks a limited sample of similar domains. This can surface possible lookalikes, but it cannot find every impersonating domain.',
  },
  {
    checkType: 'FORGOTTEN_SERVICES',
    label: 'Dangling DNS',
    recordHint: 'Subdomain CNAMEs',
    category: 'SECURITY',
    description:
      'Flags certain DNS records that may point to a service that is no longer configured. Confirm with your provider before changing them.',
  },
  {
    checkType: 'DOMAIN_EXPIRY',
    label: 'Domain Expiry',
    recordHint: 'RDAP',
    category: 'SECURITY',
    description:
      'Shows the registration expiry information we could retrieve. Renew with your registrar before the date shown.',
  },
  {
    checkType: 'TLS_CERTIFICATE',
    label: 'TLS Certificate',
    recordHint: 'HTTPS :443 + SMTP :25',
    category: 'SECURITY',
    description:
      'Checks your website certificate (trusted, more than 30 days to expiry), that http:// redirects to https:// and sends HSTS, and that your mail servers offer STARTTLS with TLS 1.2+. Mail-server tests are shown as Skipped if port 25 is blocked from our network.',
  },
];

export const CHECK_METADATA_BY_TYPE: Record<string, CheckMetadata> =
  Object.fromEntries(DIAGNOSTIC_CHECKS.map((item) => [item.checkType, item]));

export const QUICK_TRY_DOMAINS = ['shopify.com', 'cloudflare.com', 'google.com'];
