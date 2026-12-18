import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsBoolean } from 'class-validator';

/**
 * Strict boolean for request DTOs.
 *
 * The global ValidationPipe uses `enableImplicitConversion`, which runs
 * `Boolean(value)` for `boolean`-typed properties, turning the string "false"
 * (or any non-empty string) into `true` before `@IsBoolean()` sees it. For
 * confirmation / consent flags that is unsafe. This decorator restores the raw
 * input so only real JSON booleans pass; strings, numbers and null are rejected.
 */
export function StrictBoolean(): PropertyDecorator {
  return applyDecorators(
    Transform(
      ({ obj, key }: { obj: Record<string, unknown>; key: string }) => obj[key],
    ),
    IsBoolean({
      message: ({ property }) =>
        `${property} must be a boolean value (true or false)`,
    }),
  );
}
