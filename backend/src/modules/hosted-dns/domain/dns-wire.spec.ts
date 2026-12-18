/* eslint-disable @typescript-eslint/require-await */
import * as dgram from 'node:dgram';
import * as net from 'node:net';
import { HostedZoneProvider, QTYPE, RCODE, handleDnsQuery } from './dns-wire';
import { HostedDnsServer } from '../infrastructure/hosted-dns-server';

const ZONE = 'hosted.example.net';
const LABEL = 'a1b2c3d4e5f6a7b8c9d0';

const provider: HostedZoneProvider = {
  zone: ZONE,
  async findTxt(label, kind) {
    if (label === LABEL && kind === 'DMARC') return 'v=DMARC1; p=reject';
    if (label === LABEL && kind === 'SPF')
      return `v=spf1 ${'ip4:203.0.113.5 '.repeat(40)}~all`;
    if (label === 'ffffffffffffffffffff') throw new Error('db down');
    return null;
  },
};

function query(
  name: string,
  type: number = QTYPE.TXT,
  opts: { flags?: number; cls?: number; id?: number } = {},
): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt16BE(opts.id ?? 0x1234, 0);
  header.writeUInt16BE(opts.flags ?? 0x0100, 2);
  header.writeUInt16BE(1, 4);
  const labels = name
    .split('.')
    .map((l) => Buffer.concat([Buffer.from([l.length]), Buffer.from(l)]));
  const tail = Buffer.alloc(4);
  tail.writeUInt16BE(type, 0);
  tail.writeUInt16BE(opts.cls ?? 1, 2);
  return Buffer.concat([header, ...labels, Buffer.from([0]), tail]);
}
const rcode = (b: Buffer) => b.readUInt16BE(2) & 0xf;
const aa = (b: Buffer) => Boolean(b.readUInt16BE(2) & 0x0400);
const tc = (b: Buffer) => Boolean(b.readUInt16BE(2) & 0x0200);
const ancount = (b: Buffer) => b.readUInt16BE(6);

