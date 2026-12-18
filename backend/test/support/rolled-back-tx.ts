import { Prisma, PrismaClient } from '@prisma/client';

class Rollback extends Error {}

/** Runs `fn` in one interactive transaction that is ALWAYS rolled back. */
export async function inRolledBackTx(
  prisma: PrismaClient,
  fn: (tx: Prisma.TransactionClient) => Promise<void>,
): Promise<void> {
  try {
    await prisma.$transaction(
      async (tx) => {
        await fn(tx);
        throw new Rollback();
      },
      { timeout: 60_000, maxWait: 10_000 },
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}
