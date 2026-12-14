import { Global, Module } from '@nestjs/common';
import { OperationalAlertService } from './operational-alert.service';

@Global()
@Module({
  providers: [OperationalAlertService],
  exports: [OperationalAlertService],
})
export class OperationalAlertModule {}
