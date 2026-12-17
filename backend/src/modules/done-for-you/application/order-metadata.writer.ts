import { Injectable } from '@nestjs/common';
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
}
