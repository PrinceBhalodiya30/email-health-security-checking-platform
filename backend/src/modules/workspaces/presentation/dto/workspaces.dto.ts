import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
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
