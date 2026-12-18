import { ValidationPipe, ArgumentMetadata } from '@nestjs/common';
import { DeleteAccountDto } from '../../modules/users/presentation/dto/users.dto';
import { CloudflareApplyDto } from '../../modules/cloudflare/presentation/cloudflare.controller';
import { SetTrustBadgeDto } from '../../modules/trust-badge/presentation/dto/trust-badge.dto';
import { UpdateNotificationPreferencesDto } from '../../modules/notifications/presentation/dto/notifications.dto';

// Same options as backend/src/api/main.ts
const pipe = new ValidationPipe({
  whitelist: true,
  forbidNonWhitelisted: true,
  transform: true,
  transformOptions: { enableImplicitConversion: true },
});
const meta = (metatype: ArgumentMetadata['metatype']): ArgumentMetadata => ({
  type: 'body',
  metatype,
});

describe('StrictBoolean (implicit-conversion regression)', () => {
  it.each([
    ['DeleteAccountDto', DeleteAccountDto, 'confirm'],
    ['SetTrustBadgeDto', SetTrustBadgeDto, 'enabled'],
  ] as const)('%s accepts real booleans', async (_n, cls, key) => {
    await expect(
      pipe.transform({ [key]: true }, meta(cls)),
    ).resolves.toMatchObject({ [key]: true });
    await expect(
      pipe.transform({ [key]: false }, meta(cls)),
    ).resolves.toMatchObject({ [key]: false });
  });

  it.each([
    ['DeleteAccountDto', DeleteAccountDto, 'confirm', {}],
    ['SetTrustBadgeDto', SetTrustBadgeDto, 'enabled', {}],
    [
      'CloudflareApplyDto',
      CloudflareApplyDto,
      'confirm',
      {/* base fields validated elsewhere */},
    ],
  ] as const)(
    '%s rejects "false", "true", 0, 1, null, undefined',
    async (_n, cls, key, extra) => {
      for (const bad of ['false', 'true', '0', 0, 1, null, undefined, {}, []]) {
        await expect(
          pipe.transform({ ...extra, [key]: bad }, meta(cls)),
        ).rejects.toBeDefined();
      }
    },
  );

  it('optional preference flags reject the string "false" but allow omission', async () => {
    await expect(
      pipe.transform(
        { emailEnabled: 'false' },
        meta(UpdateNotificationPreferencesDto),
      ),
    ).rejects.toBeDefined();
    await expect(
      pipe.transform({}, meta(UpdateNotificationPreferencesDto)),
    ).resolves.toBeDefined();
    await expect(
      pipe.transform(
        { emailEnabled: false },
        meta(UpdateNotificationPreferencesDto),
      ),
    ).resolves.toMatchObject({ emailEnabled: false });
  });
});
