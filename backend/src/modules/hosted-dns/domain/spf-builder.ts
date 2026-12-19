import { isIP } from 'node:net';
import { DnsResolver } from '../../../infrastructure/dns/dns-resolver.interface';

/** RFC 7208 §4.6.4: at most 10 DNS-querying terms per SPF evaluation. */
export const SPF_LOOKUP_LIMIT = 10;
/** Customer's own record is `redirect=<hosted>` which itself costs one lookup. */
export const HOSTED_SPF_OWN_BUDGET = SPF_LOOKUP_LIMIT - 1;
export const MAX_SPF_LENGTH = 1500;
export const MAX_IP_RANGES = 50;

/** Known sending services. Customers pick a key; they never supply an include. */
export const SPF_SERVICES: Record<string, { label: string; include: string }> =
  {
    google: { label: 'Google Workspace', include: '_spf.google.com' },
    microsoft365: {
      label: 'Microsoft 365',
      include: 'spf.protection.outlook.com',
    },
    sendgrid: { label: 'SendGrid', include: 'sendgrid.net' },
    mailchimp: { label: 'Mailchimp', include: 'servers.mcsv.net' },
    amazonses: { label: 'Amazon SES', include: 'amazonses.com' },
    mailgun: { label: 'Mailgun', include: 'mailgun.org' },
    postmark: { label: 'Postmark', include: 'spf.mtasv.net' },
    zoho: { label: 'Zoho Mail', include: 'zoho.com' },
    shopify: { label: 'Shopify', include: 'shops.shopify.com' },
    // Verified against vendor docs (Dec 2026). Klaviyo needs no root SPF
    // include (its CNAME/NS records handle SPF) and HubSpot's include is
    // per-account (`<HubID>.spf##.hubspotemail.net`), so neither is listed.
    brevo: { label: 'Brevo', include: 'spf.brevo.com' },
    zendesk: { label: 'Zendesk', include: 'mail.zendesk.com' },
  };

export class SpfError extends Error {
  constructor(
    public readonly code:
      | 'OVER_LIMIT'
      | 'TOO_LONG'
      | 'INVALID_RANGE'
      | 'UNKNOWN_SERVICE'
      | 'UNVERIFIABLE'
      | 'LOOP',
    message: string,
  ) {
    super(message);
    this.name = 'SpfError';
  }
}

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, p) => acc * 256 + Number(p), 0);
}

function isReservedV4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  const inRange = (base: string, bits: number) => {
    const size = 2 ** (32 - bits);
    const start = ipv4ToInt(base);
    return n >= start && n < start + size;
  };
  return (
    inRange('0.0.0.0', 8) ||
    inRange('10.0.0.0', 8) ||
    inRange('100.64.0.0', 10) ||
    inRange('127.0.0.0', 8) ||
    inRange('169.254.0.0', 16) ||
    inRange('172.16.0.0', 12) ||
    inRange('192.168.0.0', 16) ||
    inRange('224.0.0.0', 3)
  );
}

