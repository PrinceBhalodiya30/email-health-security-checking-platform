/**
 * Provider-aware DNS instructions for the Fix Wizard.
 *
 * Pure functions, no Nest/Prisma. Instructions deliberately describe concepts
 * (DNS zone -> add record -> type / name / value / TTL) and well-known
 * provider gotchas rather than exact button labels, which providers change
 * often. The UI tells users that labels can differ slightly.
 */

export type DnsProviderId =
  | 'cloudflare'
  | 'godaddy'
  | 'route53'
  | 'namecheap'
  | 'squarespace'
  | 'ionos'
  | 'reg123'
  | 'wix'
  | 'hostinger'
  | 'fasthosts'
  | 'shopify'
  | 'azure'
  | 'generic';

export interface DnsProviderOption {
  id: DnsProviderId;
  label: string;
}

export const DNS_PROVIDER_OPTIONS: readonly DnsProviderOption[] = [
  { id: 'cloudflare', label: 'Cloudflare' },
  { id: 'godaddy', label: 'GoDaddy' },
  { id: 'route53', label: 'Amazon Route 53' },
  { id: 'namecheap', label: 'Namecheap' },
  { id: 'squarespace', label: 'Squarespace / Google Domains' },
  { id: 'ionos', label: 'IONOS' },
  { id: 'reg123', label: '123-reg' },
  { id: 'wix', label: 'Wix' },
  { id: 'hostinger', label: 'Hostinger' },
  { id: 'fasthosts', label: 'Fasthosts' },
  { id: 'shopify', label: 'Shopify' },
  { id: 'azure', label: 'Azure DNS' },
  { id: 'generic', label: 'Other / not sure' },
];

export const DNS_PROVIDER_IDS: readonly string[] = DNS_PROVIDER_OPTIONS.map(
  (o) => o.id,
);

export function isDnsProviderId(value: unknown): value is DnsProviderId {
  return typeof value === 'string' && DNS_PROVIDER_IDS.includes(value);
}

export interface DnsProviderDetection {
  providerId: DnsProviderId;
  label: string;
  source: 'stored' | 'nameservers' | 'none';
  /** Human-readable explanation, safe to show in the UI. */
  reason: string;
}

interface ProviderMatcher {
  id: Exclude<DnsProviderId, 'generic'>;
  /** Matches a free-text provider name stored on the domain. */
  name: RegExp;
  /** Matches a nameserver hostname (lower case, no trailing dot). */
  ns: RegExp;
}

const MATCHERS: readonly ProviderMatcher[] = [
  {
    id: 'cloudflare',
    name: /cloudflare/i,
    ns: /(^|\.)ns\.cloudflare\.com$/,
  },
  {
    id: 'route53',
    name: /route\s*-?53|amazon|\baws\b/i,
    ns: /(^|\.)awsdns-[0-9]+\.(com|net|org|co\.uk)$/,
  },
  {
    id: 'godaddy',
    name: /go\s*daddy/i,
    ns: /(^|\.)domaincontrol\.com$/,
  },
  {
    id: 'namecheap',
    name: /name\s*cheap/i,
    ns: /(^|\.)registrar-servers\.com$/,
  },
  {
    id: 'squarespace',
    name: /squarespace|google\s*domains/i,
    ns: /(^|\.)(googledomains\.com|squarespacedns\.com)$/,
  },
  {
    id: 'ionos',
    name: /ionos|\b1\s*&\s*1\b|1and1/i,
    ns: /(^|\.)ui-dns\.(com|de|org|biz)$/,
  },
  {
    id: 'reg123',
    name: /123\s*-?\s*reg/i,
    ns: /(^|\.)123-reg\.co\.uk$/,
  },
  {
    id: 'wix',
    name: /\bwix\b/i,
    ns: /(^|\.)wixdns\.net$/,
  },
  {
    id: 'hostinger',
    name: /hostinger/i,
    ns: /(^|\.)dns-parking\.com$/,
  },
  {
    id: 'fasthosts',
    name: /fasthosts/i,
    ns: /(^|\.)(fasthosts\.(net\.uk|co\.uk)|livedns\.co\.uk)$/,
  },
  {
    id: 'shopify',
    name: /shopify/i,
    ns: /(^|\.)shopify\.com$/,
  },
  {
    id: 'azure',
    name: /azure/i,
    ns: /(^|\.)azure-dns\.(com|net|org|info)$/,
  },
];

