import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export class CreateEmailTestDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  domainId?: string;
}

export class ListEmailTestsQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  domainId?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 20, minimum: 1, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  limit?: number = 20;
}

export class PostmarkHeaderDto {
  @IsString()
  @MaxLength(200)
  Name!: string;

  @IsString()
  @MaxLength(8000)
  Value!: string;
}

export class PostmarkRecipientDto {
  @IsOptional()
  @IsString()
  @MaxLength(320)
  Email?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  MailboxHash?: string;
}

export class PostmarkEmailTestInboundDto {
  @IsOptional()
  @IsString()
  @MaxLength(320)
  From?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  Subject?: string;

  @IsOptional()
  @IsString()
  @MaxLength(320)
  OriginalRecipient?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  To?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  MailboxHash?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  MessageID?: string;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PostmarkRecipientDto)
  ToFull?: PostmarkRecipientDto[];

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PostmarkHeaderDto)
  Headers?: PostmarkHeaderDto[];

  @IsOptional()
  @IsString()
  @MaxLength(200_000)
  RawHeaders?: string;
}
