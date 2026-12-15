import { Module } from '@nestjs/common';
import { RateLimitModule } from '../../infrastructure/rate-limit/rate-limit.module';
import { WorkspacesModule } from '../workspaces/workspaces.module';
import { TrustBadgeService } from './application/trust-badge.service';
import { PublicBadgesController } from './presentation/public-badges.controller';
import { TrustBadgeController } from './presentation/trust-badge.controller';

@Module({
  imports: [RateLimitModule, WorkspacesModule],
  controllers: [TrustBadgeController, PublicBadgesController],
  providers: [TrustBadgeService],
})
export class TrustBadgeModule {}
