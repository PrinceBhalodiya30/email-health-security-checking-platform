import { isIP } from 'node:net';

/** RFC 7208 §4.6.4 limit on DNS-querying SPF terms. */
const SPF_LOOKUP_LIMIT = 10;

/**
 * Pure DNS-record generators for SPF, DMARC, MTA-STS and TLS-RPT. They only
 * build text from validated input; they never publish anything and never touch
 * DNS. Every generated value is a single copyable string.
 */

export class RecordGeneratorInputError extends Error {
  constructor(public readonly problems: string[]) {
    super(problems.join(' '));
    this.name = 'RecordGeneratorInputError';
  }
}

export interface GeneratedDnsRecord {
  recordType: 'TXT';
  /** Host/name field as most DNS panels expect it (relative to the domain). */
  host: string;
  /** Fully qualified record name when a domain was supplied. */
  fqdn: string | null;
  /** The exact value to paste. */
  value: string;
  ttl: number;
  /** Strings to publish when the value exceeds 255 bytes (DNS limit per string). */
  txtChunks: string[];
  warnings: string[];
  notes: string[];
}

export interface GeneratedHostedFile {
  url: string;
  contentType: string;
  content: string;
}

const HOSTNAME_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/i;
/** SPF include targets legitimately use underscore labels (e.g. _spf.google.com). */
const SPF_TARGET_LABEL = /^(?!-)[a-z0-9_-]{1,63}(?<!-)$/i;
const EMAIL_PATTERN = /^[a-z0-9._%+-]{1,64}@([a-z0-9-]+\.)+[a-z]{2,63}$/i;

export function isValidHostname(
  value: string,
  allowWildcard = false,
  allowUnderscore = false,
): boolean {
  let host = value.trim().toLowerCase().replace(/\.$/, '');
  if (host.length === 0 || host.length > 253) return false;
  if (allowWildcard && host.startsWith('*.')) host = host.slice(2);
  if (isIP(host) !== 0) return false;
  const labels = host.split('.');
  const pattern = allowUnderscore ? SPF_TARGET_LABEL : HOSTNAME_LABEL;
  return labels.length >= 2 && labels.every((l) => pattern.test(l));
}

export function isValidEmail(value: string): boolean {
  return EMAIL_PATTERN.test(value.trim());
}

function isValidIp4Cidr(value: string): boolean {
  const [addr, prefix, ...rest] = value.split('/');
  if (rest.length > 0 || isIP(addr) !== 4) return false;
  if (prefix === undefined) return true;
  return /^\d{1,2}$/.test(prefix) && Number(prefix) <= 32;
}

function isValidIp6Cidr(value: string): boolean {
  const [addr, prefix, ...rest] = value.split('/');
  if (rest.length > 0 || isIP(addr) !== 6) return false;
  if (prefix === undefined) return true;
  return /^\d{1,3}$/.test(prefix) && Number(prefix) <= 128;
}

function chunkTxt(value: string): string[] {
  const chunks: string[] = [];
  for (let i = 0; i < value.length; i += 255) {
    chunks.push(value.slice(i, i + 255));
  }
  return chunks.length > 0 ? chunks : [''];
}

function build(
  host: string,
  domain: string | null,
  value: string,
  warnings: string[],
  notes: string[],
): GeneratedDnsRecord {
  return {
    recordType: 'TXT',
    host,
    fqdn: domain ? `${host}.${domain}` : null,
    value,
    ttl: 3600,
    txtChunks: chunkTxt(value),
    warnings,
    notes,
  };
}

function cleanDomain(
  raw: string | undefined,
  problems: string[],
): string | null {
  if (raw === undefined || raw.trim() === '') return null;
  const domain = raw.trim().toLowerCase().replace(/\.$/, '');
  if (!isValidHostname(domain)) {
    problems.push(`"${raw}" is not a valid domain name.`);
    return null;
  }
  return domain;
}

function fail(problems: string[]): never {
  throw new RecordGeneratorInputError(problems);
}

/* -------------------------------- SPF -------------------------------- */

export interface SpfGeneratorInput {
  domain?: string;
  includes?: string[];
  ip4?: string[];
  ip6?: string[];
  useMx?: boolean;
  useA?: boolean;
  /** softfail = ~all (recommended while rolling out), fail = -all, neutral = ?all */
  policy?: 'softfail' | 'fail' | 'neutral';
}