/** Validates a CIDR/IP and returns the SPF mechanism (`ip4:`/`ip6:`). */
export function ipRangeToMechanism(raw: string): string {
  const value = raw.trim();
  const [addr, prefixText, ...rest] = value.split('/');
  const version = isIP(addr ?? '');
  if (!version || rest.length > 0) {
    throw new SpfError(
      'INVALID_RANGE',
      `"${value}" is not a valid IP address or CIDR range.`,
    );
  }
  let prefix: number | null = null;
  if (prefixText !== undefined) {
    if (!/^\d{1,3}$/.test(prefixText)) {
      throw new SpfError(
        'INVALID_RANGE',
        `"${value}" has an invalid prefix length.`,
      );
    }
    prefix = Number(prefixText);
  }
  if (version === 4) {
    if (prefix !== null && (prefix < 16 || prefix > 32)) {
      throw new SpfError(
        'INVALID_RANGE',
        `"${value}": IPv4 prefix must be between /16 and /32.`,
      );
    }
    if (isReservedV4(addr)) {
      throw new SpfError(
        'INVALID_RANGE',
        `"${value}" is a private or reserved address.`,
      );
    }
  } else {
    const lower = addr.toLowerCase();
    if (prefix !== null && (prefix < 48 || prefix > 128)) {
      throw new SpfError(
        'INVALID_RANGE',
        `"${value}": IPv6 prefix must be between /48 and /128.`,
      );
    }
    if (
      lower === '::1' ||
      lower === '::' ||
      /^(fc|fd|fe[89ab])/.test(lower) ||
      lower.startsWith('ff')
    ) {
      throw new SpfError(
        'INVALID_RANGE',
        `"${value}" is a private or reserved address.`,
      );
    }
  }
  return `${version === 4 ? 'ip4' : 'ip6'}:${addr}${prefix !== null ? `/${prefix}` : ''}`;
}

function txtJoin(records: string[][]): string[] {
  return records.map((r) => r.join(''));
}

function spfTerms(record: string): string[] {
  return record.trim().split(/\s+/).slice(1);
}

/**
 * Counts DNS-querying terms in an SPF record, following include/redirect
 * recursively through live DNS. Unverifiable includes throw: we never claim a
 * record is within the limit unless we actually checked it.
 */
export async function countSpfLookups(
  resolver: DnsResolver,
  record: string,
  depth = 0,
  seen: Set<string> = new Set(),
): Promise<number> {
  if (depth > SPF_LOOKUP_LIMIT) {
    throw new SpfError('OVER_LIMIT', 'SPF include chain is too deep.');
  }
  let total = 0;
  for (const rawTerm of spfTerms(record)) {
    const term = rawTerm.replace(/^[+\-~?]/, '').toLowerCase();
    const [name, arg] = term.split(/[:=]/, 2) as [string, string | undefined];
    if (name === 'include' || name === 'redirect') {
      if (!arg) continue;
      if (seen.has(arg))
        throw new SpfError('LOOP', `SPF include loop at ${arg}.`);
      total += 1;
      let txt: string[][];
      try {
        txt = await resolver.resolveTxt(arg);
      } catch {
        throw new SpfError(
          'UNVERIFIABLE',
          `Could not read the SPF record at ${arg}.`,
        );
      }
      const child = txtJoin(txt).find((t) => /^v=spf1(\s|$)/i.test(t));
      if (!child) {
        throw new SpfError('UNVERIFIABLE', `${arg} has no SPF record.`);
      }
      total += await countSpfLookups(
        resolver,
        child,
        depth + 1,
        new Set(seen).add(arg),
      );
    } else if (
      name === 'a' ||
      name === 'mx' ||
      name === 'ptr' ||
      name === 'exists'
    ) {
      total += 1;
    }
  }
  return total;
}

