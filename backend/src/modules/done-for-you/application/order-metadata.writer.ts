import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../../infrastructure/database/prisma.service';

/**
 * Atomic partial update of one top-level key of `orders.metadata` (jsonb). The worker and the API
 * both write to this column, so a read-modify-write of the whole document could overwrite the
 * other's keys. This merges only `key`, in one statement, and leaves every other key untouched.
 */
@Injectable()
export class OrderMetadataWriter {
  constructor(private readonly prisma: PrismaService) {}

  /** Shallow-merges `patch` into `metadata[key]`, creating it when absent. */
  async mergeKey(
    orderId: string,
    key: string,
    patch: Record<string, unknown>,
  ): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE orders
      SET metadata = jsonb_set(
            COALESCE(metadata, '{}'::jsonb),
            ARRAY[${key}::text],
            COALESCE(metadata -> ${key}::text, '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb
          ),
          updated_at = now()
      WHERE id = ${orderId}`;
  }

  /** Replaces one top-level key of `orders.metadata` atomically, leaving other keys untouched. */
  async setKey(orderId: string, key: string, value: unknown): Promise<void> {
    await setMetadataKey(this.prisma, orderId, key, value);
  }
}

/**
 * Replaces one top-level key of `orders.metadata` in a single statement, leaving every other key
 * untouched. Unlike a whole-document write, it cannot erase keys that another writer (worker or
 * API) saved after this one read the row. Accepts a transaction client.
 */
export async function setMetadataKey(
  db: Prisma.TransactionClient,
  orderId: string,
  key: string,
  value: unknown,
): Promise<void> {
  await db.$executeRaw`
    UPDATE orders
    SET metadata = jsonb_set(
          COALESCE(metadata, '{}'::jsonb),
          ARRAY[${key}::text],
          ${JSON.stringify(value)}::jsonb
        ),
        updated_at = now()
    WHERE id = ${orderId}`;
}
