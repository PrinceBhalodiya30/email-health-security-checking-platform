import {
  Body,
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsOptional,
  IsString,
  ValidateNested,
} from 'class-validator';
import { DmarcService } from '../../dmarc/application/dmarc.service';

export class InboundAttachmentDto {
  @IsString()
  filename!: string;

  @IsString()
  contentType!: string;

  @IsString()
  contentBase64!: string;
}

export class InboundDmarcWebhookDto {
  @IsString()
  recipient!: string;

  @IsOptional()
  @IsString()
  sender?: string;

  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => InboundAttachmentDto)
  attachments!: InboundAttachmentDto[];
}

@ApiTags('protection')
@Controller('protection/dmarc')
export class DmarcInboundController {
  constructor(private readonly dmarcService: DmarcService) {}

  @Post('inbound')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({
    summary:
      'Provider-neutral webhook endpoint for inbound DMARC aggregate report emails',
  })
  async receiveInboundReport(
    @Headers('x-dmarc-signature') signatureHeader: string | undefined,
    @Body() dto: InboundDmarcWebhookDto,
  ) {
    const rawBody = JSON.stringify(dto);
    return this.dmarcService.ingestInboundWebhook({
      signatureHeader,
      rawBody,
      message: dto,
    });
  }
}
