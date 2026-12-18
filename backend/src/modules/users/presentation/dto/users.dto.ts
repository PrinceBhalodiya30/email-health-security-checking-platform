import { StrictBoolean } from '../../../../common/dto/strict-boolean.decorator';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Expose } from 'class-transformer';
import { IsOptional, IsString, MaxLength } from 'class-validator';

export class UpdateUserProfileDto {
  @ApiPropertyOptional({ example: 'Alex Mercer' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ example: 'Mercer Online Store' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  companyName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @StrictBoolean()
  marketingOptIn?: boolean;
}

export class DeleteAccountDto {
  @ApiPropertyOptional({ example: true })
  @StrictBoolean()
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
