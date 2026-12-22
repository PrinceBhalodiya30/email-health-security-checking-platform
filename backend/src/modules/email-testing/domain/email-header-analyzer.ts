/**
 * Pure email header analyzer (no NestJS, no Prisma).
 * Parses Postmark Header arrays or raw RFC 5322 headers into SPF, DKIM, DMARC,
 * alignment, SpamAssassin (X-Spam-*), TLS hop, domain-match, and hygiene checks.
 */

export type HeaderCheckStatus = 'PASS' | 'WARN' | 'FAIL' | 'INFO';

export interface EmailHeaderPair {
  name: string;
  value: string;
}

export interface EmailHeaderCheck {
  code:
    | 'SPF'
    | 'DKIM'
    | 'DMARC'
    | 'ALIGNMENT'
    | 'DOMAIN_MATCH'
    | 'SPAM'
    | 'TLS'
    | 'REPLY_TO'
    | 'UNSUBSCRIBE';
  title: string;
  status: HeaderCheckStatus;
  summary: string;
  detail: string | null;
}

export interface ReceivedHop {
  raw: string;
  hasTls: boolean;
  ip: string | null;
}

export interface AnalyzedEmailHeaders {
  spfAuth: string | null;
  dkimAuth: string | null;
  dmarcAuth: string | null;
  spfDomain: string | null;
  dkimDomain: string | null;
  dkimSelector: string | null;
  fromAddress: string | null;
  fromDomain: string | null;
  returnPath: string | null;
  returnPathDomain: string | null;
  replyToDomain: string | null;
  sendingIp: string | null;
  spamScore: number | null;
  spamStatus: string | null;
  dmarcAlignment: {
    spfAligned: boolean;
    dkimAligned: boolean;
    dmarcAligned: boolean;
  };
  receivedChain: ReceivedHop[];
  hasListUnsubscribe: boolean;
  checks: EmailHeaderCheck[];
  score: number;
  summary: string;
}

const ANGLE_RE = /<([^<>]+)>/;
const SPF_RE = /\bspf=([a-z]+)/i;
const SPF_MAILFROM_RE = /\bsmtp\.mailfrom=([^;\s>]+)/i;
const SPF_HELO_RE = /\bsmtp\.helo=([^;\s>]+)/i;
const ENVELOPE_FROM_RE = /\benvelope-from="([^"]+)"/i;
const DKIM_RE = /\bdkim=([a-z]+)/i;
const DKIM_D_RE = /\bheader\.d=([a-z0-9.-]+)/i;
const DKIM_S_RE = /\bheader\.s=([a-z0-9._-]+)/i;
const DMARC_RE = /\bdmarc=([a-z]+)/i;
const SIG_D_RE = /(?:^|;)\s*d=([a-z0-9.-]+)/i;
const SIG_S_RE = /(?:^|;)\s*s=([a-z0-9._-]+)/i;
const TLS_HOP_RE = /\b(?:ESMTPS|SMTPS|TLSv?\d|with\s+UTF8SMTPS)/i;
const IPV4_BRACKET_RE = /\[(\d{1,3}(?:\.\d{1,3}){3})\]/;
const FIRST_WORD_RE = /^([a-z]+)/i;
const TRAILING_PUNCT_SET = new Set(['>', ' ', '\t', ';', ',', ')']);

function getAll(headers: EmailHeaderPair[], name: string): string[] {
  const target = name.toLowerCase();
  return headers
    .filter((h) => h.name.toLowerCase() === target)
    .map((h) => h.value.trim())
    .filter(Boolean);
}

function getFirst(headers: EmailHeaderPair[], name: string): string | null {
  return getAll(headers, name)[0] ?? null;
}

function unwrapAngleBrackets(value: string): string {
  const match = ANGLE_RE.exec(value);
  return (match ? match[1] : value).trim();
}

function trimTrailingPunctuation(value: string): string {
  let end = value.length;
  while (end > 0 && TRAILING_PUNCT_SET.has(value[end - 1])) {
    end -= 1;
  }
  return value.slice(0, end);
}

