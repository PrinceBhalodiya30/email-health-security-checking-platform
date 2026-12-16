import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { PAYMENT_PROVIDER, PaymentProviderPort } from './payment-provider.port';

/**
 * One payment-provider customer per workspace (workspace_billing_accounts, unique on
 * workspace+provider). The customer is created once, for the OWNER's email, and reused for every
 * later Protect or Done for You checkout, so duplicate Stripe customers are not created.
 */
@Injectable()
export class BillingCustomerService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(PAYMENT_PROVIDER) private readonly provider: PaymentProviderPort,
  ) {}

  async getOrCreate(workspaceId: string, ownerUserId: string): Promise<string> {
    const provider = this.provider.code;
    if (!provider) {
      // Unconfigured provider: createCustomer fails closed with 503.
      return (
        await this.provider.createCustomer({
          workspaceId,
          email: null,
          name: null,
        })
      ).customerId;
    }
    const existing = await this.find(workspaceId, provider);
    if (existing) return existing;

    const [user, workspace] = await Promise.all([
      this.prisma.users.findUnique({
        where: { id: ownerUserId },
        select: { email: true, name: true },
      }),
      this.prisma.workspaces.findUnique({
        where: { id: workspaceId },
        select: { name: true },
      }),
    ]);
    // The adapter uses a per-workspace idempotency key, so concurrent first checkouts converge on
    // one provider customer before the unique constraint is even reached.
    const { customerId } = await this.provider.createCustomer({
      workspaceId,
      email: user?.email ?? null,
      name: workspace?.name ?? user?.name ?? null,
    });
    try {
      await this.prisma.workspace_billing_accounts.create({
        data: {
          workspace_id: workspaceId,
          provider,
          provider_customer_id: customerId,
        },
      });
      return customerId;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const raced = await this.find(workspaceId, provider);
        if (raced) return raced;
      }
      throw error;
    }
  }

  /** The workspace's existing provider customer, or null. Never creates one. */
  async findExisting(workspaceId: string): Promise<string | null> {
    return this.provider.code
      ? this.find(workspaceId, this.provider.code)
      : null;
  }

  private async find(
    workspaceId: string,
    provider: string,
  ): Promise<string | null> {
    const row = await this.prisma.workspace_billing_accounts.findUnique({
      where: {
        workspace_id_provider: {
          workspace_id: workspaceId,
          provider,
        },
      },
      select: { provider_customer_id: true },
    });
    return row?.provider_customer_id ?? null;
  }
}