export interface GeneratedSpf extends GeneratedDnsRecord {
  /** Lookups visible in the record text itself (nested includes are not followed here). */
  staticLookupCount: number;
}

export function generateSpfRecord(input: SpfGeneratorInput): GeneratedSpf {
  const problems: string[] = [];
  const domain = cleanDomain(input.domain, problems);
  const includes = [
    ...new Set(
      (input.includes ?? [])
        .map((v) => v.trim().toLowerCase().replace(/\.$/, ''))
        .filter(Boolean),
    ),
  ];
  const ip4 = [
    ...new Set((input.ip4 ?? []).map((v) => v.trim()).filter(Boolean)),
  ];
  const ip6 = [
    ...new Set((input.ip6 ?? []).map((v) => v.trim()).filter(Boolean)),
  ];

  for (const inc of includes) {
    if (!isValidHostname(inc, false, true))
      problems.push(`"${inc}" is not a valid include domain.`);
  }
  for (const ip of ip4) {
    if (!isValidIp4Cidr(ip))
      problems.push(`"${ip}" is not a valid IPv4 address or CIDR range.`);
  }
  for (const ip of ip6) {
    if (!isValidIp6Cidr(ip))
      problems.push(`"${ip}" is not a valid IPv6 address or CIDR range.`);
  }
  if (includes.length > 15)
    problems.push(
      'Too many includes; an SPF record cannot exceed 10 DNS lookups.',
    );
  if (problems.length > 0) fail(problems);

  const policy = input.policy ?? 'softfail';
  const qualifier = policy === 'fail' ? '-' : policy === 'neutral' ? '?' : '~';
  const terms = [
    'v=spf1',
    ...(input.useMx ? ['mx'] : []),
    ...(input.useA ? ['a'] : []),
    ...ip4.map((ip) => `ip4:${ip}`),
    ...ip6.map((ip) => `ip6:${ip}`),
    ...includes.map((inc) => `include:${inc}`),
    `${qualifier}all`,
  ];
  const value = terms.join(' ');
  const staticLookupCount =
    includes.length + (input.useMx ? 1 : 0) + (input.useA ? 1 : 0);

  const warnings: string[] = [];
  if (staticLookupCount > 10) {
    warnings.push(
      `This record already has ${staticLookupCount} DNS lookups, over the limit of 10 (RFC 7208). Receivers will return a permanent error and SPF will fail. Remove includes or use ip4/ip6 ranges.`,
    );
  } else if (staticLookupCount >= 8) {
    warnings.push(
      `This record uses ${staticLookupCount} of 10 allowed DNS lookups before nested includes are counted. Run the lookup counter to include nested lookups.`,
    );
  }
  if (value.length > 450) {
    warnings.push(
      'This record is long. Keep SPF under about 450 characters so it fits in a single DNS response.',
    );
  }
  if (policy === 'neutral') {
    warnings.push(
      '?all gives receivers no instruction; use ~all or -all once all your senders are listed.',
    );
  }
  if (
    includes.length === 0 &&
    ip4.length === 0 &&
    ip6.length === 0 &&
    !input.useMx &&
    !input.useA
  ) {
    warnings.push(
      'No senders are listed, so this record authorises nobody. Add each service that sends email as your domain.',
    );
  }
  const notes = [
    'A domain must publish exactly one SPF record. If one already exists, merge these entries into it instead of adding a second TXT record.',
    'Publish at the root of the domain (host @).',
  ];
  return { ...build('@', domain, value, warnings, notes), staticLookupCount };
}

/* ------------------------------- DMARC ------------------------------- */

export interface DmarcGeneratorInput {
  domain?: string;
  policy: 'none' | 'quarantine' | 'reject';
  subdomainPolicy?: 'none' | 'quarantine' | 'reject';
  rua?: string[];
  ruf?: string[];
  pct?: number;
  adkim?: 'r' | 's';
  aspf?: 'r' | 's';
}

