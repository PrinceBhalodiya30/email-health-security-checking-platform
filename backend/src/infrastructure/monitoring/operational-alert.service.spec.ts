/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access -- test doubles for fetch/Express */
import { ConfigService } from '@nestjs/config';
import { OperationalAlertService } from './operational-alert.service';

describe('OperationalAlertService', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  it('posts to the webhook once per cooldown window and never throws', async () => {
    const fn = jest.fn().mockResolvedValue({ ok: true, status: 200 });
    global.fetch = fn;
    const svc = new OperationalAlertService(
      new ConfigService({
        ALERT_WEBHOOK_URL: 'https://hooks.example.test/x',
        ALERT_COOLDOWN_SECONDS: 900,
      }),
    );
    const alert = {
      severity: 'critical' as const,
      title: 'API 5xx error',
      detail: '500 GET /x',
    };
    await expect(svc.send(alert)).resolves.toBe(true);
    await expect(svc.send(alert)).resolves.toBe(false); // duplicate suppressed
    expect(fn).toHaveBeenCalledTimes(1);
    const body = JSON.parse(
      (fn.mock.calls[0][1] as RequestInit).body as string,
    );
    expect(body.text).toContain('[CRITICAL] API 5xx error');
  });

  it('reports not-delivered when no webhook is configured', async () => {
    const fn = jest.fn();
    global.fetch = fn;
    const svc = new OperationalAlertService(new ConfigService({}));
    await expect(
      svc.send({ severity: 'warning', title: 't', detail: 'd' }),
    ).resolves.toBe(false);
    expect(fn).not.toHaveBeenCalled();
  });

  it('returns false instead of throwing when the webhook fails', async () => {
    global.fetch = jest.fn().mockRejectedValue(new Error('boom'));
    const svc = new OperationalAlertService(
      new ConfigService({ ALERT_WEBHOOK_URL: 'https://hooks.example.test/x' }),
    );
    await expect(
      svc.send({ severity: 'critical', title: 'x', detail: 'y' }),
    ).resolves.toBe(false);
  });
});
