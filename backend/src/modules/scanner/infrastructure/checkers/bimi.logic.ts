import { X509Certificate } from 'node:crypto';

/**
 * Pure BIMI analysis helpers (no I/O). BIMI is INFORMATIONAL: nothing here
 * feeds scoring. Every sub-check states exactly what was and was not verified.
 */

export type BimiSubStatus = 'PASS' | 'WARNING' | 'FAIL' | 'NOT_ASSESSED';

export interface BimiSubCheck {
  id:
    | 'record'
    | 'logo_access'
    | 'logo_format'
    | 'certificate_present'
    | 'certificate_validity'
    | 'certificate_trust'
    | 'dmarc'
    | 'logo_certificate_match';
  label: string;
  status: BimiSubStatus;
  detail: string;
}

export const LOGO_MAX_BYTES = 32 * 1024;
export const BIMI_EKU_OID = '1.3.6.1.5.5.7.3.31';
/** DER encoding of OID 1.3.6.1.5.5.7.1.12 (id-pe-logotype). */
const LOGOTYPE_OID_DER = Buffer.from('06082b0601050507010c', 'hex');
const CERT_EXPIRY_WARN_DAYS = 30;

// ------------------------------------------------------------------ record

export interface ParsedBimiRecord {
  raw: string;
  version: string | null;
  logoUrl: string | null;
  /** `l=` present but empty: the domain declines BIMI. */
  declined: boolean;
  authorityUrl: string | null;
  problems: string[];
}

export function parseBimiTags(raw: string): Record<string, string> {
  const tags: Record<string, string> = {};
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    if (key && !(key in tags)) tags[key] = part.slice(eq + 1).trim();
  }
  return tags;
}

function httpsUrlOrNull(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
}

export function parseBimiRecord(raw: string): ParsedBimiRecord {
  const trimmed = raw.trim();
  const tags = parseBimiTags(trimmed);
  const problems: string[] = [];
  const version = tags.v ?? null;
  if (!/^v\s*=\s*BIMI1\s*(;|$)/i.test(trimmed)) {
    problems.push('The record must start with v=BIMI1.');
  }
  const hasL = 'l' in tags;
  const declined = hasL && tags.l === '';
  let logoUrl: string | null = null;
  if (!hasL) {
    problems.push('The l= tag (logo URL) is missing.');
  } else if (!declined) {
    logoUrl = httpsUrlOrNull(tags.l);
    if (!logoUrl)
      problems.push('The l= logo URL must be a valid https:// URL.');
  }
  let authorityUrl: string | null = null;
  if ('a' in tags && tags.a !== '') {
    authorityUrl = httpsUrlOrNull(tags.a);
    if (!authorityUrl)
      problems.push('The a= certificate URL must be a valid https:// URL.');
  }
  return { raw: trimmed, version, logoUrl, declined, authorityUrl, problems };
}

export function isBimiRecord(txt: string): boolean {
  return /^\s*v\s*=\s*BIMI1\s*(;|$)/i.test(txt);
}

// -------------------------------------------------------------------- logo

export interface LogoFormatAnalysis {
  status: BimiSubStatus;
  issues: string[];
  detail: string;
}

const FORBIDDEN: Array<[RegExp, string]> = [
  [/<\s*script\b/i, 'contains a <script> element'],
  [/<\s*image\b/i, 'embeds a raster/external <image>'],
  [/<\s*foreignObject\b/i, 'contains <foreignObject>'],
  [
    /<\s*(animate|animateTransform|animateMotion|set)\b/i,
    'contains animation elements',
  ],
  [/\son[a-z]+\s*=/i, 'contains event-handler attributes'],
  [
    /(?:xlink:)?href\s*=\s*["']\s*(?:https?:)?\/\//i,
    'references an external resource',
  ],
  [/<\s*style\b/i, 'contains a <style> element'],
];

const DISCLAIMER =
  'Basic structural checks only. Full SVG Tiny-PS compliance was NOT validated; confirm with your BIMI provider or a BIMI validator.';

function numbers(value: string | undefined): number[] {
  return (value ?? '')
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isFinite(n));
}

