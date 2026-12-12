import { Module } from '@nestjs/common';
import { RetentionService } from './application/retention.service';

/** Worker-side data retention. Imported by the worker module only. */
@Module({
  providers: [RetentionService],
  exports: [RetentionService],
})
export class RetentionModule {}
