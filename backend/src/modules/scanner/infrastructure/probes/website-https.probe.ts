import * as net from 'node:net';
import * as tls from 'node:tls';
import {
  firstString,
  HostResolver,
  resolvePublicAddresses,
} from './public-address';

export type WebsiteProbeStatus = 'PASS' | 'WARNING' | 'FAIL' | 'NOT_ASSESSED';

export interface WebsiteCertificateResult {
  status: WebsiteProbeStatus;
  detail: string;
  subject: string | null;
  issuer: string | null;
  validFrom: string | null;
  validTo: string | null;
  daysRemaining: number | null;
  trusted: boolean | null;
  authorizationError: string | null;
  selfSigned: boolean;
  tlsVersion: string | null;
}

export interface HttpsRedirectResult {
  status: WebsiteProbeStatus;
  detail: string;
  httpStatus: number | null;
  location: string | null;
  permanent: boolean | null;
}

export interface HstsResult {
  status: WebsiteProbeStatus;
  detail: string;
  present: boolean | null;
  maxAgeSeconds: number | null;
  includeSubDomains: boolean | null;
  preload: boolean | null;
  header: string | null;
}

export interface WebsiteHttpsProbeResult {
  /** The host that actually answered (apex, or its www. variant). */
  host: string | null;
  reachable: boolean;
  certificate: WebsiteCertificateResult;
  redirect: HttpsRedirectResult;
  hsts: HstsResult;
}

export interface WebsiteProbeOptions {
  httpPort?: number;
  httpsPort?: number;
  timeoutMs?: number;
  resolveHost?: HostResolver;
  now?: () => Date;
}

/** HSTS max-age considered "strong": 6 months (Chrome/Mozilla guidance floor). */
export const HSTS_MIN_MAX_AGE_SECONDS = 15_552_000;
const MAX_HEAD_BYTES = 32 * 1024;
const USER_AGENT = 'DomainPulse-Scanner/1.0 (+read-only configuration check)';

interface HttpHead {
  statusCode: number;
  headers: Record<string, string>;
}

export function parseHttpHead(raw: string): HttpHead | null {
  const end = raw.indexOf('\r\n\r\n');
  const head = end === -1 ? raw : raw.slice(0, end);
  const lines = head.split('\r\n');
  const match = /^HTTP\/\d(?:\.\d)?\s+(\d{3})/.exec(lines[0] ?? '');
  if (!match) return null;
  const headers: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      const name = line.slice(0, idx).trim().toLowerCase();
      const value = line.slice(idx + 1).trim();
      headers[name] = name in headers ? `${headers[name]}, ${value}` : value;
    }
  }
  return { statusCode: Number(match[1]), headers };
}

export function parseHsts(header: string): {
  maxAgeSeconds: number | null;
  includeSubDomains: boolean;
  preload: boolean;
} {
  const directives = header
    .split(';')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  let maxAgeSeconds: number | null = null;
  for (const directive of directives) {
    const match = /^max-age\s*=\s*"?(\d+)"?$/.exec(directive);
    if (match) maxAgeSeconds = Number(match[1]);
  }
  return {
    maxAgeSeconds,
    includeSubDomains: directives.includes('includesubdomains'),
    preload: directives.includes('preload'),
  };
}

function readHead(socket: net.Socket, timeoutMs: number): Promise<HttpHead> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const done = (fn: () => void) => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
      fn();
    };
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('latin1');
      if (buffer.includes('\r\n\r\n') || buffer.length > MAX_HEAD_BYTES) {
        const head = parseHttpHead(buffer);
        done(() =>
          head ? resolve(head) : reject(new Error('Response was not HTTP')),
        );
      }
    };
    const onError = (error: Error) => done(() => reject(error));
    const onClose = () =>
      done(() => {
        const head = parseHttpHead(buffer);
        if (head) resolve(head);
        else reject(new Error('Connection closed'));
      });
    const timer = setTimeout(
      () => done(() => reject(new Error('Timed out waiting for response'))),
      timeoutMs,
    );
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

function request(host: string): string {
  return `GET / HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: ${USER_AGENT}\r\nAccept: */*\r\nConnection: close\r\n\r\n`;
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code ? `${code}: ${error.message}` : error.message;
  }
  return 'unknown error';
}

function unavailableCertificate(detail: string): WebsiteCertificateResult {
  return {
    status: 'NOT_ASSESSED',
    detail,
    subject: null,
    issuer: null,
    validFrom: null,
    validTo: null,
    daysRemaining: null,
    trusted: null,
    authorizationError: null,
    selfSigned: false,
    tlsVersion: null,
  };
}

const NO_HSTS: HstsResult = {
  status: 'NOT_ASSESSED',
  detail: 'HSTS could not be assessed because HTTPS was unreachable.',
  present: null,
  maxAgeSeconds: null,
  includeSubDomains: null,
  preload: null,
  header: null,
};