describe('hosted authoritative DNS (4.9)', () => {
  it('answers TXT for an existing hosted DMARC name, authoritatively', async () => {
    const res = (await handleDnsQuery(
      query(`${LABEL}._dmarc.${ZONE}`),
      provider,
      'udp',
    )) as Buffer;
    expect(rcode(res)).toBe(RCODE.NOERROR);
    expect(aa(res)).toBe(true);
    expect(ancount(res)).toBe(1);
    expect(res.toString('latin1')).toContain('v=DMARC1; p=reject');
    expect(res.readUInt16BE(0)).toBe(0x1234);
  });

  it('is case-insensitive on the query name', async () => {
    const res = (await handleDnsQuery(
      query(`${LABEL.toUpperCase()}._DMARC.${ZONE.toUpperCase()}`),
      provider,
      'udp',
    )) as Buffer;
    expect(rcode(res)).toBe(RCODE.NOERROR);
  });

  it.each([
    'example.com',
    'google.com',
    'com',
    `${ZONE}.evil.com`,
    `x${ZONE}`,
    'hosted.example.net.attacker.org',
  ])('REFUSES unrelated name %s (no recursion, no AA)', async (name) => {
    const res = (await handleDnsQuery(query(name), provider, 'udp')) as Buffer;
    expect(rcode(res)).toBe(RCODE.REFUSED);
    expect(aa(res)).toBe(false);
    expect(ancount(res)).toBe(0);
  });

  it('REFUSES zone transfers, even for the owned zone', async () => {
    for (const t of [QTYPE.AXFR, QTYPE.IXFR]) {
      const res = (await handleDnsQuery(
        query(ZONE, t),
        provider,
        'tcp',
      )) as Buffer;
      expect(rcode(res)).toBe(RCODE.REFUSED);
    }
  });

  it('REFUSES non-IN classes', async () => {
    const res = (await handleDnsQuery(
      query(`${LABEL}._dmarc.${ZONE}`, QTYPE.TXT, { cls: 3 }),
      provider,
      'udp',
    )) as Buffer;
    expect(rcode(res)).toBe(RCODE.REFUSED);
  });

  it('NXDOMAIN for unknown, malformed and disabled hosted names inside the zone', async () => {
    for (const name of [
      `${'0'.repeat(20)}._dmarc.${ZONE}`,
      `${LABEL}._spf.sub.${ZONE}`,
      `foo.${ZONE}`,
      `${LABEL}._other.${ZONE}`,
    ]) {
      const res = (await handleDnsQuery(
        query(name),
        provider,
        'udp',
      )) as Buffer;
      expect(rcode(res)).toBe(RCODE.NXDOMAIN);
      expect(ancount(res)).toBe(0);
    }
  });

  it('NODATA (NOERROR, empty) for existing name but other record type', async () => {
    const res = (await handleDnsQuery(
      query(`${LABEL}._dmarc.${ZONE}`, 1 /* A */),
      provider,
      'udp',
    )) as Buffer;
    expect(rcode(res)).toBe(RCODE.NOERROR);
    expect(ancount(res)).toBe(0);
  });

  it('answers SOA and NS at the apex only', async () => {
    const soa = (await handleDnsQuery(
      query(ZONE, QTYPE.SOA),
      provider,
      'udp',
    )) as Buffer;
    expect(ancount(soa)).toBe(1);
    const ns = (await handleDnsQuery(
      query(ZONE, QTYPE.NS),
      provider,
      'udp',
    )) as Buffer;
    expect(ancount(ns)).toBe(1);
  });

  it('SERVFAIL (not an answer) when the backing store fails', async () => {
    const res = (await handleDnsQuery(
      query(`ffffffffffffffffffff._dmarc.${ZONE}`),
      provider,
      'udp',
    )) as Buffer;
    expect(rcode(res)).toBe(RCODE.SERVFAIL);
  });

  it('drops responses (no reflection) and runt packets', async () => {
    expect(
      await handleDnsQuery(
        query(`${LABEL}._dmarc.${ZONE}`, QTYPE.TXT, { flags: 0x8100 }),
        provider,
        'udp',
      ),
    ).toBeNull();
    expect(
      await handleDnsQuery(Buffer.from([1, 2, 3]), provider, 'udp'),
    ).toBeNull();
  });

  it('rejects compressed/garbled questions and unsupported opcodes without crashing', async () => {
    const ptr = Buffer.concat([
      query('a.b').subarray(0, 12),
      Buffer.from([0xc0, 0x0c, 0, 16, 0, 1]),
    ]);
    expect(rcode((await handleDnsQuery(ptr, provider, 'udp')) as Buffer)).toBe(
      RCODE.FORMERR,
    );
    const update = query(`${LABEL}._dmarc.${ZONE}`, QTYPE.TXT, {
      flags: 5 << 11,
    });
    expect(
      rcode((await handleDnsQuery(update, provider, 'udp')) as Buffer),
    ).toBe(RCODE.NOTIMP);
    const fuzz = Buffer.alloc(40, 0xff);
    fuzz.writeUInt16BE(0x0100, 2);
    fuzz.writeUInt16BE(1, 4);
    await expect(handleDnsQuery(fuzz, provider, 'udp')).resolves.toBeDefined();
  });

  it('truncates oversized UDP answers (TC) but serves them whole over TCP', async () => {
    const name = `${LABEL}._spf.${ZONE}`;
    const udp = (await handleDnsQuery(query(name), provider, 'udp')) as Buffer;
    expect(tc(udp)).toBe(true);
    expect(ancount(udp)).toBe(0);
    const tcp = (await handleDnsQuery(query(name), provider, 'tcp')) as Buffer;
    expect(tc(tcp)).toBe(false);
    expect(ancount(tcp)).toBe(1);
  });

  describe('real sockets', () => {
    let server: HostedDnsServer;
    let ports: { udpPort: number; tcpPort: number };
    beforeAll(async () => {
      server = new HostedDnsServer(provider, {
        host: '127.0.0.1',
        port: 0,
        perIpPerSecond: 1000,
        maxTcpConnections: 10,
        tcpIdleMs: 2000,
      });
      ports = await server.start();
    });
    afterAll(() => server.stop());

    it('serves over UDP and refuses unrelated names', async () => {
      const ask = (name: string) =>
        new Promise<Buffer>((resolve, reject) => {
          const sock = dgram.createSocket('udp4');
          const timer = setTimeout(() => {
            sock.close();
            reject(new Error('timeout'));
          }, 2000);
          sock.once('message', (m) => {
            clearTimeout(timer);
            sock.close();
            resolve(m);
          });
          sock.once('error', (err) => {
            clearTimeout(timer);
            reject(err);
          });
          sock.send(query(name), ports.udpPort, '127.0.0.1');
        });
      expect(rcode(await ask(`${LABEL}._dmarc.${ZONE}`))).toBe(RCODE.NOERROR);
      expect(rcode(await ask('example.com'))).toBe(RCODE.REFUSED);
    });

    it('serves over TCP with length framing, including the large SPF answer', async () => {
      const res = await new Promise<Buffer>((resolve, reject) => {
        const s = net.connect(ports.tcpPort, '127.0.0.1');
        const q = query(`${LABEL}._spf.${ZONE}`);
        const framed = Buffer.alloc(2 + q.length);
        framed.writeUInt16BE(q.length, 0);
        q.copy(framed, 2);
        let buf = Buffer.alloc(0);
        s.on('data', (d) => {
          buf = Buffer.concat([buf, d]);
          if (buf.length >= 2 && buf.length >= 2 + buf.readUInt16BE(0)) {
            s.end();
            resolve(buf.subarray(2));
          }
        });
        s.on('error', reject);
        s.write(framed);
        setTimeout(() => {
          s.destroy();
          reject(new Error('timeout'));
        }, 2000);
      });
      expect(rcode(res)).toBe(RCODE.NOERROR);
      expect(ancount(res)).toBe(1);
      expect(tc(res)).toBe(false);
    });
  });

  it('rate-limits per source IP by dropping excess queries', async () => {
    const limited = new HostedDnsServer(provider, {
      host: '127.0.0.1',
      port: 0,
      perIpPerSecond: 3,
      maxTcpConnections: 5,
      tcpIdleMs: 1000,
    });
    const { udpPort } = await limited.start();
    const sock = dgram.createSocket('udp4');
    let replies = 0;
    sock.on('message', () => {
      replies += 1;
    });
    for (let i = 0; i < 20; i += 1)
      sock.send(query(`${LABEL}._dmarc.${ZONE}`), udpPort, '127.0.0.1');
    await new Promise((r) => setTimeout(r, 400));
    sock.close();
    await limited.stop();
    expect(replies).toBeLessThanOrEqual(3);
    expect(replies).toBeGreaterThan(0);
  });
});