function labelFor(id: DnsProviderId): string {
  return DNS_PROVIDER_OPTIONS.find((o) => o.id === id)?.label ?? 'Other';
}

export function normaliseNameservers(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const ns = item.trim().toLowerCase().replace(/\.$/, '');
    if (ns.length > 0 && ns.length <= 253) out.add(ns);
  }
  return [...out].sort();
}

/** Reads `summary.domainBasics.nameservers` from a persisted scan summary. */
export function nameserversFromSummary(summary: unknown): string[] {
  if (!summary || typeof summary !== 'object') return [];
  const basics = (summary as { domainBasics?: { nameservers?: unknown } })
    .domainBasics;
  return normaliseNameservers(basics?.nameservers);
}

/**
 * Picks the DNS provider: the stored `domains.dns_provider` name wins, then
 * nameserver hostnames. Nameservers that point at several different
 * providers are treated as ambiguous and fall back to the generic guide.
 */
export function detectDnsProvider(input: {
  storedProvider?: string | null;
  nameservers?: unknown;
}): DnsProviderDetection {
  const stored = input.storedProvider?.trim();
  if (stored) {
    const byName = MATCHERS.find((m) => m.name.test(stored));
    if (byName) {
      return {
        providerId: byName.id,
        label: labelFor(byName.id),
        source: 'stored',
        reason: `Detected from the DNS provider saved for this domain ("${stored.slice(0, 60)}").`,
      };
    }
  }

  const nameservers = normaliseNameservers(input.nameservers);
  if (nameservers.length > 0) {
    const matched = new Map<DnsProviderId, string[]>();
    for (const ns of nameservers) {
      const m = MATCHERS.find((candidate) => candidate.ns.test(ns));
      if (m) matched.set(m.id, [...(matched.get(m.id) ?? []), ns]);
    }
    if (matched.size === 1) {
      const [[id, hosts]] = [...matched.entries()];
      return {
        providerId: id,
        label: labelFor(id),
        source: 'nameservers',
        reason: `Detected from the domain's nameservers (${hosts.slice(0, 2).join(', ')}).`,
      };
    }
    if (matched.size > 1) {
      return {
        providerId: 'generic',
        label: labelFor('generic'),
        source: 'none',
        reason:
          'The nameservers point at more than one provider, so we could not tell which one hosts your DNS. Pick yours below.',
      };
    }
    return {
      providerId: 'generic',
      label: labelFor('generic'),
      source: 'none',
      reason: `The nameservers (${nameservers.slice(0, 2).join(', ')}) do not match a provider we have a guide for.`,
    };
  }

  return {
    providerId: 'generic',
    label: labelFor('generic'),
    source: 'none',
    reason: stored
      ? `The saved DNS provider ("${stored.slice(0, 60)}") is not one we have a guide for, and no nameserver data is available.`
      : 'No DNS provider or nameserver information is available for this domain.',
  };
}

export interface ProviderInstructionContext {
  checkType: string;
  recordType?: string | null;
  /** Fully-qualified record host as generated, e.g. "_dmarc.example.com". */
  host?: string | null;
  domain: string;
}

interface ProviderGuide {
  /** Navigation concepts, in order. */
  navigation: string[];
  /** Extra points that apply to specific check types or all records. */
  gotchas: {
    all?: string[];
    SPF?: string[];
    DKIM?: string[];
    DMARC?: string[];
  };
}

