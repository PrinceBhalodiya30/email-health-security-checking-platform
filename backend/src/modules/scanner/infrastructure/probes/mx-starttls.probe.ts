import * as net from 'node:net';
import * as tls from 'node:tls';
import {
  firstString,
  HostResolver,
  resolvePublicAddresses,
} from './public-address';

export type MxProbeStatus = 'PASS' | 'WARNING' | 'FAIL' | 'SKIPPED';

export interface MxStartTlsHostResult {
  host: string;
  status: MxProbeStatus;
  /** Plain-language reason, always set. */
  detail: string;
  /** Why the probe was skipped (only when status is SKIPPED). */
  skippedReason: string | null;
  startTlsOffered: boolean | null;
  tlsVersion: string | null;
  cipher: string | null;
  certificate: {
    subject: string | null;
    issuer: string | null;
    validTo: string | null;
    daysRemaining: number | null;
    trusted: boolean | null;
    authorizationError: string | null;
  } | null;
}

export interface MxStartTlsProbeOptions {
  port?: number;
  /** TCP connect + banner budget. */
  connectTimeoutMs?: number;
  /** Budget for each later protocol step. */
  stepTimeoutMs?: number;
  ehloHostname?: string;
  /** Test seam: extra trusted CA so a fixture certificate can be verified as trusted. Defaults to the system store. */
  ca?: string | Buffer;
  resolveHost?: HostResolver;
  now?: () => Date;
}

const DEFAULT_PORT = 25;
const DEFAULT_CONNECT_TIMEOUT_MS = 5_000;
const DEFAULT_STEP_TIMEOUT_MS = 5_000;
const MAX_REPLY_BYTES = 16 * 1024;

class SkipProbe extends Error {}

function baseResult(host: string): MxStartTlsHostResult {
  return {
    host,
    status: 'SKIPPED',
    detail: '',
    skippedReason: null,
    startTlsOffered: null,
    tlsVersion: null,
    cipher: null,
    certificate: null,
  };
}

/** Reads one complete (possibly multi-line) SMTP reply. */
function readReply(
  socket: net.Socket,
  timeoutMs: number,
): Promise<{ code: number; lines: string[] }> {
  return new Promise((resolve, reject) => {
    let buffer = '';
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('latin1');
      if (buffer.length > MAX_REPLY_BYTES) {
        cleanup();
        reject(new Error('SMTP reply too large'));
        return;
      }
      const lines = buffer.split(/\r?\n/).filter((line) => line.length > 0);
      const last = lines[lines.length - 1];
      if (last && /^\d{3}( |$)/.test(last) && /\r?\n$/.test(buffer)) {
        cleanup();
        resolve({ code: Number(last.slice(0, 3)), lines });
      }
    };
    const onError = (error: Error) => {
      cleanup();
      reject(error);
    };
    const onClose = () => {
      cleanup();
      reject(new Error('Connection closed by server'));
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for SMTP reply'));
    }, timeoutMs);
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

function connectTcp(
  address: string,
  port: number,
  timeoutMs: number,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: address, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Connection timed out'));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function upgradeToTls(
  socket: net.Socket,
  host: string,
  timeoutMs: number,
  ca?: string | Buffer,
): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const secure = tls.connect({
      socket,
      servername: host,
      // Observation only: we want to report what the server negotiates, not
      // refuse it. Old protocol versions are allowed so they can be reported.
      rejectUnauthorized: false,
      minVersion: 'TLSv1',
      ciphers: 'DEFAULT:@SECLEVEL=0',
      ...(ca ? { ca } : {}),
    });
    const timer = setTimeout(() => {
      secure.destroy();
      reject(new Error('TLS handshake timed out'));
    }, timeoutMs);
    secure.once('secureConnect', () => {
      clearTimeout(timer);
      resolve(secure);
    });
    secure.once('error', (error) => {
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    });
  });
}

function classifyTlsVersion(version: string | null): 'OK' | 'LEGACY' {
  return version === 'TLSv1.2' || version === 'TLSv1.3' ? 'OK' : 'LEGACY';
}

/**
 * Probes one MX host on port 25: banner, EHLO, STARTTLS, TLS handshake, then a
 * polite QUIT. It never sends mail, never issues MAIL FROM and makes exactly one
 * connection. If the connection cannot be made or the server refuses to talk
 * (typical of egress-filtered port 25 or policy blocks) the result is SKIPPED,
 * never FAIL: a blocked probe is not evidence that the server lacks TLS.
 */
