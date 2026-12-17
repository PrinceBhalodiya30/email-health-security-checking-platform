import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { openServiceJobIdForDomain } from './service-job-link';

const prismaWith = (findFirst: jest.Mock) =>
  ({ service_jobs: { findFirst } }) as unknown as PrismaService;

describe('openServiceJobIdForDomain', () => {
  it('returns the open paid job for the domain and only looks at open, paid jobs', async () => {
    const findFirst = jest.fn().mockResolvedValue({ id: 'job-1' });
    await expect(
      openServiceJobIdForDomain(prismaWith(findFirst), 'dom-1'),
    ).resolves.toBe('job-1');
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          domain_id: 'dom-1',
          status: { notIn: ['DONE', 'CANCELED'] },
          orders: { status: { in: ['PAID', 'PARTIALLY_REFUNDED'] } },
        },
      }),
    );
  });

  it('returns null when there is no open job', async () => {
    const findFirst = jest.fn().mockResolvedValue(null);
    await expect(
      openServiceJobIdForDomain(prismaWith(findFirst), 'd'),
    ).resolves.toBeNull();
  });

  it('never fails the DNS operation when the lookup fails', async () => {
    const findFirst = jest.fn().mockRejectedValue(new Error('db down'));
    await expect(
      openServiceJobIdForDomain(prismaWith(findFirst), 'd'),
    ).resolves.toBeNull();
    await expect(
      openServiceJobIdForDomain({} as PrismaService, 'd'),
    ).resolves.toBeNull();
  });
});