export function generateDmarcRecord(
  input: DmarcGeneratorInput,
): GeneratedDnsRecord {
  const problems: string[] = [];
  const domain = cleanDomain(input.domain, problems);
  const policies = ['none', 'quarantine', 'reject'];
  if (!policies.includes(input.policy))
    problems.push('Policy must be none, quarantine or reject.');
  if (input.subdomainPolicy && !policies.includes(input.subdomainPolicy)) {
    problems.push('Subdomain policy must be none, quarantine or reject.');
  }
  const rua = [
    ...new Set(
      (input.rua ?? []).map((v) => v.trim().toLowerCase()).filter(Boolean),
    ),
  ];
  const ruf = [
    ...new Set(
      (input.ruf ?? []).map((v) => v.trim().toLowerCase()).filter(Boolean),
    ),
  ];
  for (const address of [...rua, ...ruf]) {
    if (!isValidEmail(address))
      problems.push(`"${address}" is not a valid email address.`);
  }
  if (rua.length > 5 || ruf.length > 5)
    problems.push('Use at most 5 reporting addresses.');
  if (
    input.pct !== undefined &&
    (!Number.isInteger(input.pct) || input.pct < 0 || input.pct > 100)
  ) {
    problems.push('pct must be a whole number from 0 to 100.');
  }
  if (problems.length > 0) fail(problems);

  const parts = ['v=DMARC1', `p=${input.policy}`];
  if (input.subdomainPolicy) parts.push(`sp=${input.subdomainPolicy}`);
  if (rua.length > 0)
    parts.push(`rua=${rua.map((a) => `mailto:${a}`).join(',')}`);
  if (ruf.length > 0)
    parts.push(`ruf=${ruf.map((a) => `mailto:${a}`).join(',')}`);
  if (input.pct !== undefined && input.pct !== 100)
    parts.push(`pct=${input.pct}`);
  if (input.adkim === 's') parts.push('adkim=s');
  if (input.aspf === 's') parts.push('aspf=s');
  const value = parts.join('; ');

  const warnings: string[] = [];
  const notes = [
    'Publish at host _dmarc as a TXT record. A domain must have only one DMARC record.',
  ];
  if (input.policy === 'none') {
    warnings.push(
      'p=none only monitors. It does not block spoofed email; move to quarantine and then reject once reports show all legitimate senders pass.',
    );
  }
  if (rua.length === 0) {
    warnings.push(
      'No reporting address (rua) is set, so you will not receive reports about who sends as your domain.',
    );
  }
  if (input.pct !== undefined && input.pct < 100 && input.policy === 'none') {
    warnings.push('pct has no effect while p=none.');
  }
  if (input.policy !== 'none' && input.pct === undefined) {
    notes.push(
      'Tip: start enforcement with a low pct (for example 10) and raise it as reports stay clean.',
    );
  }
  if (domain) {
    const external = [...rua, ...ruf]
      .map((address) => address.split('@')[1])
      .filter(
        (reportDomain) =>
          reportDomain !== domain && !reportDomain.endsWith(`.${domain}`),
      );
    for (const reportDomain of [...new Set(external)]) {
      notes.push(
        `Reports go to another domain (${reportDomain}). That domain must publish a TXT record at ${domain}._report._dmarc.${reportDomain} with the value v=DMARC1 to accept them.`,
      );
    }
  }
  return build('_dmarc', domain, value, warnings, notes);
}

/* ------------------------------ MTA-STS ------------------------------ */

export interface MtaStsGeneratorInput {
  domain: string;
  mode: 'testing' | 'enforce' | 'none';
  mx?: string[];
  maxAgeSeconds?: number;
  /** Policy id; a UTC timestamp is generated when omitted. */
  id?: string;
}

export interface GeneratedMtaSts {
  dnsRecord: GeneratedDnsRecord;
  policyFile: GeneratedHostedFile;
}