function notAssessedRedirect(detail: string): HttpsRedirectResult {
  return {
    status: 'NOT_ASSESSED',
    detail,
    httpStatus: null,
    location: null,
    permanent: null,
  };
}

async function probeHttps(
  host: string,
  address: string,
  port: number,
  timeoutMs: number,
  now: Date,
): Promise<{ certificate: WebsiteCertificateResult; hsts: HstsResult }> {
  const socket = await new Promise<tls.TLSSocket>((resolve, reject) => {
    const s = tls.connect({
      host: address,
      port,
      servername: host,
      rejectUnauthorized: false,
    });
    const timer = setTimeout(() => {
      s.destroy();
      reject(new Error('TLS connection timed out'));
    }, timeoutMs);
    s.once('secureConnect', () => {
      clearTimeout(timer);
      resolve(s);
    });
    s.once('error', (error) => {
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    });
  });

  try {
    const cert = socket.getPeerCertificate();
    const validTo = cert?.valid_to ? new Date(cert.valid_to) : null;
    const validFrom = cert?.valid_from ? new Date(cert.valid_from) : null;
    const validToOk = validTo !== null && !Number.isNaN(validTo.getTime());
    const daysRemaining = validToOk
      ? Math.floor((validTo.getTime() - now.getTime()) / 86_400_000)
      : null;
    const authorizationError = socket.authorized
      ? null
      : String(socket.authorizationError ?? 'UNTRUSTED');
    const notYetValid =
      validFrom !== null &&
      !Number.isNaN(validFrom.getTime()) &&
      validFrom.getTime() > now.getTime();
    const expired = daysRemaining !== null && daysRemaining < 0;

    let status: WebsiteProbeStatus = 'PASS';
    let detail = `Certificate is trusted and valid for ${daysRemaining ?? 'an unknown number of'} more day(s).`;
    if (!validToOk) {
      status = 'NOT_ASSESSED';
      detail = 'The server presented no usable certificate expiry date.';
    } else if (expired) {
      status = 'FAIL';
      detail = 'The HTTPS certificate has expired.';
    } else if (notYetValid || authorizationError) {
      status = 'FAIL';
      detail = `The HTTPS certificate is not trusted: ${authorizationError ?? 'not yet valid'}.`;
    } else if (daysRemaining !== null && daysRemaining <= 30) {
      status = 'WARNING';
      detail = `The HTTPS certificate expires in ${daysRemaining} day(s).`;
    }

    const certificate: WebsiteCertificateResult = {
      status,
      detail,
      subject: firstString(cert?.subject?.CN),
      issuer: firstString(cert?.issuer?.CN) ?? firstString(cert?.issuer?.O),
      validFrom:
        validFrom && !Number.isNaN(validFrom.getTime())
          ? validFrom.toISOString()
          : null,
      validTo: validToOk ? validTo.toISOString() : null,
      daysRemaining,
      trusted: socket.authorized,
      authorizationError,
      selfSigned: authorizationError === 'DEPTH_ZERO_SELF_SIGNED_CERT',
      tlsVersion: socket.getProtocol(),
    };

    let hsts: HstsResult;
    try {
      socket.write(request(host));
      const head = await readHead(socket, timeoutMs);
      hsts = evaluateHsts(
        head.headers['strict-transport-security'] ?? null,
        authorizationError === null,
      );
    } catch (error) {
      hsts = {
        ...NO_HSTS,
        detail: `HSTS could not be read: ${errorText(error)}.`,
      };
    }
    return { certificate, hsts };
  } finally {
    socket.destroy();
  }
}

export function evaluateHsts(
  header: string | null,
  certificateTrusted: boolean,
): HstsResult {
  if (!header) {
    return {
      status: 'WARNING',
      detail:
        'The site does not send a Strict-Transport-Security (HSTS) header, so browsers are not told to always use HTTPS.',
      present: false,
      maxAgeSeconds: null,
      includeSubDomains: null,
      preload: null,
      header: null,
    };
  }
  const parsed = parseHsts(header);
  const base = {
    present: true,
    maxAgeSeconds: parsed.maxAgeSeconds,
    includeSubDomains: parsed.includeSubDomains,
    preload: parsed.preload,
    header,
  };
  if (parsed.maxAgeSeconds === null) {
    return {
      ...base,
      status: 'WARNING',
      detail:
        'The HSTS header has no valid max-age directive, so browsers ignore it.',
    };
  }
  if (parsed.maxAgeSeconds === 0) {
    return {
      ...base,
      status: 'WARNING',
      detail: 'HSTS max-age is 0, which switches HSTS off.',
    };
  }
  if (!certificateTrusted) {
    return {
      ...base,
      status: 'WARNING',
      detail:
        'HSTS is sent, but browsers ignore it because the certificate is not trusted.',
    };
  }
  if (parsed.maxAgeSeconds < HSTS_MIN_MAX_AGE_SECONDS) {
    return {
      ...base,
      status: 'WARNING',
      detail: `HSTS max-age is ${parsed.maxAgeSeconds} seconds; at least ${HSTS_MIN_MAX_AGE_SECONDS} (6 months) is recommended.`,
    };
  }
  return {
    ...base,
    status: 'PASS',
    detail: `HSTS is enabled with max-age=${parsed.maxAgeSeconds}.`,
  };
}

