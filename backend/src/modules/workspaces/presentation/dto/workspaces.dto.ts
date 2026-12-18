import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  ValidateIf,
} from 'class-validator';

export class CreateWorkspaceDto {
  @ApiProperty({ example: 'Acme Client' })
  @IsString()
  @MaxLength(100)
  name!: string;
}

export class UpdateWorkspaceDto {
  @ApiProperty({ example: 'Acme Client' })
  @IsString()
  @MaxLength(100)
  name!: string;
}

export class UpdateWorkspaceMemberDto {
  @ApiProperty({ enum: ['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'] })
  @IsIn(['OWNER', 'ADMIN', 'MEMBER', 'VIEWER'])
  role!: 'OWNER' | 'ADMIN' | 'MEMBER' | 'VIEWER';
}

export class CreateWorkspaceInvitationDto {
  @ApiProperty({ example: 'teammate@example.com' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsEmail()
  @MaxLength(254)
  email!: string;

  @ApiProperty({ enum: ['ADMIN', 'MEMBER', 'VIEWER'] })
  @IsIn(['ADMIN', 'MEMBER', 'VIEWER'])
  role!: 'ADMIN' | 'MEMBER' | 'VIEWER';
}

export class AcceptWorkspaceInvitationDto {
  @ApiPropertyOptional({ description: 'Opaque invitation token' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  token?: string;
}

export class UpdateWorkspaceBrandingDto {
  @ApiPropertyOptional({ nullable: true })
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @IsString()
  @MaxLength(80)
  companyName?: string | null;

  @ApiPropertyOptional({ nullable: true, description: 'https URL only' })
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @IsString()
  @MaxLength(500)
  logoUrl?: string | null;

  @ApiPropertyOptional({ nullable: true, example: '#1A2B3C' })
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @IsString()
  @Matches(/^#[0-9A-Fa-f]{6}$/)
  brandColor?: string | null;

  @ApiPropertyOptional({ nullable: true })
  @ValidateIf((_o, v) => v !== null && v !== undefined)
  @IsString()
  @MaxLength(500)
  reportFooter?: string | null;
}
