/**
 * Pure, side-effect-free parsing of pasted raw email headers.
 *
 * PRIVACY: nothing in this folder performs network I/O, touches storage,
 * logs, or throws errors that embed the pasted text. Everything runs in the
 * browser tab and the input is discarded when the component state is cleared.
 */

export const MAX_INPUT_CHARS = 1_048_576;
export const MAX_HEADERS = 1000;
export const MAX_VALUE_CHARS = 8_000;

export interface RawHeader {
  name: string;
  lowerName: string;
  value: string;
}

export interface ParsedHeaders {
  headers: RawHeader[];
  malformedLines: number;
  /** Text after the first blank line was ignored (message body pasted). */
  bodyIgnored: boolean;
  /** Input or header count exceeded the safety limits. */
  truncated: boolean;
  hadControlChars: boolean;
}

const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const HEADER_NAME = /^[\x21-\x39\x3b-\x7e]+$/;

export function parseHeaders(input: string): ParsedHeaders {
  let text = input.replace(/\r\n?/g, '\n');
  let truncated = false;
  if (text.length > MAX_INPUT_CHARS) {
    text = text.slice(0, MAX_INPUT_CHARS);
    truncated = true;
  }
  const hadControlChars = new RegExp(CONTROL_CHARS.source).test(text);
  text = text.replace(CONTROL_CHARS, '');

  const lines = text.split('\n');
  let start = 0;
  while (start < lines.length && lines[start].trim() === '') start++;
  let end = lines.length;
  for (let i = start; i < lines.length; i++) {
    if (lines[i].trim() === '') {
      end = i;
      break;
    }
  }
  const bodyIgnored = lines.slice(end).some((l) => l.trim() !== '');

  const headers: RawHeader[] = [];
  let current: RawHeader | null = null;
  let malformedLines = 0;

  for (let i = start; i < end; i++) {
    const line = lines[i];
    if (line.startsWith(' ') || line.startsWith('\t')) {
      if (current) {
        if (current.value.length < MAX_VALUE_CHARS) {
          current.value = `${current.value} ${line.trim()}`.slice(0, MAX_VALUE_CHARS);
        }
      } else {
        malformedLines++;
      }
      continue;
    }
    // mbox "From " separator line is not a header.
    if (/^From \S/.test(line)) continue;

    const colon = line.indexOf(':');
    const name = colon > 0 ? line.slice(0, colon).trimEnd() : '';
    if (!name || !HEADER_NAME.test(name)) {
      malformedLines++;
      current = null;
      continue;
    }
    if (headers.length >= MAX_HEADERS) {
      truncated = true;
      break;
    }
    current = {
      name,
      lowerName: name.toLowerCase(),
      value: line.slice(colon + 1).trim().slice(0, MAX_VALUE_CHARS),
    };
    headers.push(current);
  }

  return { headers, malformedLines, bodyIgnored, truncated, hadControlChars };
}

export function getAll(headers: RawHeader[], lowerName: string): string[] {
  return headers.filter((h) => h.lowerName === lowerName).map((h) => h.value);
}

export function getFirst(headers: RawHeader[], lowerName: string): string | null {
  return headers.find((h) => h.lowerName === lowerName)?.value ?? null;
}

// ---------------------------------------------------------------- addresses

function isHostname(value: string): boolean {
  if (value.length === 0 || value.length > 253) return false;
  const labels = value.split('.');
  if (labels.length < 2) return false;
  return labels.every(
    (l) => l.length >= 1 && l.length <= 63 && /^[a-z0-9-]+$/.test(l) && !l.startsWith('-') && !l.endsWith('-'),
  );
}

export interface ParsedAddress {
  displayName: string | null;
  domain: string | null;
}

/** Extract the domain (and display name) of the first address in a header value. */
export function parseAddress(value: string | null): ParsedAddress {
  if (!value) return { displayName: null, domain: null };
  const angle = value.indexOf('<');
  const closeAngle = angle >= 0 ? value.indexOf('>', angle) : -1;
  let addr: string;
  let displayName: string | null = null;
  if (angle >= 0 && closeAngle > angle) {
    addr = value.slice(angle + 1, closeAngle);
    displayName = value.slice(0, angle).trim().replace(/^"|"$/g, '') || null;
  } else {
    addr = value.trim();
  }
  const at = addr.lastIndexOf('@');
  const domain = (at >= 0 ? addr.slice(at + 1) : addr).trim().toLowerCase().replace(/\.$/, '');
  return { displayName, domain: isHostname(domain) ? domain : null };
}

