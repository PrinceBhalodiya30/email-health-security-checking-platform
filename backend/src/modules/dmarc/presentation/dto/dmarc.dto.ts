import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class UpdateSenderDecisionDto {
  @ApiProperty({ enum: ['UNREVIEWED', 'APPROVED', 'BLOCKED', 'IGNORED'] })
  @IsIn(['UNREVIEWED', 'APPROVED', 'BLOCKED', 'IGNORED'])
  status!: 'UNREVIEWED' | 'APPROVED' | 'BLOCKED' | 'IGNORED';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

/** Largest base64 attachment we accept (10 MB report ~ 14 MB base64). */
const MAX_BASE64_CHARS = 15 * 1024 * 1024;

export class PostmarkAttachmentDto {
  @IsOptional()
  @IsString()
  @MaxLength(255)
  Name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(MAX_BASE64_CHARS)
  Content?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  ContentType?: string;
}

export class PostmarkRecipientDto {
  @IsOptional()
  @IsString()
  @MaxLength(320)
  Email?: string;
}

/**
 * Postmark inbound webhook body. Postmark sends many more fields than we use;
 * unknown ones are stripped (whitelist) but not rejected, so the payload is
 * validated in the controller with its own options rather than by the global
 * pipe, which would reject (forbidNonWhitelisted) every real Postmark request.
 */
export class PostmarkInboundDto {
  @IsOptional()
  @IsString()
  @MaxLength(320)
  OriginalRecipient?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => PostmarkRecipientDto)
  ToFull?: PostmarkRecipientDto[];

  @IsOptional()
  @IsString()
  @MaxLength(MAX_BASE64_CHARS)
  RawEmail?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @ValidateNested({ each: true })
  @Type(() => PostmarkAttachmentDto)
  Attachments?: PostmarkAttachmentDto[];
}
