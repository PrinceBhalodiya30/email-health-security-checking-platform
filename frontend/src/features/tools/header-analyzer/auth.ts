import { getDomain } from 'tldts';
import { domainOf } from './parse';

/**
 * Everything here READS what the headers claim. None of it is independently
 * verified (no DNS or signature checks happen in the browser).
 */

export interface AuthMethodResult {
  method: string;
  result: string;
  props: Record<string, string>;
}

export interface ParsedAuthResults {
  authservId: string | null;
  results: AuthMethodResult[];
}

/** Split on ';' outside quotes, dropping (comments). */
function splitSegments(value: string): string[] {
  const segments: string[] = [];
  let buf = '';
  let depth = 0;
  let inQuote = false;
  for (const ch of value) {
    if (inQuote) {
      buf += ch;
      if (ch === '"') inQuote = false;
    } else if (ch === '"') {
      inQuote = true;
      buf += ch;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      if (depth > 0) depth--;
    } else if (depth > 0) {
      // inside a comment
    } else if (ch === ';') {
      segments.push(buf.trim());
      buf = '';
    } else {
      buf += ch;
    }
  }
  segments.push(buf.trim());
  return segments;
}

function unquote(v: string): string {
  return v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v;
}

export function parseAuthenticationResults(value: string): ParsedAuthResults {
  const [head, ...rest] = splitSegments(value);
  const authservId = head?.split(/\s+/)[0]?.toLowerCase() || null;
  const results: AuthMethodResult[] = [];
  for (const segment of rest) {
    const m = /^([a-z0-9][a-z0-9-]*)\s*=\s*([a-z]+)/i.exec(segment);
    if (!m) continue;
    const props: Record<string, string> = {};
    for (const p of segment.slice(m[0].length).matchAll(/([a-z][a-z0-9-]*\.[a-z0-9._-]+)\s*=\s*("[^"]*"|[^\s;]+)/gi)) {
      props[p[1].toLowerCase()] = unquote(p[2]);
    }
    results.push({ method: m[1].toLowerCase(), result: m[2].toLowerCase(), props });
  }
  return { authservId, results };
}

export interface ReceivedSpf {
  result: string;
  props: Record<string, string>;
}

export function parseReceivedSpf(value: string | null): ReceivedSpf | null {
  if (!value) return null;
  const m = /^\s*(pass|fail|softfail|neutral|none|temperror|permerror)\b/i.exec(value);
  if (!m) return null;
  const props: Record<string, string> = {};
  for (const p of value.matchAll(/([a-z][a-z-]*)\s*=\s*("[^"]*"|[^\s;]+)/gi)) {
    props[p[1].toLowerCase()] = unquote(p[2]);
  }
  return { result: m[1].toLowerCase(), props };
}

export interface DkimSignature {
  domain: string | null;
  selector: string | null;
  algorithm: string | null;
  canonicalization: string | null;
  signedHeaders: string[];
  signsFrom: boolean;
  timestamp: Date | null;
  expiry: Date | null;
}

function epoch(v: string | undefined): Date | null {
  if (!v || !/^\d{1,12}$/.test(v)) return null;
  return new Date(Number(v) * 1000);
}

/** Read the tags of a DKIM-Signature header. The signature itself (b=) is never stored. */
export function parseDkimSignature(value: string): DkimSignature {
  const tags: Record<string, string> = {};
  for (const part of value.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim().toLowerCase();
    if (key === 'b' || key === 'bh' || key in tags) continue;
    tags[key] = part.slice(eq + 1).replace(/\s+/g, '').trim();
  }
  const signedHeaders = (tags.h ?? '').toLowerCase().split(':').filter(Boolean);
  return {
    domain: domainOf(tags.d ?? null),
    selector: tags.s ? tags.s.slice(0, 63) : null,
    algorithm: tags.a ?? null,
    canonicalization: tags.c ?? null,
    signedHeaders,
    signsFrom: signedHeaders.includes('from'),
    timestamp: epoch(tags.t),
    expiry: epoch(tags.x),
  };
}

export type Alignment = 'strict' | 'relaxed' | 'none' | 'unknown';

export function organisationalDomain(domain: string): string | null {
  return getDomain(domain, { allowPrivateDomains: false }) ?? null;
}

/**
 * DMARC identifier alignment, CALCULATED by this tool from domains found in the
 * headers. strict = exact match; relaxed = same organisational domain.
 */
export function computeAlignment(fromDomain: string | null, other: string | null): Alignment {
  if (!fromDomain || !other) return 'unknown';
  if (fromDomain === other) return 'strict';
  const a = organisationalDomain(fromDomain);
  const b = organisationalDomain(other);
  if (!a || !b) return 'unknown';
  return a === b ? 'relaxed' : 'none';
}
