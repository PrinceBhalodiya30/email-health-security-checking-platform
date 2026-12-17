/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- jest asymmetric matchers and mock calls are typed any */
import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { StaffJobsQueryDto } from '../presentation/dto/done-for-you.dto';
import { DoneForYouJobsService } from './done-for-you-jobs.service';
import { DoneForYouStaffService } from './done-for-you-staff.service';

function build() {
  const prisma = {
    service_jobs: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
    },
  };
  const service = new DoneForYouStaffService(
    prisma as unknown as PrismaService,
    {} as DoneForYouJobsService,
  );
  return { service, prisma };
}

describe('DoneForYouStaffService.listJobs search', () => {
  it('matches domain name or customer email case-insensitively, keeping status and paging', async () => {
    const { service, prisma } = build();
    await service.listJobs({
      status: 'QUEUED',
      search: '  Shop.Example ',
      page: 2,
      limit: 10,
    });
    const where = expect.objectContaining({
      status: 'QUEUED',
      OR: [
        {
          orders: {
            domain_name: { contains: 'Shop.Example', mode: 'insensitive' },
          },
        },
        {
          orders: {
            customer_email: { contains: 'Shop.Example', mode: 'insensitive' },
          },
        },
      ],
    });
    expect(prisma.service_jobs.count).toHaveBeenCalledWith({ where });
    expect(prisma.service_jobs.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where, skip: 10, take: 10 }),
    );
  });

  it('adds no OR clause for a blank search', async () => {
    const { service, prisma } = build();
    await service.listJobs({ search: '   ', page: 1, limit: 25 });
    const arg = prisma.service_jobs.count.mock.calls[0][0] as {
      where: Record<string, unknown>;
    };
    expect(arg.where).not.toHaveProperty('OR');
  });
});

describe('StaffJobsQueryDto search validation', () => {
  it('trims and accepts a search of up to 120 chars', async () => {
    const dto = plainToInstance(StaffJobsQueryDto, { search: '  abc  ' });
    expect(await validate(dto)).toHaveLength(0);
    expect(dto.search).toBe('abc');
  });

  it('rejects a search longer than 120 chars', async () => {
    const dto = plainToInstance(StaffJobsQueryDto, { search: 'a'.repeat(121) });
    expect(await validate(dto)).not.toHaveLength(0);
  });
});