export function extractDomainFromAddress(value: string | null): string | null {
  if (!value) return null;
  const candidate = unwrapAngleBrackets(value);
  const at = candidate.lastIndexOf('@');
  if (at === -1) return null;
  const domain = trimTrailingPunctuation(candidate.slice(at + 1)).toLowerCase();
  return domain.includes('.') ? domain : null;
}

export function extractEmailAddress(value: string | null): string | null {
  if (!value) return null;
  const candidate = unwrapAngleBrackets(value);
  const tokens = candidate.split(/\s+/);
  for (const token of tokens) {
    const cleaned = trimTrailingPunctuation(token).replace(/^["'<(]+/, '');
    const at = cleaned.indexOf('@');
    if (at <= 0) continue;
    const domain = cleaned.slice(at + 1);
    if (domain.includes('.') && !domain.includes('@')) {
      return cleaned.toLowerCase();
    }
  }
  return null;
}

/** Relaxed organizational alignment: exact match or subdomain match. */
export function isDomainAligned(
  fromDomain: string | null,
  authDomain: string | null,
): boolean {
  if (!fromDomain || !authDomain) return false;
  const a = fromDomain.toLowerCase().trim();
  const b = authDomain.toLowerCase().trim();
  return a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`);
}

export function parseRawHeaders(raw: string): EmailHeaderPair[] {
  const unfolded = raw.replace(/\r?\n[ \t]+/g, ' ');
  const lines = unfolded.split(/\r?\n/);
  const pairs: EmailHeaderPair[] = [];
  for (const line of lines) {
    if (!line.trim()) break;
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    pairs.push({
      name: line.slice(0, colon).trim(),
      value: line.slice(colon + 1).trim(),
    });
  }
  return pairs;
}

function parseSpamTests(raw: string | null): Set<string> {
  const set = new Set<string>();
  if (!raw) return set;
  for (const part of raw.split(',')) {
    const cleaned = part.trim().toUpperCase();
    if (cleaned) set.add(cleaned);
  }
  return set;
}

function parseSpamScore(raw: string | null): number | null {
  if (!raw) return null;
  const parsed = Number(raw.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function parseAuthResults(authHeaders: string[]) {
  const joined = authHeaders.join('; ');
  const spfMatch = SPF_RE.exec(joined);
  const spfDomainMatch =
    SPF_MAILFROM_RE.exec(joined) ?? SPF_HELO_RE.exec(joined);
  const dkimMatch = DKIM_RE.exec(joined);
  const dkimDomainMatch = DKIM_D_RE.exec(joined);
  const dkimSelectorMatch = DKIM_S_RE.exec(joined);
  const dmarcMatch = DMARC_RE.exec(joined);

  const rawSpfMailfrom = spfDomainMatch?.[1] ?? null;
  const spfDomain = rawSpfMailfrom
    ? (extractDomainFromAddress(rawSpfMailfrom) ??
      rawSpfMailfrom.toLowerCase().replace(/^@/, ''))
    : null;

  return {
    spfAuth: spfMatch ? spfMatch[1].toLowerCase() : null,
    spfDomain,
    dkimAuth: dkimMatch ? dkimMatch[1].toLowerCase() : null,
    dkimDomain: dkimDomainMatch ? dkimDomainMatch[1].toLowerCase() : null,
    dkimSelector: dkimSelectorMatch ? dkimSelectorMatch[1].toLowerCase() : null,
    dmarcAuth: dmarcMatch ? dmarcMatch[1].toLowerCase() : null,
  };
}

function parseDkimSignatureHeader(value: string | null): {
  domain: string | null;
  selector: string | null;
} {
  if (!value) return { domain: null, selector: null };
  const d = SIG_D_RE.exec(value);
  const s = SIG_S_RE.exec(value);
  return {
    domain: d ? d[1].toLowerCase() : null,
    selector: s ? s[1].toLowerCase() : null,
  };
}

function parseReceivedChain(receivedHeaders: string[]): ReceivedHop[] {
  return receivedHeaders.map((raw) => {
    const ipMatch = IPV4_BRACKET_RE.exec(raw);
    return {
      raw: raw.slice(0, 500),
      hasTls: TLS_HOP_RE.test(raw),
      ip: ipMatch ? ipMatch[1] : null,
    };
  });
}

function statusFromAuth(value: string | null): HeaderCheckStatus {
  if (value === 'pass') return 'PASS';
  if (value === 'fail' || value === 'hardfail' || value === 'temperror') {
    return 'FAIL';
  }
  return 'WARN';
}

function resolveSpfFallback(
  receivedSpf: string | null,
  spamTests: Set<string>,
): string | null {
  const fromHeader = receivedSpf
    ? (FIRST_WORD_RE.exec(receivedSpf)?.[1]?.toLowerCase() ?? null)
    : null;
  if (fromHeader) return fromHeader;
  if (spamTests.has('SPF_PASS')) return 'pass';
  if (spamTests.has('SPF_FAIL')) return 'fail';
  if (spamTests.has('SPF_SOFTFAIL')) return 'softfail';
  return null;
}

function resolveDkimFallback(spamTests: Set<string>): string | null {
  if (spamTests.has('DKIM_VALID')) return 'pass';
  if (spamTests.has('DKIM_INVALID')) return 'fail';
  return null;
}

function resolveDmarcFallback(spamTests: Set<string>): string | null {
  if (spamTests.has('DMARC_PASS')) return 'pass';
  if (spamTests.has('DMARC_FAIL')) return 'fail';
  return null;
}

function buildSpfCheck(
  spfAuth: string | null,
  spfDomain: string | null,
  receivedSpf: string | null,
): EmailHeaderCheck {
  let summary = 'No SPF result header was found.';
  if (spfAuth) {
    const domainSuffix = spfDomain ? ` (${spfDomain})` : '';
    summary = `SPF result: ${spfAuth.toUpperCase()}${domainSuffix}.`;
  }
  return {
    code: 'SPF',
    title: 'SPF authentication',
    status: statusFromAuth(spfAuth),
    summary,
    detail: receivedSpf ?? null,
  };
}

function buildDkimCheck(
  dkimAuth: string | null,
  dkimDomain: string | null,
  dkimSelector: string | null,
  viaSpamAssassin: boolean,
): EmailHeaderCheck {
  let summary = 'No DKIM signature was found on this message.';
  if (dkimAuth) {
    let scope = '';
    if (dkimDomain) {
      const selectorPart = dkimSelector ? `, selector ${dkimSelector}` : '';
      scope = ` (${dkimDomain}${selectorPart})`;
    }
    const sourceNote = viaSpamAssassin ? ' (verified by SpamAssassin)' : '';
    summary = `DKIM result: ${dkimAuth.toUpperCase()}${scope}${sourceNote}.`;
  } else if (dkimDomain) {
    summary = `DKIM signature present (${dkimDomain}), no verification verdict in headers.`;
  }
  return {
    code: 'DKIM',
    title: 'DKIM signature',
    status: statusFromAuth(dkimAuth),
    summary,
    detail: dkimDomain ? `d=${dkimDomain}` : null,
  };
}

function buildDmarcCheck(
  dmarcAuth: string | null,
  dmarcAligned: boolean,
  authHeader: string | null,
): EmailHeaderCheck {
  if (dmarcAuth) {
    return {
      code: 'DMARC',
      title: 'DMARC verification',
      status: statusFromAuth(dmarcAuth),
      summary: `DMARC result: ${dmarcAuth.toUpperCase()}.`,
      detail: authHeader,
    };
  }
  if (dmarcAligned) {
    return {
      code: 'DMARC',
      title: 'DMARC verification',
      status: 'PASS',
      summary:
        'DMARC aligned locally (SPF/DKIM passed and aligned with the From domain).',
      detail: 'No explicit dmarc= header added by the receiving server.',
    };
  }
  return {
    code: 'DMARC',
    title: 'DMARC verification',
    status: 'WARN',
    summary: 'No DMARC result header was found and alignment did not pass.',
    detail: null,
  };
}

function buildDomainMatchCheck(
  expectedDomain: string | null,
  fromDomain: string | null,
): EmailHeaderCheck | null {
  if (!expectedDomain) return null;
  const matched = isDomainAligned(expectedDomain, fromDomain);
  return {
    code: 'DOMAIN_MATCH',
    title: 'Selected domain match',
    status: matched ? 'PASS' : 'WARN',
    summary: matched
      ? `Email was sent from ${fromDomain}, matching ${expectedDomain}.`
      : `Expected an email from ${expectedDomain}, but this message was sent from ${fromDomain ?? 'an unknown domain'}.`,
    detail: `expected=${expectedDomain} actual=${fromDomain ?? 'unknown'}`,
  };
}

function buildSpamCheck(
  spamScore: number | null,
  spamStatus: string | null,
): EmailHeaderCheck | null {
  if (spamScore === null && !spamStatus) return null;
  const isSpam = spamStatus?.toLowerCase().startsWith('yes') ?? false;
  const scorePart = spamScore === null ? '' : `score ${spamScore}`;
  let verdict = 'not flagged as spam';
  if (isSpam) {
    verdict = 'flagged as spam';
  }
  return {
    code: 'SPAM',
    title: 'Spam filter check',
    status: isSpam ? 'FAIL' : 'PASS',
    summary: `SpamAssassin: ${verdict}${scorePart ? ` (${scorePart})` : ''}.`,
    detail: spamStatus,
  };
}

function buildTlsCheck(hopCount: number, anyTls: boolean): EmailHeaderCheck {
  let status: HeaderCheckStatus = 'WARN';
  let summary = 'No TLS hop was detected in the Received headers.';
  if (hopCount === 0) {
    status = 'INFO';
    summary = 'No Received hops available to inspect TLS.';
  } else if (anyTls) {
    status = 'PASS';
    summary = 'TLS encryption was observed in the delivery path.';
  }
  return {
    code: 'TLS',
    title: 'Transport encryption (TLS)',
    status,
    summary,
    detail: `${hopCount} hop(s)`,
  };
}

function buildReplyToCheck(
  fromDomain: string | null,
  replyToDomain: string | null,
): EmailHeaderCheck {
  if (!replyToDomain) {
    return {
      code: 'REPLY_TO',
      title: 'Reply-To check',
      status: 'PASS',
      summary: 'No separate Reply-To domain set.',
      detail: null,
    };
  }
  const aligned = isDomainAligned(fromDomain, replyToDomain);
  return {
    code: 'REPLY_TO',
    title: 'Reply-To check',
    status: aligned ? 'PASS' : 'WARN',
    summary: aligned
      ? `Reply-To domain matches (${replyToDomain}).`
      : `Reply-To points to a different domain (${replyToDomain}).`,
    detail: replyToDomain,
  };
}

function computeHeaderScore(
  spfAuth: string | null,
  dkimAuth: string | null,
  dmarcEffectivePass: boolean,
  dmarcAligned: boolean,
  anyTls: boolean,
): number {
  let score = 0;
  if (spfAuth === 'pass') score += 25;
  if (dkimAuth === 'pass') score += 30;
  if (dmarcEffectivePass) score += 25;
  if (dmarcAligned) score += 10;
  if (anyTls) score += 10;
  return score;
}

export function analyzeEmailHeaders(
  headers: EmailHeaderPair[],
  fallbackFrom?: string | null,
  expectedDomain?: string | null,
): AnalyzedEmailHeaders {
  const authHeaders = getAll(headers, 'Authentication-Results');
  const receivedSpf = getFirst(headers, 'Received-SPF');
  const spamTests = parseSpamTests(getFirst(headers, 'X-Spam-Tests'));
  const spamScore = parseSpamScore(getFirst(headers, 'X-Spam-Score'));
  const spamStatus = getFirst(headers, 'X-Spam-Status');
  const dkimSig = parseDkimSignatureHeader(getFirst(headers, 'DKIM-Signature'));
  const auth = parseAuthResults(authHeaders);

  const spfAuth = auth.spfAuth ?? resolveSpfFallback(receivedSpf, spamTests);
  const envFromMatch = receivedSpf ? ENVELOPE_FROM_RE.exec(receivedSpf) : null;
  const spfDomain =
    auth.spfDomain ??
    (envFromMatch ? extractDomainFromAddress(envFromMatch[1]) : null);

  const dkimDomain = auth.dkimDomain ?? dkimSig.domain;
  const dkimSelector = auth.dkimSelector ?? dkimSig.selector;
  const dkimFromSpamAssassin = !auth.dkimAuth && spamTests.has('DKIM_VALID');
  const dkimAuth = auth.dkimAuth ?? resolveDkimFallback(spamTests);
  const dmarcAuth = auth.dmarcAuth ?? resolveDmarcFallback(spamTests);

  const fromRaw = getFirst(headers, 'From') ?? fallbackFrom ?? null;
  const fromAddress = extractEmailAddress(fromRaw);
  const fromDomain = extractDomainFromAddress(fromRaw);
  const returnPathRaw = getFirst(headers, 'Return-Path');
  const returnPath = extractEmailAddress(returnPathRaw);
  const returnPathDomain = extractDomainFromAddress(returnPathRaw);
  const replyToDomain = extractDomainFromAddress(getFirst(headers, 'Reply-To'));

  const spfAligned = isDomainAligned(fromDomain, spfDomain ?? returnPathDomain);
  const dkimAligned =
    isDomainAligned(fromDomain, dkimDomain) ||
    spamTests.has('DKIM_VALID_AU');
  const dmarcAligned =
    (spfAuth === 'pass' && spfAligned) || (dkimAuth === 'pass' && dkimAligned);
  const dmarcEffectivePass = dmarcAuth === 'pass' || (!dmarcAuth && dmarcAligned);

  const receivedChain = parseReceivedChain(getAll(headers, 'Received'));
  const sendingIp =
    receivedChain.findLast((hop) => hop.ip !== null)?.ip ?? null;
  const anyTls = receivedChain.some((hop) => hop.hasTls);
  const hasListUnsubscribe = Boolean(getFirst(headers, 'List-Unsubscribe'));

  const checks: EmailHeaderCheck[] = [
    buildSpfCheck(spfAuth, spfDomain, receivedSpf),
    buildDkimCheck(dkimAuth, dkimDomain, dkimSelector, dkimFromSpamAssassin),
    buildDmarcCheck(dmarcAuth, dmarcAligned, authHeaders[0] ?? null),
    {
      code: 'ALIGNMENT',
      title: 'From-domain alignment',
      status: dmarcAligned ? 'PASS' : 'WARN',
      summary: dmarcAligned
        ? 'At least one authenticated identifier aligns with the From domain.'
        : 'Neither SPF nor DKIM passed with alignment to the From domain.',
      detail: `from=${fromDomain ?? 'unknown'} spfAligned=${spfAligned} dkimAligned=${dkimAligned}`,
    },
  ];

  const domainMatch = buildDomainMatchCheck(expectedDomain ?? null, fromDomain);
  if (domainMatch) checks.push(domainMatch);

  const spamCheck = buildSpamCheck(spamScore, spamStatus);
  if (spamCheck) checks.push(spamCheck);

  checks.push(
    buildTlsCheck(receivedChain.length, anyTls),
    buildReplyToCheck(fromDomain, replyToDomain),
    {
      code: 'UNSUBSCRIBE',
      title: 'List-Unsubscribe header',
      status: 'INFO',
      summary: hasListUnsubscribe
        ? 'List-Unsubscribe header is present (recommended for bulk/marketing email).'
        : 'No List-Unsubscribe header (optional for transactional email).',
      detail: null,
    },
  );

  const score = computeHeaderScore(
    spfAuth,
    dkimAuth,
    dmarcEffectivePass,
    dmarcAligned,
    anyTls,
  );
  const passingCount = checks.filter((c) => c.status === 'PASS').length;
  const summary = dmarcEffectivePass
    ? `Strong authentication (${score}/100, ${passingCount} checks passed).`
    : `Review recommended (${score}/100, ${passingCount} checks passed).`;

  return {
    spfAuth,
    dkimAuth,
    dmarcAuth: dmarcAuth ?? (dmarcAligned ? 'pass' : null),
    spfDomain,
    dkimDomain,
    dkimSelector,
    fromAddress,
    fromDomain,
    returnPath,
    returnPathDomain,
    replyToDomain,
    sendingIp,
    spamScore,
    spamStatus,
    dmarcAlignment: { spfAligned, dkimAligned, dmarcAligned },
    receivedChain,
    hasListUnsubscribe,
    checks,
    score,
    summary,
  };
}
