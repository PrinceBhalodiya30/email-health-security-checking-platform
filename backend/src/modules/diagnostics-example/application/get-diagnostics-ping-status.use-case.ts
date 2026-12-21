import { Inject, Injectable } from '@nestjs/common';
import {
  DIAGNOSTICS_QUEUE_PORT,
  DiagnosticsPingJobStatus,
  DiagnosticsQueuePort,
} from '../domain/diagnostics-queue.port';

@Injectable()
export class GetDiagnosticsPingStatusUseCase {
  constructor(
    @Inject(DIAGNOSTICS_QUEUE_PORT)
    private readonly diagnosticsQueue: DiagnosticsQueuePort,
  ) {}

  execute(jobId: string): Promise<DiagnosticsPingJobStatus | null> {
    const trimmed = jobId.trim();
    if (!trimmed || trimmed.length > 200) {
      return Promise.resolve(null);
    }
    return this.diagnosticsQueue.getPingStatus(trimmed);
  }
}