export function analyseLogoSvg(svg: string): LogoFormatAnalysis {
  const stripped = svg
    .replace(/^\uFEFF/, '')
    .replace(/<\?xml[^>]*\?>/i, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<!DOCTYPE[^>]*>/i, '')
    .trim();
  if (!/^<svg[\s>]/i.test(stripped)) {
    return {
      status: 'FAIL',
      issues: ['The file is not an SVG document.'],
      detail: 'The logo file does not look like an SVG image.',
    };
  }
  const fatal = FORBIDDEN.filter(([re]) => re.test(stripped)).map(
    ([, msg]) => `The SVG ${msg}, which SVG Tiny-PS does not allow.`,
  );
  const soft: string[] = [];
  const root = /^<svg\b[^>]*>/i.exec(stripped)?.[0] ?? '';
  if (!/baseProfile\s*=\s*["']tiny-ps["']/i.test(root))
    soft.push('The SVG does not declare baseProfile="tiny-ps".');
  if (!/version\s*=\s*["']1\.2["']/i.test(root))
    soft.push('The SVG does not declare version="1.2".');
  const viewBox = numbers(/viewBox\s*=\s*["']([^"']+)["']/i.exec(root)?.[1]);
  const w = parseFloat(/\swidth\s*=\s*["']([\d.]+)/i.exec(root)?.[1] ?? '');
  const h = parseFloat(/\sheight\s*=\s*["']([\d.]+)/i.exec(root)?.[1] ?? '');
  let square: boolean | null = null;
  if (viewBox.length === 4 && viewBox[2] > 0 && viewBox[3] > 0)
    square = Math.abs(viewBox[2] - viewBox[3]) < 0.01;
  else if (Number.isFinite(w) && Number.isFinite(h))
    square = Math.abs(w - h) < 0.01;
  if (square === false)
    soft.push(
      'The logo is not square; BIMI logos should have a 1:1 aspect ratio.',
    );
  if (square === null)
    soft.push(
      'Could not determine the logo aspect ratio (no usable viewBox or width/height).',
    );

  if (fatal.length > 0) {
    return {
      status: 'FAIL',
      issues: [...fatal, ...soft],
      detail: `${fatal[0]} ${DISCLAIMER}`,
    };
  }
  if (soft.length > 0) {
    return {
      status: 'WARNING',
      issues: soft,
      detail: `${soft[0]} ${DISCLAIMER}`,
    };
  }
  return {
    status: 'PASS',
    issues: [],
    detail: `No structural problems found. ${DISCLAIMER}`,
  };
}

// ------------------------------------------------------------- certificate

export interface CertificateAnalysis {
  parsed: boolean;
  subject: string | null;
  issuer: string | null;
  notBefore: string | null;
  notAfter: string | null;
  daysRemaining: number | null;
  domainMatch: boolean | null;
  hasBimiEku: boolean;
  hasLogotypeExtension: boolean;
  validity: { status: BimiSubStatus; detail: string };
}

const short = (v: string | undefined | null) =>
  v ? v.replace(/\s+/g, ' ').slice(0, 200) : null;

export function extractFirstPem(text: string): string | null {
  const m = /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/.exec(
    text,
  );
  return m ? m[0] : null;
}

export function analyseCertificate(
  pemText: string,
  domain: string,
  organisationalDomain: string | null,
  now: Date = new Date(),
): CertificateAnalysis {
  const empty: CertificateAnalysis = {
    parsed: false,
    subject: null,
    issuer: null,
    notBefore: null,
    notAfter: null,
    daysRemaining: null,
    domainMatch: null,
    hasBimiEku: false,
    hasLogotypeExtension: false,
    validity: {
      status: 'WARNING',
      detail: 'The file at a= does not contain a readable PEM certificate.',
    },
  };
  const pem = extractFirstPem(pemText);
  if (!pem) return empty;
  let cert: X509Certificate;
  try {
    cert = new X509Certificate(pem);
  } catch {
    return {
      ...empty,
      validity: {
        status: 'WARNING',
        detail: 'The certificate could not be parsed.',
      },
    };
  }
  const notBefore = new Date(cert.validFrom);
  const notAfter = new Date(cert.validTo);
  const daysRemaining = Math.floor(
    (notAfter.getTime() - now.getTime()) / 86_400_000,
  );
  const domainMatch = Boolean(
    cert.checkHost(domain) ??
    (organisationalDomain ? cert.checkHost(organisationalDomain) : undefined),
  );
  const ekus: string[] = Array.isArray(cert.keyUsage) ? cert.keyUsage : [];
  const hasBimiEku = ekus.includes(BIMI_EKU_OID);
  const hasLogotypeExtension = cert.raw.includes(LOGOTYPE_OID_DER);

  let validity: CertificateAnalysis['validity'];
  if (Number.isNaN(notAfter.getTime()) || Number.isNaN(notBefore.getTime())) {
    validity = {
      status: 'WARNING',
      detail: 'The certificate validity dates could not be read.',
    };
  } else if (notBefore.getTime() > now.getTime()) {
    validity = {
      status: 'FAIL',
      detail: `The certificate is not valid until ${notBefore.toISOString().slice(0, 10)}.`,
    };
  } else if (daysRemaining < 0) {
    validity = {
      status: 'FAIL',
      detail: `The certificate expired on ${notAfter.toISOString().slice(0, 10)}.`,
    };
  } else {
    const problems: string[] = [];
    if (!domainMatch) problems.push('it does not list this domain');
    if (!hasBimiEku) problems.push('it lacks the BIMI extended key usage');
    if (!hasLogotypeExtension)
      problems.push('it has no embedded logotype extension');
    if (problems.length > 0) {
      validity = {
        status: 'FAIL',
        detail: `The certificate is within its dates but ${problems.join(' and ')}.`,
      };
    } else if (daysRemaining <= CERT_EXPIRY_WARN_DAYS) {
      validity = {
        status: 'WARNING',
        detail: `The certificate expires in ${daysRemaining} day(s) (${notAfter.toISOString().slice(0, 10)}).`,
      };
    } else {
      validity = {
        status: 'PASS',
        detail: `Within its validity dates (${daysRemaining} days left), lists this domain, and carries the BIMI key usage and logotype extension.`,
      };
    }
  }

  return {
    parsed: true,
    subject: short(cert.subject),
    issuer: short(cert.issuer),
    notBefore: notBefore.toISOString(),
    notAfter: notAfter.toISOString(),
    daysRemaining,
    domainMatch,
    hasBimiEku,
    hasLogotypeExtension,
    validity,
  };
}

// ------------------------------------------------------------------- DMARC

export interface DmarcEligibility {
  status: BimiSubStatus;
  detail: string;
  policy: string | null;
  pct: number | null;
}

/**
 * BIMI requires an ENFORCING DMARC policy applied to all mail: p=quarantine or
 * p=reject, pct=100 (or absent), and sp not "none".
 */
export function assessDmarcForBimi(
  dmarcTxt: string | null,
  options: { fromParentDomain: boolean },
): DmarcEligibility {
  if (!dmarcTxt) {
    return {
      status: 'FAIL',
      detail:
        'No DMARC record was found. BIMI requires an enforcing DMARC policy.',
      policy: null,
      pct: null,
    };
  }
  const tags = parseBimiTags(dmarcTxt);
  const p = tags.p?.toLowerCase() ?? null;
  const sp = tags.sp?.toLowerCase() ?? null;
  const pctRaw = tags.pct;
  const pct = pctRaw === undefined ? 100 : Number(pctRaw);
  const effective =
    options.fromParentDomain &&
    sp &&
    ['none', 'quarantine', 'reject'].includes(sp)
      ? sp
      : p;

  if (!effective || !['none', 'quarantine', 'reject'].includes(effective)) {
    return {
      status: 'FAIL',
      detail: 'The DMARC record has no valid p= policy.',
      policy: effective,
      pct: null,
    };
  }
  if (effective === 'none') {
    return {
      status: 'FAIL',
      detail:
        'DMARC is in monitoring mode (p=none). BIMI needs p=quarantine or p=reject.',
      policy: effective,
      pct,
    };
  }
  if (!Number.isFinite(pct) || pct < 100) {
    return {
      status: 'FAIL',
      detail: `DMARC applies to only ${Number.isFinite(pct) ? pct : 'an invalid'}% of mail (pct). BIMI needs pct=100.`,
      policy: effective,
      pct: Number.isFinite(pct) ? pct : null,
    };
  }
  if (sp === 'none') {
    return {
      status: 'FAIL',
      detail:
        'The DMARC subdomain policy is sp=none. BIMI needs subdomains enforced too.',
      policy: effective,
      pct,
    };
  }
  return {
    status: 'PASS',
    detail: `DMARC enforces ${effective} at pct=100, which meets the BIMI policy requirement.`,
    policy: effective,
    pct,
  };
}