export function evaluateRedirect(
  host: string,
  head: { statusCode: number; headers: Record<string, string> },
): HttpsRedirectResult {
  const location = head.headers.location ?? null;
  const isRedirect = [301, 302, 303, 307, 308].includes(head.statusCode);
  if (isRedirect && location) {
    let target: URL | null;
    try {
      target = new URL(location, `http://${host}/`);
    } catch {
      target = null;
    }
    if (target?.protocol === 'https:') {
      const permanent = head.statusCode === 301 || head.statusCode === 308;
      return {
        status: 'PASS',
        detail: permanent
          ? `HTTP requests are permanently redirected to ${target.origin}.`
          : `HTTP requests are redirected to ${target.origin} (temporary redirect; a permanent 301/308 is preferred).`,
        httpStatus: head.statusCode,
        location,
        permanent,
      };
    }
    return {
      status: 'WARNING',
      detail: `HTTP requests are redirected, but not to HTTPS (${location}).`,
      httpStatus: head.statusCode,
      location,
      permanent: null,
    };
  }
  // A blocked/throttled/erroring answer (WAF bot challenge, rate limit, outage) says nothing
  // about whether the site redirects real visitors, so it must not be reported as "no redirect".
  if (
    [401, 403, 407, 429].includes(head.statusCode) ||
    head.statusCode >= 500
  ) {
    return {
      ...notAssessedRedirect(
        `The server answered the plain-HTTP check with status ${head.statusCode} (often bot protection or an outage), so the HTTP-to-HTTPS redirect could not be assessed.`,
      ),
      httpStatus: head.statusCode,
    };
  }
  return {
    status: 'WARNING',
    detail: `Plain HTTP is served (status ${head.statusCode}) without redirecting visitors to HTTPS.`,
    httpStatus: head.statusCode,
    location,
    permanent: null,
  };
}

async function probeHttpRedirect(
  host: string,
  address: string,
  port: number,
  timeoutMs: number,
): Promise<HttpsRedirectResult> {
  let socket: net.Socket | null = null;
  try {
    socket = await new Promise<net.Socket>((resolve, reject) => {
      const s = net.connect({ host: address, port });
      const timer = setTimeout(() => {
        s.destroy();
        reject(new Error('Connection timed out'));
      }, timeoutMs);
      s.once('connect', () => {
        clearTimeout(timer);
        resolve(s);
      });
      s.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
    });
    socket.write(request(host));
    const head = await readHead(socket, timeoutMs);
    return evaluateRedirect(host, head);
  } catch (error) {
    return notAssessedRedirect(
      `No HTTP response on port ${port} (${errorText(error)}), so the HTTP-to-HTTPS redirect could not be assessed.`,
    );
  } finally {
    socket?.destroy();
  }
}

/**
 * Read-only website security probe: one HTTPS connection (certificate trust,
 * expiry, HSTS header) and one plain-HTTP request (redirect to HTTPS). Redirects
 * are never followed and targets are limited to public addresses.
 */
export async function probeWebsiteHttps(
  domain: string,
  options: WebsiteProbeOptions = {},
): Promise<WebsiteHttpsProbeResult> {
  const httpPort = options.httpPort ?? 80;
  const httpsPort = options.httpsPort ?? 443;
  const timeoutMs = options.timeoutMs ?? 5_000;
  const resolveHost = options.resolveHost ?? resolvePublicAddresses;
  const now = (options.now ?? (() => new Date()))();

  let lastReason = 'no web server answered';
  for (const host of [domain, `www.${domain}`]) {
    let address: string;
    try {
      address = (await resolveHost(host))[0];
    } catch (error) {
      lastReason = errorText(error);
      continue;
    }
    try {
      const [https, redirect] = await Promise.all([
        probeHttps(host, address, httpsPort, timeoutMs, now),
        probeHttpRedirect(host, address, httpPort, timeoutMs),
      ]);
      return { host, reachable: true, redirect, ...https };
    } catch (error) {
      lastReason = errorText(error);
      // HTTPS unreachable on this host. Report the redirect only if HTTP
      // answered, then try the next candidate host.
      continue;
    }
  }

  return {
    host: null,
    reachable: false,
    certificate: unavailableCertificate(
      `The website HTTPS certificate could not be assessed (${lastReason}).`,
    ),
    redirect: notAssessedRedirect(
      'HTTP-to-HTTPS redirect could not be assessed because no website answered.',
    ),
    hsts: NO_HSTS,
  };
}
