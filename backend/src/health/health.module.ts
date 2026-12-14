import { Module } from '@nestjs/common';
import { ClientErrorsController } from './client-errors.controller';
import { DeepHealthController } from './deep-health.controller';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';
import { ReadyController } from './ready.controller';

@Module({
  controllers: [
    HealthController,
    ReadyController,
    DeepHealthController,
    ClientErrorsController,
  ],
  providers: [HealthService],
})
export class HealthModule {}