export async function probeMxStartTls(
  host: string,
  options: MxStartTlsProbeOptions = {},
): Promise<MxStartTlsHostResult> {
  const port = options.port ?? DEFAULT_PORT;
  const connectTimeout = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
  const stepTimeout = options.stepTimeoutMs ?? DEFAULT_STEP_TIMEOUT_MS;
  const ehlo = options.ehloHostname ?? 'domainpulse-scanner.local';
  const resolveHost = options.resolveHost ?? resolvePublicAddresses;
  const now = options.now ?? (() => new Date());
  const result = baseResult(host);
  let socket: net.Socket | null = null;
  let secure: tls.TLSSocket | null = null;

  const skip = (reason: string): never => {
    throw new SkipProbe(reason);
  };

  try {
    let addresses: string[];
    try {
      addresses = await resolveHost(host);
    } catch (error) {
      return skipped(
        result,
        `Host could not be safely resolved: ${messageOf(error)}`,
      );
    }

    try {
      socket = await connectTcp(addresses[0], port, connectTimeout);
    } catch (error) {
      return skipped(
        result,
        `Could not connect to port ${port} (${messageOf(error)}). Outbound port 25 is commonly blocked, so this is not treated as a failure.`,
      );
    }

    const banner = await readReply(socket, connectTimeout).catch((error) =>
      skip(`No SMTP greeting received (${messageOf(error)}).`),
    );
    if (banner.code !== 220) {
      skip(
        `Server greeting was ${banner.code}, not 220 (policy block or greylisting).`,
      );
    }

    socket.write(`EHLO ${ehlo}\r\n`);
    const ehloReply = await readReply(socket, stepTimeout).catch((error) =>
      skip(`EHLO was not answered (${messageOf(error)}).`),
    );
    if (ehloReply.code !== 250) {
      skip(`EHLO was rejected with ${ehloReply.code}.`);
    }
    const offered = ehloReply.lines.some((line) =>
      /^250[- ]STARTTLS\s*$/i.test(line.trim()),
    );
    result.startTlsOffered = offered;
    if (!offered) {
      result.status = 'WARNING';
      result.detail =
        'The server did not advertise STARTTLS, so mail to this host can be delivered unencrypted.';
      socket.write('QUIT\r\n');
      return result;
    }

    socket.write('STARTTLS\r\n');
    const startReply = await readReply(socket, stepTimeout).catch((error) =>
      skip(`STARTTLS command was not answered (${messageOf(error)}).`),
    );
    if (startReply.code !== 220) {
      result.status = 'FAIL';
      result.detail = `The server advertised STARTTLS but answered the command with ${startReply.code}.`;
      return result;
    }

    try {
      secure = await upgradeToTls(socket, host, stepTimeout, options.ca);
    } catch (error) {
      result.status = 'FAIL';
      result.detail = `STARTTLS was advertised but the TLS handshake failed: ${messageOf(error)}.`;
      return result;
    }

    const version = secure.getProtocol();
    const cipher = secure.getCipher();
    const cert = secure.getPeerCertificate();
    const validTo = cert?.valid_to ? new Date(cert.valid_to) : null;
    const daysRemaining =
      validTo && !Number.isNaN(validTo.getTime())
        ? Math.floor((validTo.getTime() - now().getTime()) / 86_400_000)
        : null;
    const authorizationError = secure.authorized
      ? null
      : String(secure.authorizationError ?? 'UNTRUSTED');

    result.tlsVersion = version;
    result.cipher = cipher?.name ?? null;
    result.certificate = {
      subject: firstString(cert?.subject?.CN),
      issuer: firstString(cert?.issuer?.CN) ?? firstString(cert?.issuer?.O),
      validTo:
        validTo && !Number.isNaN(validTo.getTime())
          ? validTo.toISOString()
          : null,
      daysRemaining,
      trusted: secure.authorized,
      authorizationError,
    };

    const problems: string[] = [];
    let status: MxProbeStatus = 'PASS';
    if (daysRemaining !== null && daysRemaining < 0) {
      status = 'FAIL';
      problems.push('the mail server certificate has expired');
    }
    if (classifyTlsVersion(version) === 'LEGACY') {
      if (status !== 'FAIL') status = 'WARNING';
      problems.push(
        `it negotiated ${version ?? 'an unknown TLS version'} (TLS 1.2 or newer is expected)`,
      );
    }
    if (!secure.authorized && status === 'PASS') {
      status = 'WARNING';
      problems.push(
        `its certificate is not publicly trusted for this hostname (${authorizationError})`,
      );
    }
    if (
      daysRemaining !== null &&
      daysRemaining >= 0 &&
      daysRemaining <= 14 &&
      status === 'PASS'
    ) {
      status = 'WARNING';
      problems.push(`the certificate expires in ${daysRemaining} day(s)`);
    }
    result.status = status;
    result.detail =
      problems.length === 0
        ? `STARTTLS negotiated ${version} with a trusted certificate.`
        : `STARTTLS works, but ${problems.join('; ')}.`;

    secure.write('QUIT\r\n');
    return result;
  } catch (error) {
    if (error instanceof SkipProbe) {
      return skipped(result, error.message);
    }
    return skipped(result, `Probe aborted: ${messageOf(error)}`);
  } finally {
    const closing = secure ?? socket;
    if (closing) {
      closing.end();
      const hard = setTimeout(() => closing.destroy(), 500);
      hard.unref();
    }
  }
}

function skipped(
  result: MxStartTlsHostResult,
  reason: string,
): MxStartTlsHostResult {
  result.status = 'SKIPPED';
  result.skippedReason = reason;
  result.detail = `Skipped: ${reason}`;
  return result;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code ? `${code}: ${error.message}` : error.message;
  }
  return 'unknown error';
}

export interface MxStartTlsSummary {
  overall: MxProbeStatus;
  hosts: MxStartTlsHostResult[];
  probedHostCount: number;
  note: string;
}

export function summariseMxProbes(
  hosts: MxStartTlsHostResult[],
): MxStartTlsSummary {
  const assessed = hosts.filter((h) => h.status !== 'SKIPPED');
  let overall: MxProbeStatus = 'SKIPPED';
  if (assessed.some((h) => h.status === 'FAIL')) overall = 'FAIL';
  else if (assessed.some((h) => h.status === 'WARNING')) overall = 'WARNING';
  else if (assessed.length > 0) overall = 'PASS';
  const note =
    hosts.length === 0
      ? 'No mail servers were available to probe.'
      : overall === 'SKIPPED'
        ? 'Mail-server TLS was not assessed: port 25 could not be reached from the scanner. This is not a failure.'
        : assessed.length < hosts.length
          ? `${assessed.length} of ${hosts.length} mail server(s) could be assessed; the rest were skipped.`
          : `All ${hosts.length} probed mail server(s) were assessed.`;
  return { overall, hosts, probedHostCount: hosts.length, note };
}
