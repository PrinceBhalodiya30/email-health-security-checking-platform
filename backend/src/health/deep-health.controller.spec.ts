/* eslint-disable @typescript-eslint/unbound-method -- test doubles for fetch/Express */
import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
import { DeepHealthController } from './deep-health.controller';
import { HealthService } from './health.service';

describe('DeepHealthController', () => {
  const ok = {
    status: 'ok',
    checks: { database: 'up', redis: 'up', worker: 'up' },
    liveWorkers: 1,
    failedJobs: {},
    timestamp: 'now',
  };
  const build = (token: string, health: unknown = ok) =>
    new DeepHealthController(
      {
        getDeepHealth: jest.fn().mockResolvedValue(health),
      } as unknown as HealthService,
      new ConfigService({ HEALTH_CHECK_TOKEN: token }),
    );
  const res = () =>
    ({ status: jest.fn() }) as unknown as Response & { status: jest.Mock };

  it('is disabled (404) until a token is configured', async () => {
    await expect(build('').getDeepHealth('x', res())).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('rejects a missing or wrong token', async () => {
    await expect(
      build('secret').getDeepHealth(undefined, res()),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(
      build('secret').getDeepHealth('nope', res()),
    ).rejects.toBeInstanceOf(UnauthorizedException);
  });

  it('returns 200 when healthy and 503 when a dependency is down', async () => {
    const good = res();
    await build('secret').getDeepHealth('secret', good);
    expect(good.status).not.toHaveBeenCalled();
    const bad = res();
    await build('secret', { ...ok, status: 'unavailable' }).getDeepHealth(
      'secret',
      bad,
    );
    expect(bad.status).toHaveBeenCalledWith(503);
  });
});
