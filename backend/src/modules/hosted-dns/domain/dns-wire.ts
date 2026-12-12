/**
 * Minimal authoritative-only DNS message handling (RFC 1035) for the hosted
 * zone. Deliberately tiny and strict:
 *  - never recurses; anything outside the owned zone is REFUSED;
 *  - only answers TXT (plus apex SOA/NS) for names that exist in the database;
 *  - never answers zone transfers (AXFR/IXFR) or responses (QR=1: no reflection);
 *  - question names with compression pointers are rejected (FORMERR).
 */
export const RCODE = {
  NOERROR: 0,
  FORMERR: 1,
  SERVFAIL: 2,
  NXDOMAIN: 3,
  NOTIMP: 4,
  REFUSED: 5,
} as const;

export const QTYPE = {
  NS: 2,
  SOA: 6,
  TXT: 16,
  IXFR: 251,
  AXFR: 252,
  ANY: 255,
} as const;
export const HOSTED_TTL_SECONDS = 60;
export const UDP_MAX_BYTES = 512;
const LABEL_RE = /^([a-f0-9]{20})\._(dmarc|spf)$/;

export type HostedKind = 'DMARC' | 'SPF';

export interface HostedZoneProvider {
  /** Lower-case zone apex without trailing dot, e.g. "hosted.example.net". */
  readonly zone: string;
  /** Rendered TXT value for an active hosted record, or null when none exists. */
  findTxt(label: string, kind: HostedKind): Promise<string | null>;
}

interface Question {
  name: string;
  type: number;
  cls: number;
  /** Raw question bytes (name + type + class) for echoing. */
  raw: Buffer;
}

function parseQuestion(msg: Buffer): Question | null {
  let offset = 12;
  const labels: string[] = [];
  let nameLen = 0;
  for (;;) {
    if (offset >= msg.length) return null;
    const len = msg[offset];
    if (len === 0) {
      offset += 1;
      break;
    }
    if (len > 63) return null; // compression pointers / extended labels
    if (offset + 1 + len > msg.length) return null;
    nameLen += len + 1;
    if (nameLen > 253) return null;
    labels.push(
      msg
        .subarray(offset + 1, offset + 1 + len)
        .toString('latin1')
        .toLowerCase(),
    );
    offset += 1 + len;
  }
  if (offset + 4 > msg.length) return null;
  return {
    name: labels.join('.'),
    type: msg.readUInt16BE(offset),
    cls: msg.readUInt16BE(offset + 2),
    raw: msg.subarray(12, offset + 4),
  };
}

function encodeName(name: string): Buffer {
  const parts: Buffer[] = [];
  for (const label of name.split('.').filter(Boolean)) {
    const b = Buffer.from(label, 'latin1');
    parts.push(Buffer.from([b.length]), b);
  }
  parts.push(Buffer.from([0]));
  return Buffer.concat(parts);
}

function rr(type: number, rdata: Buffer, ttl = HOSTED_TTL_SECONDS): Buffer {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(0xc00c, 0); // pointer to the question name
  head.writeUInt16BE(type, 2);
  head.writeUInt16BE(1, 4);
  head.writeUInt32BE(ttl, 6);
  head.writeUInt16BE(rdata.length, 10);
  return Buffer.concat([head, rdata]);
}

export function encodeTxtRdata(value: string): Buffer {
  const bytes = Buffer.from(value, 'utf8');
  const chunks: Buffer[] = [];
  for (let i = 0; i < bytes.length || i === 0; i += 255) {
    const part = bytes.subarray(i, i + 255);
    chunks.push(Buffer.from([part.length]), part);
  }
  return Buffer.concat(chunks);
}

function soaRdata(zone: string, serial: number): Buffer {
  const nums = Buffer.alloc(20);
  nums.writeUInt32BE(serial >>> 0, 0);
  nums.writeUInt32BE(3600, 4);
  nums.writeUInt32BE(600, 8);
  nums.writeUInt32BE(86_400, 12);
  nums.writeUInt32BE(HOSTED_TTL_SECONDS, 16);
  return Buffer.concat([
    encodeName(`ns1.${zone}`),
    encodeName(`hostmaster.${zone}`),
    nums,
  ]);
}

