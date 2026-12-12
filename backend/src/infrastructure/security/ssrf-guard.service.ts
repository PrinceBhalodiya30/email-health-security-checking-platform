import { isIP } from 'node:net';
import { Inject, Injectable } from '@nestjs/common';
import { DNS_RESOLVER, DnsResolver } from '../dns/dns-resolver.interface';

export class SsrfBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return (
    (((parts[0] << 24) >>> 0) |
      (parts[1] << 16) |
      (parts[2] << 8) |
      parts[3]) >>>
    0
  );
}

function inIpv4Cidr(ipInt: number, base: string, prefix: number): boolean {
  const mask = prefix === 0 ? 0 : (~0 << (32 - prefix)) >>> 0;
  return (ipInt & mask) === (ipv4ToInt(base) & mask);
}

const BLOCKED_IPV4_CIDRS: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8], // "This" network
  ['10.0.0.0', 8], // Private RFC1918
  ['100.64.0.0', 10], // CGNAT RFC6598
  ['127.0.0.0', 8], // Loopback
  ['169.254.0.0', 16], // Link-local & cloud metadata (169.254.169.254)
  ['172.16.0.0', 12], // Private RFC1918
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // Deprecated 6to4 relay anycast
  ['192.168.0.0', 16], // Private RFC1918
  ['198.18.0.0', 15], // Benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // Multicast
  ['240.0.0.0', 4], // Reserved / Broadcast
];

/**
 * Parses a valid IPv6 literal into eight 16-bit groups. Handles "::"
 * compression and an embedded dotted-quad tail. Returns null if malformed.
 */
export function parseIpv6(ip: string): number[] | null {
  let text = ip.split('%')[0];
  const lastColon = text.lastIndexOf(':');
  const tail = text.slice(lastColon + 1);
  if (tail.includes('.')) {
    if (isIP(tail) !== 4) {
      return null;
    }
    const [a, b, c, d] = tail.split('.').map(Number);
    text =
      text.slice(0, lastColon + 1) +
      (((a << 8) | b) >>> 0).toString(16) +
      ':' +
      (((c << 8) | d) >>> 0).toString(16);
  }
  const halves = text.split('::');
  if (halves.length > 2) {
    return null;
  }
  const toGroups = (part: string): string[] =>
    part === '' ? [] : part.split(':');
  const head = toGroups(halves[0]);
  const rest = halves.length === 2 ? toGroups(halves[1]) : [];
  const missing = 8 - head.length - rest.length;
  if ((halves.length === 1 && missing !== 0) || missing < 0) {
    return null;
  }
  const groups = [
    ...head,
    ...Array<string>(halves.length === 2 ? missing : 0).fill('0'),
    ...rest,
  ];
  if (groups.length !== 8) {
    return null;
  }
  const parsed = groups.map((g) =>
    /^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN,
  );
  return parsed.some(Number.isNaN) ? null : parsed;
}

@Injectable()
export class SsrfGuardService {
  constructor(
    @Inject(DNS_RESOLVER)
    private readonly dnsResolver: DnsResolver,
  ) {}

  isBlockedIp(rawIp: string): boolean {
    const ip = rawIp.trim().toLowerCase();
    const version = isIP(ip);
    if (version === 0) {
      return true;
    }

    if (version === 4) {
      const ipInt = ipv4ToInt(ip);
      return BLOCKED_IPV4_CIDRS.some(([base, prefix]) =>
        inIpv4Cidr(ipInt, base, prefix),
      );
    }

    // IPv6: parse into 8 hextets so every textual form of the same address
    // (compressed, expanded, dotted-quad tail) is evaluated identically.
    const hextets = parseIpv6(ip);
    if (!hextets) {
      return true;
    }
    return this.isBlockedIpv6(hextets);
  }

  private isBlockedIpv6(h: readonly number[]): boolean {
    const embeddedV4 = (hi: number, lo: number): string =>
      `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    const first5Zero = h.slice(0, 5).every((x) => x === 0);

    // ::/96 covers unspecified (::), loopback (::1) and deprecated
    // IPv4-compatible addresses (::a.b.c.d) - none are valid public targets.
    if (first5Zero && h[5] === 0) {
      return true;
    }

    // IPv4-mapped ::ffff:0:0/96 - judge by the embedded IPv4 address.
    if (first5Zero && h[5] === 0xffff) {
      return this.isBlockedIp(embeddedV4(h[6], h[7]));
    }

    // 64:ff9b::/96 (NAT64) and 64:ff9b:1::/48 (local-use NAT64) can reach
    // IPv4 hosts through a translator, so they are not accepted as public.
    if (h[0] === 0x64 && h[1] === 0xff9b && (h[2] === 0 || h[2] === 1)) {
      return true;
    }

    const first = h[0];
    return (
      (first === 0x100 && h[1] === 0 && h[2] === 0 && h[3] === 0) || // 100::/64 discard
      first === 0x2002 || // 6to4 2002::/16
      (first === 0x2001 && h[1] === 0) || // Teredo 2001::/32
      (first === 0x2001 && h[1] === 0x0db8) || // documentation 2001:db8::/32
      (first & 0xfe00) === 0xfc00 || // unique local fc00::/7
      (first & 0xffc0) === 0xfe80 || // link-local fe80::/10
      (first & 0xffc0) === 0xfec0 || // deprecated site-local fec0::/10
      (first & 0xff00) === 0xff00 // multicast ff00::/8
    );
  }

  /**
   * Resolves A and AAAA records for a hostname and rejects if any resolved IP
   * is private, loopback, link-local, multicast, reserved, or if no public IP exists.
   */
  async resolveAndValidatePublicHost(
    hostname: string,
  ): Promise<{ addresses: Array<{ address: string; family: 4 | 6 }> }> {
    const [v4Result, v6Result] = await Promise.allSettled([
      this.dnsResolver.resolveA(hostname),
      this.dnsResolver.resolveAaaa(hostname),
    ]);

    const addresses: Array<{ address: string; family: 4 | 6 }> = [];

    if (v4Result.status === 'fulfilled') {
      for (const addr of v4Result.value) {
        if (this.isBlockedIp(addr)) {
          throw new SsrfBlockedError(
            'Target host resolved to a restricted IPv4 address',
          );
        }
        addresses.push({ address: addr, family: 4 });
      }
    }

    if (v6Result.status === 'fulfilled') {
      for (const addr of v6Result.value) {
        if (this.isBlockedIp(addr)) {
          throw new SsrfBlockedError(
            'Target host resolved to a restricted IPv6 address',
          );
        }
        addresses.push({ address: addr, family: 6 });
      }
    }

    if (addresses.length === 0) {
      throw new SsrfBlockedError(
        'Target host did not resolve to any public IP address',
      );
    }

    return { addresses };
  }
}