/** Collects ip4/ip6 mechanisms behind an include (zero-lookup flattening). */
async function flattenToIps(
  resolver: DnsResolver,
  host: string,
  depth = 0,
  seen: Set<string> = new Set(),
  out: Set<string> = new Set(),
): Promise<Set<string>> {
  if (depth > SPF_LOOKUP_LIMIT || seen.has(host)) return out;
  seen.add(host);
  let txt: string[][];
  try {
    txt = await resolver.resolveTxt(host);
  } catch {
    throw new SpfError(
      'UNVERIFIABLE',
      `Could not read the SPF record at ${host}.`,
    );
  }
  const record = txtJoin(txt).find((t) => /^v=spf1(\s|$)/i.test(t));
  if (!record) throw new SpfError('UNVERIFIABLE', `${host} has no SPF record.`);
  for (const rawTerm of spfTerms(record)) {
    if (/^[-~?]/.test(rawTerm)) continue; // only authorising terms
    const term = rawTerm.replace(/^\+/, '');
    const lower = term.toLowerCase();
    if (lower.startsWith('ip4:') || lower.startsWith('ip6:')) {
      out.add(term);
    } else if (lower.startsWith('include:') || lower.startsWith('redirect=')) {
      await flattenToIps(
        resolver,
        term.split(/[:=]/)[1] ?? '',
        depth + 1,
        seen,
        out,
      );
    } else if (
      lower === 'a' ||
      lower.startsWith('a:') ||
      lower === 'mx' ||
      lower.startsWith('mx:')
    ) {
      const target = lower.includes(':')
        ? lower.split(':')[1].split('/')[0]
        : host;
      const hosts = lower.startsWith('mx')
        ? (await resolver.resolveMx(target).catch(() => [])).map(
            (m) => m.exchange,
          )
        : [target];
      for (const h of hosts.slice(0, 10)) {
        for (const ip of await resolver.resolveA(h).catch(() => []))
          out.add(`ip4:${ip}`);
        for (const ip of await resolver.resolveAaaa(h).catch(() => []))
          out.add(`ip6:${ip}`);
      }
    }
  }
  return out;
}

export interface HostedSpfInput {
  services: string[];
  ipRanges: string[];
  /** Include targets of linked hosted SPF records plus their own lookup cost. */
  linked: Array<{ host: string; ownLookups: number }>;
}

export interface BuiltSpf {
  value: string;
  /** Lookups when a customer uses `redirect=` to this record (own + 1). */
  lookupCount: number;
  flattened: boolean;
}

export async function buildHostedSpf(
  resolver: DnsResolver,
  input: HostedSpfInput,
): Promise<BuiltSpf> {
  const ranges = [...new Set(input.ipRanges.map(ipRangeToMechanism))];
  if (ranges.length > MAX_IP_RANGES) {
    throw new SpfError(
      'INVALID_RANGE',
      `At most ${MAX_IP_RANGES} IP ranges are allowed.`,
    );
  }
  const services = [...new Set(input.services)];
  for (const key of services) {
    if (!SPF_SERVICES[key]) {
      throw new SpfError(
        'UNKNOWN_SERVICE',
        `Unknown sending service "${key}".`,
      );
    }
  }

  const linkedTerms = input.linked.map((l) => `include:${l.host}`);
  // Linked hosted records are served by us (not yet resolvable via public DNS
  // when saving), so their cost comes from their stored count instead.
  const linkedCost = input.linked.reduce((sum, l) => sum + 1 + l.ownLookups, 0);

  const assemble = (serviceTerms: string[], withLinked: boolean) =>
    [
      'v=spf1',
      ...ranges,
      ...serviceTerms,
      ...(withLinked ? linkedTerms : []),
      '~all',
    ].join(' ');

  // First try plain includes (always current at the provider).
  const includeTerms = services.map(
    (s) => `include:${SPF_SERVICES[s].include}`,
  );
  let value = assemble(includeTerms, true);
  let own =
    (await countSpfLookups(resolver, assemble(includeTerms, false))) +
    linkedCost;
  let flattened = false;
  if (own > HOSTED_SPF_OWN_BUDGET) {
    const ips = new Set<string>();
    for (const key of services) {
      await flattenToIps(
        resolver,
        SPF_SERVICES[key].include,
        0,
        new Set(),
        ips,
      );
    }
    value = assemble([...ips].sort(), true);
    own = linkedCost;
    flattened = true;
  }
  if (own > HOSTED_SPF_OWN_BUDGET) {
    throw new SpfError(
      'OVER_LIMIT',
      `This SPF record needs ${own + 1} DNS lookups; the limit is ${SPF_LOOKUP_LIMIT}. Remove a service or linked record.`,
    );
  }
  if (value.length > MAX_SPF_LENGTH) {
    throw new SpfError(
      'TOO_LONG',
      'The resulting SPF record is too long. Remove services or IP ranges.',
    );
  }
  return { value, lookupCount: own + 1, flattened };
}
