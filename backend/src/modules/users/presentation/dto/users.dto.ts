import { ApiPropertyOptional } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import {
  IsBoolean,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';

export class UpdateUserProfileDto {
  @ApiPropertyOptional({ example: 'Alex Mercer' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: 'Mercer Online Store' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  companyName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  marketingOptIn?: boolean;
}

export class DeleteAccountDto {
  @ApiPropertyOptional({ example: true })
  @IsBoolean()
  confirm!: boolean;
}

export class UserProfileViewDto {
  @Expose()
  id!: string;

  @Expose()
  email!: string;

  @Expose()
  name!: string | null;

  @Expose()
  companyName!: string | null;

  @Expose()
  platformRole!: string;

  @Expose()
  marketingOptIn!: boolean;

  @Expose()
  emailVerifiedAt!: string | null;

  @Expose()
  lastLoginAt!: string | null;
}

export class UserSessionViewDto {
  @Expose()
  id!: string;

  @Expose()
  userAgent!: string | null;

  @Expose()
  createdAt!: string;

  @Expose()
  lastSeenAt!: string | null;

  @Expose()
  expiresAt!: string;

  @Expose()
  isCurrent!: boolean;
}
