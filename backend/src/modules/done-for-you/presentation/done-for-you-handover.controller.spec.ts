import {
  ConflictException,
  ServiceUnavailableException,
  StreamableFile,
} from '@nestjs/common';
import type { AuthenticatedContext } from '../../auth/domain/auth.types';
import { DoneForYouHandoverPdfService } from '../application/done-for-you-handover-pdf.service';
import { DoneForYouOrdersService } from '../application/done-for-you-orders.service';
import { DoneForYouController } from './done-for-you.controller';

const ctx = { userId: 'u1' } as unknown as AuthenticatedContext;
const ids = ['ws-1', 'ord-1'] as const;

function build(order: unknown, withPdf = true) {
  const orders = { getOrder: jest.fn().mockResolvedValue(order) };
  const pdf = new DoneForYouHandoverPdfService();
  const controller = new DoneForYouController(
    orders as unknown as DoneForYouOrdersService,
    withPdf ? pdf : undefined,
    undefined,
  );
  const res = { set: jest.fn() };
  return { controller, orders, res };
}

describe('DoneForYouController.downloadHandover', () => {
  it('checks workspace access through getOrder and returns a PDF attachment', async () => {
    const { controller, orders, res } = build({
      completionReport: {
        generatedAt: '2026-12-20T00:00:00Z',
        domain: 'shop.example',
        before: null,
        after: null,
        scoreChange: null,
        agreedFixes: [],
        fixPlanSteps: [],
        teamNotes: null,
        summary: 'Done.',
      },
    });
    const out = await controller.downloadHandover(ctx, ...ids, res as never);
    expect(orders.getOrder).toHaveBeenCalledWith('u1', 'ws-1', 'ord-1');
    expect(out).toBeInstanceOf(StreamableFile);
    expect(res.set).toHaveBeenCalledWith(
      expect.objectContaining({
        'Content-Type': 'application/pdf',
        'Cache-Control': 'no-store',
      }),
    );
  });

  it('refuses until the job is completed', async () => {
    const { controller, res } = build({ completionReport: null });
    await expect(
      controller.downloadHandover(ctx, ...ids, res as never),
    ).rejects.toThrow(ConflictException);
  });

  it('propagates access errors from getOrder', async () => {
    const { controller, orders, res } = build(null);
    orders.getOrder.mockRejectedValue(new Error('forbidden'));
    await expect(
      controller.downloadHandover(ctx, ...ids, res as never),
    ).rejects.toThrow('forbidden');
  });

  it('is unavailable without the PDF service', async () => {
    const { controller, res } = build({}, false);
    await expect(
      controller.downloadHandover(ctx, ...ids, res as never),
    ).rejects.toThrow(ServiceUnavailableException);
  });
});
