import { Module } from '@nestjs/common';
import { DomainValidatorService } from '../../common/domain/domain-validator.service';
import { RateLimitModule } from '../../infrastructure/rate-limit/rate-limit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OrganisationsModule } from '../organisations/organisations.module';
import { DomainVerificationMaintenanceService } from './application/domain-verification-maintenance.service';
import { DomainVerificationService } from './application/domain-verification.service';
import { DomainsService } from './application/domains.service';
import { DomainsController } from './presentation/domains.controller';

@Module({
  imports: [OrganisationsModule, RateLimitModule, NotificationsModule],
  controllers: [DomainsController],
  providers: [
    DomainValidatorService,
    DomainsService,
    DomainVerificationService,
    DomainVerificationMaintenanceService,
  ],
  exports: [
    DomainsService,
    DomainVerificationService,
    DomainVerificationMaintenanceService,
  ],
})
export class DomainsModule {}
