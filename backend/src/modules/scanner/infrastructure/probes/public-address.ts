import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { SsrfGuardService } from '../../../../infrastructure/security/ssrf-guard.service';

/**
 * Resolves a hostname for an outbound probe and refuses anything that is not a
 * public address (SSRF protection). The caller must connect to the returned,
 * already-validated address, never re-resolve the name.
 */
export type HostResolver = (hostname: string) => Promise<string[]>;

const ssrfGuard = new SsrfGuardService({} as never);

export const resolvePublicAddresses: HostResolver = async (hostname) => {
  if (isIP(hostname) !== 0) {
    throw new Error('Probe target must be a hostname, not an IP address');
  }
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  const ips = addresses.map((entry) => entry.address);
  if (ips.length === 0 || ips.some((ip) => ssrfGuard.isBlockedIp(ip))) {
    throw new Error('Probe target resolved to a non-public address');
  }
  return ips;
};

/** X.509 name fields may be a string or an array of strings. */
export function firstString(
  value: string | string[] | undefined | null,
): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return typeof value === 'string' && value.length > 0 ? value : null;
}
