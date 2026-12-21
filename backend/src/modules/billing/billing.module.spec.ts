import { MODULE_METADATA } from '@nestjs/common/constants';
import { ProtectActivationRegistry } from './application/protect-activation.registry';
import { BillingModule } from './billing.module';

describe('BillingModule exports', () => {
  it('exports ProtectActivationRegistry so MonitoringService can register auto-activation', () => {
    const exportsList =
      (Reflect.getMetadata(MODULE_METADATA.EXPORTS, BillingModule) as
        | unknown[]
        | undefined) ?? [];
    expect(exportsList).toContain(ProtectActivationRegistry);
  });
});
