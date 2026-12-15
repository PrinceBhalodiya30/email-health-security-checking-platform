import {
  type Alignment,
  type DkimSignature,
  computeAlignment,
  organisationalDomain,
  parseAuthenticationResults,
  parseDkimSignature,
  parseReceivedSpf,
} from './auth';
import { formatDuration } from './format';
import {
  type Hop,
  countAddresses,
  domainOf,
  getAll,
  getFirst,
  parseAddress,
  parseHeaders,
  parseReceivedChain,
  MAX_HEADERS,
  MAX_INPUT_CHARS,
} from './parse';

export const SLOW_HOP_SECONDS = 300;

export type WarningLevel = 'suspicious' | 'warning' | 'info';
export interface HeaderWarning {
  level: WarningLevel;
  code: string;
  message: string;
}

/**
 * reported   = copied from a header; the sender or a server wrote it and we have NOT checked it.
 * calculated = derived by this tool from domains found in the headers.
 * Nothing here is "verified": the browser performs no DNS lookup or signature check.
 */
export interface SpfAnalysis {
  reportedResult: string | null;
  reportedBy: string | null;
  source: 'Authentication-Results' | 'Received-SPF' | null;
  domain: string | null;
  alignment: Alignment;
  explanation: string;
}

export interface DkimEntry {
  domain: string | null;
  selector: string | null;
  algorithm: string | null;
  reportedResult: string | null;
  alignment: Alignment;
  signsFrom: boolean;
  expired: boolean;
}

export interface DkimAnalysis {
  signatures: DkimEntry[];
  reportedBy: string | null;
  explanation: string;
}

export type CalculatedDmarc = 'would-pass' | 'would-fail' | 'unknown';

export interface DmarcAnalysis {
  reportedResult: string | null;
  reportedBy: string | null;
  headerFrom: string | null;
  /** Relaxed alignment (the DMARC default). */
  calculated: CalculatedDmarc;
  passPaths: Array<'SPF' | 'DKIM'>;
  /** Strict alignment (only if the domain's DMARC record sets adkim=s / aspf=s). */
  calculatedStrict: CalculatedDmarc;
  passPathsStrict: Array<'SPF' | 'DKIM'>;
  explanation: string;
}

export interface HeaderAnalysis {
  ok: boolean;
  headerCount: number;
  summary: string[];
  identity: {
    fromDomain: string | null;
    displayName: string | null;
    returnPathDomain: string | null;
    replyToDomain: string | null;
    date: string | null;
  };
  spf: SpfAnalysis;
  dkim: DkimAnalysis;
  dmarc: DmarcAnalysis;
  hops: Hop[];
  totalDelaySeconds: number | null;
  warnings: HeaderWarning[];
}

const RESULT_PLAIN: Record<string, string> = {
  pass: 'passed',
  fail: 'failed',
  hardfail: 'failed',
  softfail: 'soft-failed (the sender is not authorised, but the server treated it as suspicious instead of rejecting it)',
  neutral: 'came back neutral (the domain makes no claim about this sender)',
  none: 'could not be checked because no record was published',
  temperror: 'hit a temporary error, so the result is unreliable',
  permerror: 'hit a permanent configuration error in the published record',
  policy: 'was decided by local policy rather than a normal check',
  bestguesspass: 'passed on a best-guess basis only',
};

function plain(result: string | null): string {
  return result ? (RESULT_PLAIN[result] ?? `returned "${result.slice(0, 30)}"`) : 'was not reported';
}

function isPass(result: string | null): boolean {
  return result === 'pass' || result === 'bestguesspass';
}

function emptyAnalysis(warnings: HeaderWarning[]): HeaderAnalysis {
  return {
    ok: false,
    headerCount: 0,
    summary: [],
    identity: { fromDomain: null, displayName: null, returnPathDomain: null, replyToDomain: null, date: null },
    spf: { reportedResult: null, reportedBy: null, source: null, domain: null, alignment: 'unknown', explanation: '' },
    dkim: { signatures: [], reportedBy: null, explanation: '' },
    dmarc: { reportedResult: null, reportedBy: null, headerFrom: null, calculated: 'unknown', passPaths: [], calculatedStrict: 'unknown', passPathsStrict: [], explanation: '' },
    hops: [],
    totalDelaySeconds: null,
    warnings,
  };
}

export { formatDuration };

