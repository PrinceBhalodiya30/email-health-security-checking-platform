import * as dgram from 'node:dgram';
import * as net from 'node:net';
import { Logger } from '@nestjs/common';
import { HostedZoneProvider, handleDnsQuery } from '../domain/dns-wire';

export interface DnsServerOptions {
  host: string;
  port: number;
  /** Max queries per source IP per second (UDP and TCP combined). */
  perIpPerSecond: number;
  maxTcpConnections: number;
  tcpIdleMs: number;
}

export const DEFAULT_DNS_SERVER_OPTIONS: Omit<
  DnsServerOptions,
  'host' | 'port'
> = {
  perIpPerSecond: 50,
  maxTcpConnections: 200,
  tcpIdleMs: 5_000,
};

const MAX_TCP_MESSAGE = 4096;

/** UDP + TCP listener around handleDnsQuery. Holds no business logic. */
export class HostedDnsServer {
  private readonly logger = new Logger(HostedDnsServer.name);
  private udp?: dgram.Socket;
  private tcp?: net.Server;
  private buckets = new Map<string, { windowStart: number; count: number }>();
  private tcpConnections = 0;
  private sweeper?: NodeJS.Timeout;

  constructor(
    private readonly provider: HostedZoneProvider,
    private readonly options: DnsServerOptions,
  ) {}

  private allow(ip: string): boolean {
    const now = Date.now();
    const bucket = this.buckets.get(ip);
    if (!bucket || now - bucket.windowStart >= 1000) {
      this.buckets.set(ip, { windowStart: now, count: 1 });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= this.options.perIpPerSecond;
  }

  async start(): Promise<{ udpPort: number; tcpPort: number }> {
    const udp = dgram.createSocket(
      this.options.host.includes(':') ? 'udp6' : 'udp4',
    );
    this.udp = udp;
    udp.on('message', (msg, rinfo) => {
      if (!this.allow(rinfo.address)) return; // drop: never amplify under flood
      handleDnsQuery(msg, this.provider, 'udp')
        .then((res) => {
          if (res) udp.send(res, rinfo.port, rinfo.address);
        })
        .catch((e: unknown) =>
          this.logger.warn(
            `udp query failed: ${e instanceof Error ? e.message : 'unknown'}`,
          ),
        );
    });
    udp.on('error', (e) => this.logger.error(`udp error: ${e.message}`));
    await new Promise<void>((resolve, reject) => {
      udp.once('error', reject);
      udp.bind(this.options.port, this.options.host, () => {
        udp.off('error', reject);
        resolve();
      });
    });
    const udpPort = udp.address().port;

    const tcp = net.createServer((socket) => this.onTcp(socket));
    this.tcp = tcp;
    tcp.maxConnections = this.options.maxTcpConnections;
    await new Promise<void>((resolve, reject) => {
      tcp.once('error', reject);
      tcp.listen(
        this.options.port === 0 ? udpPort : this.options.port,
        this.options.host,
        () => {
          tcp.off('error', reject);
          resolve();
        },
      );
    });
    const tcpPort = (tcp.address() as net.AddressInfo).port;
    this.sweeper = setInterval(() => this.buckets.clear(), 10_000);
    this.sweeper.unref();
    this.logger.log(
      `Hosted DNS listening on ${this.options.host} udp:${udpPort} tcp:${tcpPort}`,
    );
    return { udpPort, tcpPort };
  }

  private onTcp(socket: net.Socket): void {
    this.tcpConnections += 1;
    socket.setTimeout(this.options.tcpIdleMs, () => socket.destroy());
    let buffer = Buffer.alloc(0);
    const ip = socket.remoteAddress ?? 'unknown';
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > MAX_TCP_MESSAGE + 2) {
        socket.destroy();
        return;
      }
      while (buffer.length >= 2) {
        const len = buffer.readUInt16BE(0);
        if (len > MAX_TCP_MESSAGE) {
          socket.destroy();
          return;
        }
        if (buffer.length < 2 + len) break;
        const msg = buffer.subarray(2, 2 + len);
        buffer = buffer.subarray(2 + len);
        if (!this.allow(ip)) {
          socket.destroy();
          return;
        }
        handleDnsQuery(msg, this.provider, 'tcp')
          .then((res) => {
            if (!res || socket.destroyed) return;
            const framed = Buffer.alloc(2 + res.length);
            framed.writeUInt16BE(res.length, 0);
            res.copy(framed, 2);
            socket.write(framed);
          })
          .catch(() => socket.destroy());
      }
    });
    socket.on('error', () => socket.destroy());
    socket.on('close', () => {
      this.tcpConnections -= 1;
    });
  }

  async stop(): Promise<void> {
    if (this.sweeper) clearInterval(this.sweeper);
    await Promise.all([
      new Promise<void>((r) => (this.udp ? this.udp.close(() => r()) : r())),
      new Promise<void>((r) => (this.tcp ? this.tcp.close(() => r()) : r())),
    ]);
  }
}
