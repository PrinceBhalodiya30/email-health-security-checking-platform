import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { DnsServerModule } from './dns-server.module';
import { HostedDnsService } from '../modules/hosted-dns/application/hosted-dns.service';
import {
  DEFAULT_DNS_SERVER_OPTIONS,
  HostedDnsServer,
} from '../modules/hosted-dns/infrastructure/hosted-dns-server';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(DnsServerModule);
  const config = app.get(ConfigService);
  const server = new HostedDnsServer(app.get(HostedDnsService), {
    host: config.get<string>('HOSTED_DNS_BIND', '127.0.0.1'),
    port: config.get<number>('HOSTED_DNS_PORT', 5300),
    ...DEFAULT_DNS_SERVER_OPTIONS,
  });
  await server.start();
  const shutdown = async () => {
    await server.stop();
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

bootstrap().catch((error: unknown) => {
  new Logger('DnsServer').error(
    error instanceof Error ? error.message : 'startup failed',
  );
  process.exit(1);
});