const GUIDES: Record<DnsProviderId, ProviderGuide> = {
  cloudflare: {
    navigation: [
      'Sign in to Cloudflare, choose your domain, and open its DNS records (the DNS zone).',
      'Add a record, choose the record type, and fill in name, content/value and TTL (Auto is fine).',
    ],
    gotchas: {
      all: [
        'TXT records are never proxied, so the proxy setting does not apply to them. Cloudflare may show the name relative to your domain; enter only the relative name.',
      ],
      DKIM: [
        'If your email service gives you a CNAME for DKIM, set it to DNS only (grey cloud). A proxied (orange cloud) CNAME will not return the key mail servers need.',
      ],
    },
  },
  godaddy: {
    navigation: [
      'Sign in to GoDaddy, open your domain, and go to its DNS management page (the DNS zone).',
      'Add a new record, choose the type, and fill in host/name, value and TTL.',
    ],
    gotchas: {
      all: [
        'Use "@" as the host for the root domain. GoDaddy appends your domain automatically, so for subdomain records enter only the part before your domain (for example "_dmarc"), never the full name.',
      ],
      SPF: [
        'Edit the existing TXT record that starts with v=spf1 instead of adding a second one.',
      ],
    },
  },
  route53: {
    navigation: [
      'Open Amazon Route 53, go to Hosted zones, and select the hosted zone for your domain (the DNS zone).',
      'Create a record, choose the record type, and fill in record name, value and TTL.',
    ],
    gotchas: {
      all: [
        "Leave the record name empty for the root domain, and enter only the relative part for subdomains. Make sure you edit the hosted zone that your domain's nameservers actually point to.",
        'TXT values must be wrapped in double quotes. A single string cannot exceed 255 characters, so longer values (such as DKIM keys) must be split into several quoted strings on one value, for example "part one" "part two".',
      ],
      SPF: [
        'Edit the existing TXT record at the root domain and keep all values in one record value set; do not create a second SPF record.',
      ],
    },
  },
  namecheap: {
    navigation: [
      'Sign in to Namecheap, open Domain List, manage your domain, and go to its Advanced DNS settings (the DNS zone).',
      'Add a new record, choose the type, and fill in host, value and TTL.',
    ],
    gotchas: {
      all: [
        'Use "@" as the host for the root domain. Namecheap appends your domain automatically, so enter only the part before it (for example "_dmarc").',
        "This only works if the domain uses Namecheap's own DNS. If your nameservers point elsewhere, edit records at that provider instead.",
      ],
    },
  },
  squarespace: {
    navigation: [
      'Sign in to Squarespace Domains (formerly Google Domains), open your domain, and go to its DNS settings (the DNS zone).',
      'Add a custom record, choose the type, and fill in host/name, value and TTL.',
    ],
    gotchas: {
      all: [
        'Use "@" for the root domain and enter only the relative part for subdomains (for example "_dmarc"). The domain is appended automatically.',
        'If your nameservers point to another provider (for example Cloudflare), make the change there instead.',
      ],
    },
  },
  ionos: {
    navigation: [
      'Sign in to IONOS, open Domains & SSL, select your domain, and open its DNS settings (the DNS zone).',
      'Add a record, choose the type, and fill in host name, value and TTL.',
    ],
    gotchas: {
      all: [
        'Use "@" (or the root-domain option) for the root domain and enter only the relative name for subdomains. IONOS appends your domain automatically.',
      ],
    },
  },
  reg123: {
    navigation: [
      'Sign in to your 123-reg control panel, select your domain, and open its DNS settings (the DNS zone).',
      'Add a record, choose the type, and fill in name/host, value and TTL.',
    ],
    gotchas: {
      all: [
        'Use "@" for the root domain and enter only the relative part for subdomains. The domain is appended automatically.',
        "Only edit DNS here if your nameservers are 123-reg's own. Otherwise change the records at the provider your nameservers point to.",
      ],
    },
  },
  wix: {
    navigation: [
      'Sign in to Wix, open Account Settings > Domains, and use the three-dot menu next to your domain to choose Manage DNS Records (the DNS zone).',
      'Add a record under the matching record type, and fill in host name, value and TTL.',
    ],
    gotchas: {
      all: [
        'Use "@" for the root domain and enter only the relative part for subdomains. This only works if the domain uses Wix nameservers.',
      ],
    },
  },
  hostinger: {
    navigation: [
      'Sign in to Hostinger hPanel, open Domains, select your domain, and open DNS / Nameservers (the DNS zone).',
      'Add a record, choose the type, and fill in name, value and TTL.',
    ],
    gotchas: {
      all: [
        'Use "@" for the root domain and enter only the relative part for subdomains. This only works if the domain uses Hostinger nameservers.',
      ],
    },
  },
  fasthosts: {
    navigation: [
      'Sign in to Fasthosts, open Domains, select your domain, and choose Configure Advanced DNS (the DNS zone).',
      'Add a record, choose the type, and fill in hostname, value and TTL.',
    ],
    gotchas: {
      all: [
        'Enter only the relative hostname for subdomains. The domain is appended automatically.',
      ],
    },
  },
  shopify: {
    navigation: [
      'Sign in to Shopify admin, open Settings > Domains, select your Shopify-managed domain, and edit its DNS settings (the DNS zone).',
      'Add a custom record, choose the type, and fill in name and value.',
    ],
    gotchas: {
      all: [
        'This only works if DNS is managed by Shopify. If your nameservers point elsewhere, change the records at that provider instead.',
      ],
    },
  },
  azure: {
    navigation: [
      'Open the Azure portal, go to DNS zones, and select the zone for your domain (the DNS zone).',
      'Add a record set, choose the type, and fill in name, value and TTL.',
    ],
    gotchas: {
      all: [
        'Use "@" as the name for the root domain and enter only the relative name for subdomains. For TXT records, Azure splits long values into several strings of up to 255 characters.',
      ],
      SPF: [
        'Add the SPF value to the existing TXT record set at "@" rather than creating a second SPF record.',
      ],
    },
  },
  generic: {
    navigation: [
      "Log in to the provider that hosts your DNS (the company your domain's nameservers point to, which may differ from where you bought the domain) and open the DNS zone for your domain.",
      'Add a record with the type, name/host, value and TTL shown above.',
    ],
    gotchas: {
      all: [
        'Many providers append your domain to the name automatically. If so, enter only the relative part (for example "_dmarc" instead of "_dmarc.yourdomain.com").',
      ],
    },
  },
};