/** Number of distinct mailbox-looking addresses in a From value. */
export function countAddresses(value: string | null): number {
  if (!value) return 0;
  const angle = value.match(/<[^<>@\s]+@[^<>\s]+>/g);
  if (angle) return angle.length;
  return value.includes('@') ? value.split(',').filter((p) => p.includes('@')).length : 0;
}

export function domainOf(value: string | null): string | null {
  if (!value) return null;
  const cleaned = value.trim().replace(/^<|>$/g, '');
  const at = cleaned.lastIndexOf('@');
  const d = (at >= 0 ? cleaned.slice(at + 1) : cleaned).toLowerCase().replace(/\.$/, '');
  return isHostname(d) ? d : null;
}

// ----------------------------------------------------------------- received

export interface Hop {
  /** 1 = first server to handle the message (oldest). */
  position: number;
  from: string | null;
  by: string | null;
  protocol: string | null;
  ips: string[];
  timestamp: Date | null;
  timestampRaw: string | null;
  /** Seconds since the previous hop; null if unknown or negative. */
  delaySeconds: number | null;
  /** This hop's timestamp is earlier than the previous hop's. */
  clockSkew: boolean;
}

function parseReceivedDate(raw: string | null): Date | null {
  if (!raw) return null;
  const cleaned = raw.replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (!/\d{1,2} [A-Za-z]{3} \d{2,4} \d{1,2}:\d{2}/.test(cleaned)) return null;
  const ms = Date.parse(cleaned);
  return Number.isNaN(ms) ? null : new Date(ms);
}

function isIpv4(v: string): boolean {
  return v.split('.').every((o) => Number(o) <= 255);
}

function parseReceivedHeader(value: string): Omit<Hop, 'position' | 'delaySeconds' | 'clockSkew'> {
  // The date is the last ';'-separated segment that parses; some servers append extra text after it.
  const segments = value.split(';');
  let timestamp: Date | null = null;
  let timestampRaw: string | null = null;
  let headEnd = segments.length;
  for (let i = segments.length - 1; i >= 1; i--) {
    const parsed = parseReceivedDate(segments[i].trim());
    if (parsed) {
      timestamp = parsed;
      timestampRaw = segments[i].trim();
      headEnd = i;
      break;
    }
  }
  if (!timestamp && segments.length > 1) timestampRaw = segments.at(-1)?.trim() || null;
  const head = segments.slice(0, headEnd).join(';');

  const ips = new Set<string>();
  // IPv4 in [brackets] or (parentheses), e.g. "(host [1.2.3.4])" or Exchange-style "(10.1.2.3)".
  for (const m of head.matchAll(/[[(]\s*(?:IPv4:)?((?:\d{1,3}\.){3}\d{1,3})\s*[\])]/g)) {
    if (isIpv4(m[1])) ips.add(m[1]);
  }
  // IPv6 must be bracketed or explicitly prefixed, so Gmail's "by 2002:a05:..." internal ids are not mistaken for IPs.
  for (const m of head.matchAll(/[[(]\s*IPv6:([0-9a-fA-F:.]{2,45})\s*[\])]|\[([0-9a-fA-F:]{2,45})\]/g)) {
    const v = (m[1] ?? m[2]).toLowerCase();
    if (v.includes(':')) ips.add(v);
  }
  return {
    from: /\bfrom\s+([^\s(;]+)/i.exec(head)?.[1] ?? null,
    by: /\bby\s+([^\s(;]+)/i.exec(head)?.[1] ?? null,
    protocol: /\bwith\s+([A-Za-z0-9-]+)/i.exec(head)?.[1] ?? null,
    ips: [...ips],
    timestamp,
    timestampRaw,
  };
}

/** Hops in delivery order (oldest first) with per-hop delays. */
export function parseReceivedChain(receivedValues: string[]): Hop[] {
  const ordered = [...receivedValues].reverse().map(parseReceivedHeader);
  const hops: Hop[] = [];
  let previousTime: Date | null = null;
  ordered.forEach((h, i) => {
    let delaySeconds: number | null = null;
    let clockSkew = false;
    if (h.timestamp && previousTime) {
      const diff = Math.round((h.timestamp.getTime() - previousTime.getTime()) / 1000);
      if (diff < 0) clockSkew = true;
      else delaySeconds = diff;
    }
    if (h.timestamp) previousTime = h.timestamp;
    hops.push({ position: i + 1, ...h, delaySeconds, clockSkew });
  });
  return hops;
}
