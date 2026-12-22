import { Module } from '@nestjs/common';
import { RateLimitModule } from '../../infrastructure/rate-limit/rate-limit.module';
import { EmailTestingService } from './application/email-testing.service';
import { EmailTestingInboundController } from './presentation/email-testing-inbound.controller';
import { EmailTestingController } from './presentation/email-testing.controller';

@Module({
  imports: [RateLimitModule],
  controllers: [EmailTestingController, EmailTestingInboundController],
  providers: [EmailTestingService],
  exports: [EmailTestingService],
})
export class EmailTestingModule {}