export function analyzeHeaders(input: string): HeaderAnalysis {
  const warnings: HeaderWarning[] = [];
  const add = (level: WarningLevel, code: string, message: string) => warnings.push({ level, code, message });

  if (input.trim() === '') {
    return emptyAnalysis([{ level: 'warning', code: 'empty', message: 'Nothing to analyse: paste the full raw headers of an email.' }]);
  }

  const parsed = parseHeaders(input);
  const { headers } = parsed;

  if (headers.length === 0) {
    return emptyAnalysis([
      {
        level: 'warning',
        code: 'no-headers',
        message: 'No email headers were found. Headers look like "Name: value" lines, one per line. Paste the raw/original headers, not the message body.',
      },
    ]);
  }
  if (headers.length < 3) {
    add('warning', 'few-headers', 'Very few headers were found, so the headers are probably incomplete. Copy the whole header block ("Show original" / "View message source").');
  }
  if (parsed.malformedLines > 0) {
    add('warning', 'malformed-lines', `${parsed.malformedLines} line(s) did not look like valid header lines and were skipped.`);
  }
  if (parsed.bodyIgnored) {
    add('info', 'body-ignored', 'Text after the first blank line (the message body) was ignored.');
  }
  if (parsed.truncated) {
    add('warning', 'truncated', `The input was larger than the safety limit (${Math.round(MAX_INPUT_CHARS / 1024)} KB or ${MAX_HEADERS} headers), so only the first part was analysed. Remove the message body or custom X- headers and try again.`);
  }
  if (parsed.hadControlChars) {
    add('suspicious', 'control-chars', 'The headers contain hidden control characters. These were removed. Genuine headers rarely contain them.');
  }

  // ---- identity
  const fromValues = getAll(headers, 'from');
  const from = parseAddress(fromValues[0] ?? null);
  const fromDomain = from.domain;
  if (fromValues.length === 0) {
    add('warning', 'no-from', 'There is no From header, so authentication alignment cannot be assessed.');
  } else if (!fromDomain) {
    add('warning', 'bad-from', 'The From header does not contain a readable email address domain.');
  }
  if (fromValues.length > 1 || countAddresses(fromValues[0] ?? null) > 1) {
    add('suspicious', 'multiple-from', 'There is more than one From header or address. This is unusual and is sometimes used to confuse mail programs.');
  }
  if (from.displayName && fromDomain) {
    const shown = /([a-z0-9-]+(?:\.[a-z0-9-]+)+)/i.exec(from.displayName)?.[1]?.toLowerCase();
    const shownOrg = shown ? organisationalDomain(shown) : null;
    const realOrg = organisationalDomain(fromDomain);
    if (shownOrg && realOrg && shownOrg !== realOrg) {
      add('suspicious', 'display-name-domain', `The display name mentions "${shownOrg}" but the message actually comes from "${fromDomain}". Look-alike display names are a common phishing trick.`);
    }
  }
  const returnPathDomain = domainOf(getFirst(headers, 'return-path'));
  const replyTo = parseAddress(getFirst(headers, 'reply-to'));
  if (fromDomain && replyTo.domain) {
    const a = organisationalDomain(fromDomain);
    const b = organisationalDomain(replyTo.domain);
    if (a && b && a !== b) {
      add('warning', 'reply-to-differs', `Replies would go to ${replyTo.domain}, which is a different domain from the sender (${fromDomain}).`);
    }
  }
  if (!getFirst(headers, 'date')) add('info', 'no-date', 'There is no Date header.');
  if (!getFirst(headers, 'message-id')) add('info', 'no-message-id', 'There is no Message-ID header.');

  // ---- authentication results (as reported)
  const arHeaders = getAll(headers, 'authentication-results').map(parseAuthenticationResults);
  const authservIds = new Set(arHeaders.map((h) => h.authservId).filter((v): v is string => !!v));
  if (arHeaders.length === 0) {
    add('warning', 'no-auth-results', 'There is no Authentication-Results header, so the receiving server did not record SPF/DKIM/DMARC results (or they were stripped).');
  }
  if (authservIds.size > 1) {
    add('warning', 'multiple-authserv', `Authentication-Results were added by ${authservIds.size} different servers. Only results written by your own receiving mail server are meaningful; others may have been added by the sender.`);
  }
  const allResults = arHeaders.flatMap((h) => h.results.map((r) => ({ ...r, by: h.authservId })));
  const firstOf = (method: string) => allResults.find((r) => r.method === method);

  // SPF
  const receivedSpf = parseReceivedSpf(getFirst(headers, 'received-spf'));
  const arSpf = firstOf('spf');
  const spfResult = arSpf?.result ?? receivedSpf?.result ?? null;
  const spfDomain =
    domainOf(arSpf?.props['smtp.mailfrom'] ?? null) ??
    returnPathDomain ??
    domainOf(receivedSpf?.props['envelope-from'] ?? null);
  const spfAlignment = computeAlignment(fromDomain, spfDomain);
  const spfSource = arSpf ? 'Authentication-Results' : receivedSpf ? 'Received-SPF' : null;
  const spf: SpfAnalysis = {
    reportedResult: spfResult,
    reportedBy: arSpf?.by ?? null,
    source: spfSource,
    domain: spfDomain,
    alignment: spfAlignment,
    explanation: spfResult
      ? `The headers report that SPF ${plain(spfResult)}${spfDomain ? ` for the sending address domain ${spfDomain}` : ''}. ${alignmentSentence('SPF', spfAlignment, fromDomain, spfDomain)}`
      : 'No SPF result was found in the headers, so SPF cannot be assessed from this input.',
  };
  if (!spfResult && arHeaders.length > 0) {
    add('warning', 'no-spf', 'No SPF result is present in the headers.');
  }
  if (spfResult === 'pass' && !spfDomain) {
    add('warning', 'spf-no-domain', 'SPF is reported as passed but the headers do not say which domain was checked, so alignment is unknown.');
  }

  // DKIM
  const signatures: DkimSignature[] = getAll(headers, 'dkim-signature').map(parseDkimSignature);
  const arDkim = allResults.filter((r) => r.method === 'dkim');
  const now = Date.now();
  const dkimEntries: DkimEntry[] = signatures.map((sig) => {
    const match = arDkim.find((r) => domainOf(r.props['header.d'] ?? r.props['header.i'] ?? null) === sig.domain);
    return {
      domain: sig.domain,
      selector: sig.selector,
      algorithm: sig.algorithm,
      reportedResult: match?.result ?? null,
      alignment: computeAlignment(fromDomain, sig.domain),
      signsFrom: sig.signsFrom,
      expired: !!sig.expiry && sig.expiry.getTime() < now,
    };
  });
  if (signatures.length === 0) {
    add('warning', 'no-dkim-signature', 'The message has no DKIM-Signature header, so it was not DKIM-signed (or the signature was removed).');
  }
  for (const r of arDkim) {
    const d = domainOf(r.props['header.d'] ?? r.props['header.i'] ?? null);
    if (isPass(r.result) && d && !signatures.some((s) => s.domain === d)) {
      add('suspicious', 'dkim-pass-no-signature', `DKIM is reported as passed for ${d}, but no DKIM-Signature header for that domain is present. The reported result cannot be matched to a signature.`);
    }
  }
  for (const e of dkimEntries) {
    if (!e.signsFrom) add('warning', 'dkim-not-signing-from', `The DKIM signature for ${e.domain ?? 'an unknown domain'} does not cover the From header, so it cannot protect the visible sender.`);
    if (e.expired) add('info', 'dkim-expired', `The DKIM signature for ${e.domain ?? 'an unknown domain'} has an expiry time that has already passed.`);
  }
  const dkimPassAligned = dkimEntries.some((e) => isPass(e.reportedResult) && (e.alignment === 'strict' || e.alignment === 'relaxed'));
  const dkim: DkimAnalysis = {
    signatures: dkimEntries,
    reportedBy: arDkim[0]?.by ?? null,
    explanation:
      signatures.length === 0 && arDkim.length === 0
        ? 'No DKIM signature or result was found in the headers.'
        : `Found ${signatures.length} DKIM signature(s). ${
            arDkim.length
              ? `The headers report DKIM ${arDkim.map((r) => plain(r.result).split(' (')[0]).join(', ')}. `
              : 'The headers contain no DKIM result, so we cannot say whether the signature was valid. '
          }${
            dkimEntries.length
              ? dkimEntries.map((e) => alignmentSentence('DKIM', e.alignment, fromDomain, e.domain)).join(' ')
              : ''
          }`.trim(),
  };

  // DMARC
  const arDmarc = firstOf('dmarc');
  const passPaths: Array<'SPF' | 'DKIM'> = [];
  if (isPass(spfResult) && (spfAlignment === 'relaxed' || spfAlignment === 'strict')) passPaths.push('SPF');
  if (dkimPassAligned) passPaths.push('DKIM');
  const passPathsStrict: Array<'SPF' | 'DKIM'> = [];
  if (isPass(spfResult) && spfAlignment === 'strict') passPathsStrict.push('SPF');
  if (dkimEntries.some((e) => isPass(e.reportedResult) && e.alignment === 'strict')) passPathsStrict.push('DKIM');
  const haveInputs = spfResult !== null || arDkim.length > 0;
  const calculated: CalculatedDmarc = !fromDomain || !haveInputs ? 'unknown' : passPaths.length > 0 ? 'would-pass' : 'would-fail';
  const calculatedStrict: CalculatedDmarc = !fromDomain || !haveInputs ? 'unknown' : passPathsStrict.length > 0 ? 'would-pass' : 'would-fail';
  if (arDmarc && isPass(arDmarc.result) && calculated === 'would-fail') {
    add('suspicious', 'dmarc-inconsistent', 'DMARC is reported as passed, but the SPF and DKIM results in these same headers do not support an aligned pass. The reported result may be wrong or forged.');
  }
  if (arDmarc && !isPass(arDmarc.result) && calculated === 'would-pass') {
    add('info', 'dmarc-inconsistent-fail', 'DMARC is reported as not passed even though SPF or DKIM looks aligned in these headers. Settings such as strict alignment in the DMARC record could explain this.');
  }
  const dmarc: DmarcAnalysis = {
    reportedResult: arDmarc?.result ?? null,
    reportedBy: arDmarc?.by ?? null,
    headerFrom: domainOf(arDmarc?.props['header.from'] ?? null) ?? fromDomain,
    calculated,
    passPaths,
    calculatedStrict,
    passPathsStrict,
    explanation: `${
      arDmarc ? `The headers report that DMARC ${plain(arDmarc.result)}.` : 'No DMARC result was found in the headers.'
    } ${
      calculated === 'unknown'
        ? 'We cannot work out an aligned result from this input.'
        : calculated === 'would-pass'
          ? `Taking the reported SPF/DKIM results at face value, ${passPaths.join(' and ')} would give an aligned pass.`
          : 'Taking the reported SPF/DKIM results at face value, neither gives an aligned pass, which DMARC requires.'
    }${
      calculated === 'would-pass' && calculatedStrict === 'would-fail'
        ? ' This only holds under relaxed alignment (the DMARC default). If the domain\'s DMARC record sets adkim=s or aspf=s (strict), the message would fail DMARC. The headers do not say which applies: look up the domain\'s _dmarc TXT record to check.'
        : ''
    }`,
  };
  if (!arDmarc && arHeaders.length > 0) add('warning', 'no-dmarc', 'No DMARC result is present in the headers.');
  for (const r of allResults) {
    if (['spf', 'dkim', 'dmarc'].includes(r.method) && ['temperror', 'permerror'].includes(r.result)) {
      add('warning', `${r.method}-error`, `${r.method.toUpperCase()} reported an error (${r.result}); that result is unreliable.`);
    }
  }

  // ---- delivery path
  const receivedValues = getAll(headers, 'received');
  const hops = parseReceivedChain(receivedValues);
  if (hops.length === 0) {
    add('warning', 'no-received', 'There are no Received headers, so the delivery path cannot be shown.');
  }
  const unreadable = hops.filter((h) => !h.from && !h.by).length;
  if (unreadable > 0) {
    add('warning', 'received-unrecognised', `${unreadable} Received header(s) are in a format this tool does not recognise, so server names could not be read.`);
  }
  const noTime = hops.filter((h) => !h.timestamp).length;
  if (hops.length > 0 && noTime > 0) {
    add('warning', 'received-no-time', `${noTime} Received header(s) have a missing or unreadable timestamp, so some delays cannot be calculated.`);
  }
  if (hops.some((h) => h.clockSkew)) {
    add('warning', 'clock-skew', 'At least one server clock appears to be wrong (a hop is timestamped earlier than the one before it). Delays around it are not shown.');
  }
  for (const h of hops) {
    if (h.delaySeconds !== null && h.delaySeconds >= SLOW_HOP_SECONDS) {
      add('info', `slow-hop-${h.position}`, `Hop ${h.position} took ${formatDuration(h.delaySeconds)}, which is slow. Queues or greylisting are common causes.`);
    }
  }
  const timed = hops.filter((h) => h.timestamp);
  let totalDelaySeconds: number | null = null;
  if (timed.length >= 2) {
    const diff = Math.round(((timed.at(-1)?.timestamp?.getTime() ?? 0) - (timed[0].timestamp?.getTime() ?? 0)) / 1000);
    if (diff >= 0) totalDelaySeconds = diff;
  }

  // ---- plain-English summary
  const summary: string[] = [];
  summary.push(
    fromDomain
      ? `This email says it is from ${fromDomain}.`
      : 'We could not read a sender domain from the From header.',
  );
  summary.push(`SPF: ${spf.explanation}`);
  summary.push(`DKIM: ${dkim.explanation}`);
  summary.push(`DMARC: ${dmarc.explanation}`);
  if (hops.length > 0) {
    summary.push(
      `The message passed through ${hops.length} server${hops.length === 1 ? '' : 's'}${
        totalDelaySeconds !== null ? ` and took about ${formatDuration(totalDelaySeconds)} to arrive` : ''
      }.`,
    );
  }
  summary.push(
    'Important: these are results the headers claim. This tool cannot verify them, because it makes no DNS lookups or signature checks. Headers added by the sender or by earlier servers can be forged; trust only results written by your own receiving mail server.',
  );

  return {
    ok: true,
    headerCount: headers.length,
    summary,
    identity: {
      fromDomain,
      displayName: from.displayName,
      returnPathDomain,
      replyToDomain: replyTo.domain,
      date: getFirst(headers, 'date'),
    },
    spf,
    dkim,
    dmarc,
    hops,
    totalDelaySeconds,
    warnings,
  };
}