export function generateMtaSts(
  input: MtaStsGeneratorInput,
  now: () => Date = () => new Date(),
): GeneratedMtaSts {
  const problems: string[] = [];
  const domain = cleanDomain(input.domain, problems);
  if (!domain) problems.push('A domain is required for MTA-STS.');
  if (!['testing', 'enforce', 'none'].includes(input.mode)) {
    problems.push('Mode must be testing, enforce or none.');
  }
  const mx = [
    ...new Set(
      (input.mx ?? [])
        .map((v) => v.trim().toLowerCase().replace(/\.$/, ''))
        .filter(Boolean),
    ),
  ];
  for (const host of mx) {
    if (!isValidHostname(host, true))
      problems.push(`"${host}" is not a valid mail server hostname.`);
  }
  if (input.mode !== 'none' && mx.length === 0) {
    problems.push(
      'List at least one mail server (the hostnames from your MX records).',
    );
  }
  const defaultMaxAge = input.mode === 'enforce' ? 604_800 : 86_400;
  const maxAge = input.maxAgeSeconds ?? defaultMaxAge;
  if (!Number.isInteger(maxAge) || maxAge < 86_400 || maxAge > 31_557_600) {
    problems.push(
      'max_age must be between 86400 (1 day) and 31557600 (1 year) seconds.',
    );
  }
  const id = input.id ?? formatUtcStamp(now());
  if (!/^[A-Za-z0-9]{1,32}$/.test(id)) {
    problems.push('The policy id must be 1-32 letters or digits.');
  }
  if (problems.length > 0 || !domain) fail(problems);

  const warnings: string[] = [];
  const notes = [
    'Publish the policy file first, then the DNS record. Change the id every time you change the policy file.',
    `The policy must be served over HTTPS with a valid certificate at mta-sts.${domain} (point an A or CNAME record for mta-sts at your web host).`,
  ];
  if (input.mode === 'testing') {
    warnings.push(
      'testing mode only reports problems (via TLS-RPT). Switch to enforce after reports look clean.',
    );
  }
  if (input.mode === 'enforce') {
    warnings.push(
      'In enforce mode, senders will not deliver to servers that fail TLS or are not listed. Make sure every MX host is listed and has a valid certificate.',
    );
  }
  const dnsRecord = build(
    '_mta-sts',
    domain,
    `v=STSv1; id=${id}`,
    warnings,
    notes,
  );
  const lines = [
    'version: STSv1',
    `mode: ${input.mode}`,
    ...mx.map((host) => `mx: ${host}`),
    `max_age: ${maxAge}`,
  ];
  return {
    dnsRecord,
    policyFile: {
      url: `https://mta-sts.${domain}/.well-known/mta-sts.txt`,
      contentType: 'text/plain',
      content: `${lines.join('\r\n')}\r\n`,
    },
  };
}

