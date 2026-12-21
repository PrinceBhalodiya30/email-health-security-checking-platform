import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { EnqueueDiagnosticsPingUseCase } from './application/enqueue-diagnostics-ping.use-case';
import { GetDiagnosticsPingStatusUseCase } from './application/get-diagnostics-ping-status.use-case';
import { GetQueueHealthUseCase } from './application/get-queue-health.use-case';
import { DIAGNOSTICS_QUEUE_PORT } from './domain/diagnostics-queue.port';
import { BullmqDiagnosticsQueueAdapter } from './infrastructure/bullmq-diagnostics-queue.adapter';
import { DiagnosticsController } from './presentation/diagnostics.controller';

@Module({
  imports: [AuthModule],
  controllers: [DiagnosticsController],
  providers: [
    EnqueueDiagnosticsPingUseCase,
    GetDiagnosticsPingStatusUseCase,
    GetQueueHealthUseCase,
    {
      provide: DIAGNOSTICS_QUEUE_PORT,
      useClass: BullmqDiagnosticsQueueAdapter,
    },
  ],
})
export class DiagnosticsExampleModule {}