function alignmentSentence(label: string, alignment: Alignment, fromDomain: string | null, other: string | null): string {
  switch (alignment) {
    case 'strict':
      return `${label} domain ${other} exactly matches the From domain (aligned).`;
    case 'relaxed':
      return `${label} domain ${other} shares the same organisation as the From domain ${fromDomain} (aligned in relaxed mode, not in strict mode).`;
    case 'none':
      return `${label} domain ${other} does not match the From domain ${fromDomain}, so it is NOT aligned.`;
    default:
      return `${label} alignment could not be worked out (a domain is missing).`;
  }
}

// ------------------------------------------------------------------ export

/** Report text for copy/download. Deliberately excludes the raw headers and body. */
export function buildReportText(a: HeaderAnalysis): string {
  const lines: string[] = ['Email header analysis', '(Results are as REPORTED by the headers; none were independently verified.)', ''];
  lines.push('Summary', ...a.summary.map((s) => `- ${s}`), '');
  lines.push('Authentication (reported)');
  lines.push(`- SPF: ${a.spf.reportedResult ?? 'not reported'}; domain ${a.spf.domain ?? 'unknown'}; alignment (calculated) ${a.spf.alignment}`);
  for (const s of a.dkim.signatures) {
    lines.push(`- DKIM: d=${s.domain ?? '?'} s=${s.selector ?? '?'}; result ${s.reportedResult ?? 'not reported'}; alignment (calculated) ${s.alignment}`);
  }
  if (a.dkim.signatures.length === 0) lines.push('- DKIM: no signature found');
  lines.push(`- DMARC: ${a.dmarc.reportedResult ?? 'not reported'}; calculated from SPF/DKIM: relaxed alignment ${a.dmarc.calculated}, strict alignment ${a.dmarc.calculatedStrict}`, '');
  lines.push('Delivery path (oldest first)');
  for (const h of a.hops) {
    lines.push(
      `${h.position}. from ${h.from ?? '?'} by ${h.by ?? '?'}${h.protocol ? ` via ${h.protocol}` : ''}${h.timestamp ? ` at ${h.timestamp.toISOString()}` : ''}${
        h.delaySeconds !== null ? ` (+${formatDuration(h.delaySeconds)})` : ''
      }`,
    );
  }
  if (a.hops.length === 0) lines.push('No Received headers.');
  if (a.totalDelaySeconds !== null) lines.push(`Total: ${formatDuration(a.totalDelaySeconds)}`);
  lines.push('', 'Warnings');
  if (a.warnings.length === 0) lines.push('- None');
  for (const w of a.warnings) lines.push(`- [${w.level}] ${w.message}`);
  return lines.join('\n');
}

export function buildReportJson(a: HeaderAnalysis): string {
  return JSON.stringify(
    {
      note: 'Results are as reported by the headers and were not independently verified. Raw headers are not included.',
      ...a,
      hops: a.hops.map((h) => ({ ...h, timestamp: h.timestamp?.toISOString() ?? null })),
    },
    null,
    2,
  );
}