function formatUtcStamp(date: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}`;
}

/* ------------------------------ TLS-RPT ------------------------------ */

export interface TlsRptGeneratorInput {
  domain?: string;
  /** mailto addresses (plain emails) or https:// endpoints. */
  rua: string[];
}

export function generateTlsRptRecord(
  input: TlsRptGeneratorInput,
): GeneratedDnsRecord {
  const problems: string[] = [];
  const domain = cleanDomain(input.domain, problems);
  const targets = [
    ...new Set((input.rua ?? []).map((v) => v.trim()).filter(Boolean)),
  ];
  if (targets.length === 0)
    problems.push('Provide at least one reporting address or HTTPS endpoint.');
  if (targets.length > 5)
    problems.push('Use at most 5 reporting destinations.');
  const rendered: string[] = [];
  for (const target of targets) {
    const lower = target.toLowerCase();
    if (lower.startsWith('https://')) {
      try {
        const url = new URL(target);
        if (url.protocol !== 'https:' || !isValidHostname(url.hostname))
          throw new Error('bad');
        if (
          target.includes(',') ||
          target.includes(' ') ||
          target.includes(';')
        )
          throw new Error('bad');
        rendered.push(target);
      } catch {
        problems.push(`"${target}" is not a valid HTTPS endpoint.`);
      }
    } else {
      const email = lower.startsWith('mailto:') ? lower.slice(7) : lower;
      if (isValidEmail(email)) rendered.push(`mailto:${email}`);
      else
        problems.push(
          `"${target}" is not a valid email address or HTTPS endpoint.`,
        );
    }
  }
  if (problems.length > 0) fail(problems);
  const value = `v=TLSRPTv1; rua=${rendered.join(',')}`;
  return build(
    '_smtp._tls',
    domain,
    value,
    [],
    [
      'Publish at host _smtp._tls as a TXT record. TLS-RPT reports are most useful together with MTA-STS.',
    ],
  );
}

/* --------------- fixes derived from an existing published record --------------- */

/**
 * Merges several v=spf1 records into one without dropping any authorised
 * sender. The final qualifier is -all only if every source record used -all;
 * +all, ?all and a missing all are never carried over.
 */
export function mergeSpfRecords(records: string[]): string | null {
  // A redirect= modifier is only evaluated when there is no all term, so it
  // cannot be combined with other records without changing its meaning.
  if (records.some(hasSpfRedirect)) return null;
  const mechanisms: string[] = [];
  let allStrict = true;
  for (const record of records) {
    let sawAll = false;
    for (const token of record.trim().split(/\s+/).slice(1)) {
      if (/^[+\-~?]?all$/i.test(token)) {
        sawAll = true;
        if (token.toLowerCase() !== '-all') allStrict = false;
        continue;
      }
      if (!mechanisms.includes(token)) mechanisms.push(token);
    }
    if (!sawAll) allStrict = false;
  }
  // The merged record must still fit the 10-lookup limit. Only the terms
  // written directly in the record are visible here (nested includes are not
  // resolved), so this is a lower bound; exceeding it means no safe value.
  if (countDirectSpfLookups(mechanisms) > SPF_LOOKUP_LIMIT) return null;
  return ['v=spf1', ...mechanisms, allStrict ? '-all' : '~all'].join(' ');
}

function hasSpfRedirect(record: string): boolean {
  return record
    .trim()
    .split(/\s+/)
    .slice(1)
    .some((t) => /^redirect=/i.test(t));
}

function countDirectSpfLookups(terms: string[]): number {
  return terms.filter((t) =>
    /^[+\-~?]?(include:|a(?::|\/|$)|mx(?::|\/|$)|ptr(?::|$)|exists:|redirect=)/i.test(
      t,
    ),
  ).length;
}

/**
 * The exact SPF value to publish, derived from what is already published so
 * that valid senders are preserved. Returns null when no safe automatic value
 * exists (for example the record only needs fewer DNS lookups).
 */
export function proposeSpfFix(
  existingRecords: string[],
  knownSenders: string[],
): string | null {
  const existing = existingRecords.filter((r) =>
    /^v=spf1(\s|$)/i.test(r.trim()),
  );
  if (existing.length === 0) {
    return knownSenders.length > 0 && knownSenders.length <= 8
      ? `v=spf1 ${knownSenders.map((s) => `include:${s}`).join(' ')} ~all`
      : null;
  }
  if (existing.length > 1) return mergeSpfRecords(existing);
  const record = existing[0].trim();
  // redirect= supplies the policy from another domain; appending an all term
  // would make receivers ignore it, so there is nothing safe to propose.
  if (hasSpfRedirect(record) && !/\s[+\-~?]?all$/i.test(record)) return null;
  if (/\s[+\-~?]?all$/i.test(record)) {
    const fixed = record.replace(/\s[+?]?all$/i, ' ~all');
    return fixed === record ? null : fixed;
  }
  return `${record} ~all`;
}

const DMARC_KEPT_TAGS = ['rua', 'ruf', 'sp', 'pct', 'adkim', 'aspf', 'fo'];

/**
 * The exact DMARC value to publish. A record that already enforces
 * (quarantine/reject) is never downgraded, and a p=none record is never
 * upgraded automatically: null means "keep it as is".
 */
export function proposeDmarcFix(
  observedValue: string | null,
  tags: Record<string, unknown> | null,
): string | null {
  const policy =
    typeof tags?.p === 'string' ? tags.p.trim().toLowerCase() : null;
  if (policy === 'quarantine' || policy === 'reject') {
    // An enforcing policy applied to only part of the mail (pct < 100) still
    // needs a fix: raise pct to 100 and keep every other tag untouched.
    const pct =
      typeof tags?.pct === 'string' && /^\d{1,3}$/.test(tags.pct.trim())
        ? Number(tags.pct.trim())
        : 100;
    if (pct < 100 && observedValue) {
      return observedValue
        .replace(/(^|;)\s*pct\s*=\s*\d+/i, '$1 pct=100')
        .replace(/^\s+/, '')
        .replace(/;\s+pct=/i, '; pct=');
    }
    return null;
  }
  if (policy === 'none' && observedValue) {
    // Never hand out a ready-to-paste p=quarantine: enforcement must follow a
    // review of aggregate reports, so a monitoring record is left as is.
    return null;
  }
  const kept = DMARC_KEPT_TAGS.filter(
    (key) => typeof tags?.[key] === 'string' && String(tags[key]).trim() !== '',
  ).map((key) => `${key}=${String(tags?.[key]).trim()}`);
  return ['v=DMARC1', 'p=none', ...kept].join('; ');
}
