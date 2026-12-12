import { Inject, Injectable, Optional } from '@nestjs/common';
import { RedisService } from '../../../infrastructure/redis/redis.service';
import {
  assertValidPublicScanAccess,
  PublicScanRecord,
  PublicScanStatusView,
} from '../domain/public-scan.entity';
import {
  PUBLIC_SCAN_REPOSITORY,
  PublicScanRepositoryPort,
} from '../domain/public-scan.repository.port';
import { PublicScanStatusResponseDto } from '../presentation/dto/public-scan-response.dto';

export type { PublicScanStatusView };

@Injectable()
export class GetPublicScanStatusUseCase {
  constructor(
    @Inject(PUBLIC_SCAN_REPOSITORY)
    private readonly scanRepository: PublicScanRepositoryPort,
    @Optional()
    private readonly redisService?: RedisService,
  ) {}

  async execute(
    scanId: string,
    accessToken: string | undefined,
  ): Promise<PublicScanStatusView> {
    const scan = await this.scanRepository.findById(scanId);
    const verified = assertValidPublicScanAccess(scan, accessToken);

    const completedChecks = await this.resolveCompletedChecks(verified);

    return PublicScanStatusResponseDto.fromDomain(verified, completedChecks);
  }

  /**
   * RUNNING: live progress from Redis (best-effort).
   * COMPLETE/PARTIAL: the check types actually persisted for the report, so the
   * progress screen can never show a check as done that the report lacks.
   */
  private async resolveCompletedChecks(
    scan: PublicScanRecord,
  ): Promise<string[]> {
    if (scan.status === 'RUNNING') {
      return (await this.redisService?.getScanCompletedChecks(scan.id)) ?? [];
    }
    if (scan.status === 'COMPLETE' || scan.status === 'PARTIAL') {
      const withReport = await this.scanRepository.findWithReportById(scan.id);
      return withReport?.checks.map((check) => check.checkType) ?? [];
    }
    return [];
  }
}
