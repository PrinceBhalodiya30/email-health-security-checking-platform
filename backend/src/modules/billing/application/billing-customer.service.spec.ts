import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';
import { BillingCustomerService } from './billing-customer.service';
import { PaymentProviderPort } from './payment-provider.port';

function build(existing: string | null, createError?: unknown) {
  const findUnique = jest
    .fn()
    .mockResolvedValueOnce(existing ? { provider_customer_id: existing } : null)
    .mockResolvedValue({ provider_customer_id: 'cus_winner' });
  const create = createError
    ? jest.fn().mockRejectedValue(createError)
    : jest.fn().mockResolvedValue({});
  const prisma = {
    workspace_billing_accounts: { findUnique, create },
    users: {
      findUnique: jest.fn().mockResolvedValue({ email: 'o@x.test', name: 'O' }),
    },
    workspaces: { findUnique: jest.fn().mockResolvedValue({ name: 'Shop' }) },
  } as unknown as PrismaService;
  const createCustomer = jest.fn().mockResolvedValue({ customerId: 'cus_new' });
  const provider = {
    code: 'STRIPE',
    createCustomer,
  } as unknown as PaymentProviderPort;
  return {
    service: new BillingCustomerService(prisma, provider),
    createCustomer,
    create,
  };
}

describe('BillingCustomerService', () => {
  it('reuses the stored customer without calling the provider', async () => {
    const { service, createCustomer } = build('cus_old');
    await expect(service.getOrCreate('ws', 'u')).resolves.toBe('cus_old');
    expect(createCustomer).not.toHaveBeenCalled();
  });

  it('creates and stores a customer the first time', async () => {
    const { service, createCustomer, create } = build(null);
    await expect(service.getOrCreate('ws', 'u')).resolves.toBe('cus_new');
    expect(createCustomer).toHaveBeenCalledWith({
      workspaceId: 'ws',
      email: 'o@x.test',
      name: 'Shop',
    });
    expect(create).toHaveBeenCalledWith({
      data: {
        workspace_id: 'ws',
        provider: 'STRIPE',
        provider_customer_id: 'cus_new',
      },
    });
  });

  it('converges on the winning row when two checkouts race', async () => {
    const err = new Prisma.PrismaClientKnownRequestError('dup', {
      code: 'P2002',
      clientVersion: 'x',
    });
    const { service } = build(null, err);
    await expect(service.getOrCreate('ws', 'u')).resolves.toBe('cus_winner');
  });
});
