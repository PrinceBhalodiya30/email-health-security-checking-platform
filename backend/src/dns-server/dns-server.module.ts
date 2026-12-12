import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { validateEnv } from '../config/env.validation';
import { DatabaseModule } from '../infrastructure/database/database.module';
import { DnsModule } from '../infrastructure/dns/dns.module';
import { HostedDnsService } from '../modules/hosted-dns/application/hosted-dns.service';
import { WorkspaceAccessService } from '../modules/workspaces/application/workspace-access.service';

/**
 * Third process: the authoritative DNS listener. No HTTP, no queue processors.
 * It only reads hosted_dns_records through HostedDnsService.
 */
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateEnv }),
    DatabaseModule,
    DnsModule,
  ],
  // WorkspaceAccessService needs only Prisma; importing WorkspacesModule would
  // drag the queue/redis stack into a process that must stay minimal.
  providers: [WorkspaceAccessService, HostedDnsService],
})
export class DnsServerModule {}