function header(
  id: number,
  flagsIn: number,
  rcode: number,
  counts: { qd: number; an: number; ns: number },
  authoritative: boolean,
  truncated = false,
): Buffer {
  const h = Buffer.alloc(12);
  h.writeUInt16BE(id, 0);
  const rd = flagsIn & 0x0100;
  const flags =
    0x8000 |
    (authoritative ? 0x0400 : 0) |
    (truncated ? 0x0200 : 0) |
    rd |
    rcode;
  h.writeUInt16BE(flags, 2);
  h.writeUInt16BE(counts.qd, 4);
  h.writeUInt16BE(counts.an, 6);
  h.writeUInt16BE(counts.ns, 8);
  return h;
}

/**
 * Returns the response bytes, or null when the packet must be dropped silently.
 * `transport` decides whether the 512-byte UDP limit applies.
 */
export async function handleDnsQuery(
  msg: Buffer,
  provider: HostedZoneProvider,
  transport: 'udp' | 'tcp',
  now: Date = new Date(),
): Promise<Buffer | null> {
  if (msg.length < 12) return null;
  const id = msg.readUInt16BE(0);
  const flags = msg.readUInt16BE(2);
  if (flags & 0x8000) return null; // a response, not a query
  const opcode = (flags >> 11) & 0xf;
  const qd = msg.readUInt16BE(4);

  const bare = (rcode: number) =>
    header(id, flags, rcode, { qd: 0, an: 0, ns: 0 }, false);
  if (opcode !== 0) return bare(RCODE.NOTIMP);
  if (qd !== 1) return bare(RCODE.FORMERR);
  const q = parseQuestion(msg);
  if (!q) return bare(RCODE.FORMERR);

  const zone = provider.zone;
  const reply = (
    rcode: number,
    authoritative: boolean,
    answers: Buffer[] = [],
    authority: Buffer[] = [],
  ): Buffer => {
    const body = Buffer.concat([q.raw, ...answers, ...authority]);
    const full = Buffer.concat([
      header(
        id,
        flags,
        rcode,
        { qd: 1, an: answers.length, ns: authority.length },
        authoritative,
      ),
      body,
    ]);
    if (transport === 'udp' && full.length > UDP_MAX_BYTES) {
      return Buffer.concat([
        header(id, flags, rcode, { qd: 1, an: 0, ns: 0 }, authoritative, true),
        q.raw,
      ]);
    }
    return full;
  };

  const inZone = q.name === zone || q.name.endsWith(`.${zone}`);
  if (
    !inZone ||
    q.type === QTYPE.AXFR ||
    q.type === QTYPE.IXFR ||
    (q.cls !== 1 && q.cls !== 255)
  ) {
    return reply(RCODE.REFUSED, false);
  }

  const serial = Math.floor(now.getTime() / 1000);
  const soa = rr(QTYPE.SOA, soaRdata(zone, serial));

  if (q.name === zone) {
    if (q.type === QTYPE.SOA || q.type === QTYPE.ANY) {
      return reply(RCODE.NOERROR, true, [soa]);
    }
    if (q.type === QTYPE.NS) {
      return reply(RCODE.NOERROR, true, [
        rr(QTYPE.NS, encodeName(`ns1.${zone}`)),
      ]);
    }
    return reply(RCODE.NOERROR, true, [], [soa]);
  }

  const relative = q.name.slice(0, -(zone.length + 1));
  const match = LABEL_RE.exec(relative);
  if (!match) return reply(RCODE.NXDOMAIN, true, [], [soa]);
  const kind: HostedKind = match[2] === 'dmarc' ? 'DMARC' : 'SPF';

  let value: string | null;
  try {
    value = await provider.findTxt(match[1], kind);
  } catch {
    return reply(RCODE.SERVFAIL, false);
  }
  if (value === null) return reply(RCODE.NXDOMAIN, true, [], [soa]);
  if (q.type === QTYPE.TXT || q.type === QTYPE.ANY) {
    return reply(RCODE.NOERROR, true, [rr(QTYPE.TXT, encodeTxtRdata(value))]);
  }
  return reply(RCODE.NOERROR, true, [], [soa]);
}