const COMMON_CHECK_NOTES: Record<string, string[]> = {
  SPF: [
    'You must have exactly one SPF record (a TXT record starting with v=spf1) for the domain. Edit the existing one rather than adding another.',
  ],
  DMARC: ['The DMARC record is a TXT record at the name "_dmarc".'],
  DKIM: [
    'Publish the exact selector and key (or CNAME) your email service gives you, and then enable DKIM signing in that service.',
  ],
};

/** Name relative to the domain, as most DNS panels expect it. */
export function relativeRecordName(
  host: string | null | undefined,
  domain: string,
): string {
  if (!host) return '@';
  const h = host.toLowerCase().replace(/\.$/, '');
  const d = domain.toLowerCase();
  if (h === d) return '@';
  if (h.endsWith(`.${d}`)) return h.slice(0, -(d.length + 1));
  return host;
}

export function getProviderLabel(id: DnsProviderId): string {
  return labelFor(id);
}

/**
 * Ordered, provider-specific steps for adding or editing one record.
 * Never claims exact UI labels; the front-end adds a "labels can differ" note.
 */
export function buildProviderInstructions(
  providerId: DnsProviderId,
  ctx: ProviderInstructionContext,
): string[] {
  const guide = GUIDES[providerId] ?? GUIDES.generic;
  const type = ctx.recordType ?? 'TXT';
  const name = relativeRecordName(ctx.host, ctx.domain);
  const steps = [...guide.navigation];
  steps.push(
    `Enter type ${type}, name "${name}" (relative to ${ctx.domain}), and paste the value exactly as shown. Keep the TTL at the default unless told otherwise.`,
  );
  const checkKey = ctx.checkType as keyof ProviderGuide['gotchas'];
  steps.push(...(COMMON_CHECK_NOTES[ctx.checkType] ?? []));
  steps.push(...(guide.gotchas.all ?? []));
  steps.push(...(guide.gotchas[checkKey] ?? []));
  steps.push(
    'Save the record, wait for DNS to propagate (usually minutes, sometimes longer depending on TTL), then re-scan to verify.',
  );
  return steps;
}

/**
 * Steps for adding the domain-ownership TXT record. Unlike
 * `buildProviderInstructions` (written for scan fixes, which end with "re-scan"),
 * these end by sending the user back to the "Check now" button.
 */
export function buildVerificationInstructions(
  providerId: DnsProviderId,
  ctx: { host: string; domain: string; replaceExisting?: boolean },
): string[] {
  const guide = GUIDES[providerId] ?? GUIDES.generic;
  const name = relativeRecordName(ctx.host, ctx.domain);
  return [
    ...guide.navigation,
    ctx.replaceExisting
      ? `You already have a TXT record named "${name}". Edit that one instead of adding a second, because a domain can only have one. Replace its value with the one shown.`
      : `Enter type TXT, name "${name}" (relative to ${ctx.domain}), and paste the value exactly as shown. Keep the TTL at the default.`,
    ...(guide.gotchas.all ?? []),
    'Save the record, then come back here and press "Check now". It usually shows up within minutes, but can take a few hours.',
  ];
}
