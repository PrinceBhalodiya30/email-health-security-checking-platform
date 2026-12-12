import { StreamableFile } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Response } from 'express';
import { AuthenticatedContext } from '../../auth/domain/auth.types';
import { FixEmailService } from '../application/fix-email.service';
import { FixPackGeneratorService } from '../application/fix-pack-generator.service';
import { FixPlanService } from '../application/fix-plan.service';
import { FixWizardGeneratorService } from '../application/fix-wizard-generator.service';
import {
  FixPackQueryDto,
  FixPlanProviderQueryDto,
  FixWizardController,
} from './fix-wizard.controller';

const ctx = { userId: 'user-1' } as AuthenticatedContext;

function buildPlan(providerId: 'cloudflare' | 'generic') {
  return new FixWizardGeneratorService().generateFromScan({
    scanId: 'scan-1',
    domain: 'seller.example.com',
    providerId,
    checks: [
      {
        checkType: 'DMARC',
        status: 'FAIL',
        summary: 'Missing DMARC',
        observedValue: null,
        recommendationCode: 'ADD_DMARC_RECORD',
        evidence: null,
      },
    ],
    findings: [],
  });
}

describe('FixWizardController fix pack download and provider selection', () => {
  const getFixPackPlan = jest.fn();
  const getFixPlan = jest.fn();
  const createOrGetFixPlan = jest.fn();
  const controller = new FixWizardController(
    {
      getFixPackPlan,
      getFixPlan,
      createOrGetFixPlan,
    } as unknown as FixPlanService,
    {} as FixEmailService,
    new FixPackGeneratorService({} as never),
  );
  const set = jest.fn<void, [Record<string, string>]>();
  const res = { set } as unknown as Response;

  beforeEach(() => jest.clearAllMocks());

  it('streams a CSV attachment for the authorised user and forwards the provider', async () => {
    getFixPackPlan.mockResolvedValue(buildPlan('cloudflare'));
    const file = await controller.downloadFixPack(
      'scan-1',
      ctx,
      { format: 'csv', provider: 'cloudflare' },
      res,
    );
    expect(file).toBeInstanceOf(StreamableFile);
    expect(getFixPackPlan).toHaveBeenCalledWith(
      'scan-1',
      'user-1',
      'cloudflare',
    );
    const headers = set.mock.calls[0][0];
    expect(headers['Content-Type']).toContain('text/csv');
    expect(headers['Content-Disposition']).toBe(
      'attachment; filename="fix-pack-seller.example.com.csv"',
    );
    expect(headers['Cache-Control']).toBe('no-store');
    expect(headers['X-Content-Type-Options']).toBe('nosniff');
  });

  it('defaults to TXT and includes provider-specific steps', async () => {
    getFixPackPlan.mockResolvedValue(buildPlan('cloudflare'));
    await controller.downloadFixPack('scan-1', ctx, {}, res);
    const headers = set.mock.calls[0][0];
    expect(headers['Content-Disposition']).toContain('.txt');
    const text = new FixPackGeneratorService({} as never)
      .render(buildPlan('cloudflare'), 'TXT')
      .buffer.toString('utf8');
    expect(text).toContain('DNS provider steps:');
    expect(text).toMatch(/Cloudflare/i);
  });

  it('does not leak access: an authorisation error from the service propagates', async () => {
    getFixPackPlan.mockRejectedValue(new Error('forbidden'));
    await expect(
      controller.downloadFixPack('scan-1', ctx, {}, res),
    ).rejects.toThrow('forbidden');
    expect(set).not.toHaveBeenCalled();
  });

  it('passes the provider override to plan endpoints', async () => {
    await controller.getByScan('scan-1', ctx, { provider: 'godaddy' });
    expect(getFixPlan).toHaveBeenCalledWith('scan-1', 'user-1', 'godaddy');
    await controller.createFromScan('scan-1', ctx, { provider: 'route53' });
    expect(createOrGetFixPlan).toHaveBeenCalledWith(
      'scan-1',
      'user-1',
      'route53',
    );
  });

  it('validates provider and format query values', async () => {
    const ok = plainToInstance(FixPackQueryDto, {
      provider: 'route53',
      format: 'JSON',
    });
    expect(await validate(ok)).toHaveLength(0);
    const badProvider = plainToInstance(FixPlanProviderQueryDto, {
      provider: 'evil',
    });
    expect(await validate(badProvider)).not.toHaveLength(0);
    const badFormat = plainToInstance(FixPackQueryDto, { format: 'PDF' });
    expect(await validate(badFormat)).not.toHaveLength(0);
  });
});
