/* eslint-disable @typescript-eslint/no-unsafe-assignment -- jest asymmetric matchers are typed any */
import { createDmarcServices } from './dmarc-services.factory';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bullmq';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { StoragePort } from '../../../infrastructure/storage/storage.port';
import { DnsResolver } from '../../../infrastructure/dns/dns-resolver.interface';
import { DmarcReportParserService } from './dmarc-report-parser.service';

function build(row: unknown, claimCount = 1) {
  const prisma = {
    dmarc_report_imports: {
      findUnique: jest.fn().mockResolvedValue(row),
      updateMany: jest.fn().mockResolvedValue({ count: claimCount }),
    },
  };
  const oldJob = {
    getState: jest.fn().mockResolvedValue('failed'),
    remove: jest.fn(),
  };
  const queue = { add: jest.fn(), getJob: jest.fn().mockResolvedValue(oldJob) };
  const services = createDmarcServices({
    prisma: prisma as unknown as PrismaService,
    parser: new DmarcReportParserService(),
    queue: queue as unknown as Queue,
    storage: {} as StoragePort,
    dns: {} as DnsResolver,
    config: {
      get: jest.fn((_k: string, d?: unknown) => d),
    } as unknown as ConfigService,
  });
  const service = services.service;
  return { service, prisma, queue, oldJob };
}

const failed = {
  id: 'imp-1',
  status: 'FAILED',
  domain_id: 'd1',
  user_id: 'u1',
};

describe('DmarcService.retryFailedImport (admin retry)', () => {
  it('moves FAILED to QUEUED, clears the error and replaces the failed job', async () => {
    const { service, prisma, queue, oldJob } = build(failed);
    const res = await service.retryFailedImport('imp-1');
    expect(res).toEqual({
      importId: 'imp-1',
      status: 'QUEUED',
      enqueued: true,
    });
    expect(prisma.dmarc_report_imports.updateMany).toHaveBeenCalledWith({
      where: { id: 'imp-1', status: 'FAILED' },
      data: expect.objectContaining({ status: 'QUEUED', error_code: null }),
    });
    expect(oldJob.remove).toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ importId: 'imp-1' }),
      expect.objectContaining({ jobId: 'dmarc-import-imp-1' }),
    );
  });

  it.each(['PROCESSED', 'DUPLICATE', 'QUEUED', 'PROCESSING'])(
    'refuses %s imports',
    async (status) => {
      const { service, queue } = build({ ...failed, status });
      await expect(service.retryFailedImport('imp-1')).rejects.toThrow(
        ConflictException,
      );
      expect(queue.add).not.toHaveBeenCalled();
    },
  );

  it('404s for a missing import and rejects a lost claim race', async () => {
    await expect(build(null).service.retryFailedImport('x')).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      build(failed, 0).service.retryFailedImport('imp-1'),
    ).rejects.toThrow(ConflictException);
  });

  it('leaves the import QUEUED for the recovery sweep when Redis is down', async () => {
    const { service, queue } = build(failed);
    queue.getJob.mockRejectedValue(new Error('redis down'));
    const res = await service.retryFailedImport('imp-1');
    expect(res.enqueued).toBe(false);
    expect(res.status).toBe('QUEUED');
  });
});
