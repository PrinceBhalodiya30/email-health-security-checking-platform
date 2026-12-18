import { StrictBoolean } from '../../../common/dto/strict-boolean.decorator';
import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpException,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  IsArray,
  
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Request } from 'express';
import { RateLimitService } from '../../../infrastructure/rate-limit/rate-limit.service';
import { SpfChecker } from '../../scanner/infrastructure/checkers/spf.checker';
import {
  DmarcGeneratorInput,
  generateDmarcRecord,
  generateMtaSts,
  generateSpfRecord,
  generateTlsRptRecord,
  MtaStsGeneratorInput,
  RecordGeneratorInputError,
  SpfGeneratorInput,
  TlsRptGeneratorInput,
} from '../application/record-generators';

const POLICY = ['none', 'quarantine', 'reject'] as const;

class SpfGeneratorDto implements SpfGeneratorInput {
  @IsOptional() @IsString() @MaxLength(253) domain?: string;
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(253, { each: true })
  includes?: string[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  ip4?: string[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @MaxLength(60, { each: true })
  ip6?: string[];
  @IsOptional() @StrictBoolean() useMx?: boolean;
  @IsOptional() @StrictBoolean() useA?: boolean;
  @IsOptional() @IsIn(['softfail', 'fail', 'neutral']) policy?:
    'softfail' | 'fail' | 'neutral';
  /** When true (default), nested includes are followed through live DNS. */
  @IsOptional() @StrictBoolean() countNestedLookups?: boolean;
}

class SpfAnalyzeDto {
  @IsOptional() @IsString() @MaxLength(253) domain?: string;
  @IsString() @MaxLength(2000) record!: string;
}

class DmarcGeneratorDto implements DmarcGeneratorInput {
  @IsOptional() @IsString() @MaxLength(253) domain?: string;
  @IsIn(POLICY) policy!: 'none' | 'quarantine' | 'reject';
  @IsOptional() @IsIn(POLICY) subdomainPolicy?:
    'none' | 'quarantine' | 'reject';
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(254, { each: true })
  rua?: string[];
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(254, { each: true })
  ruf?: string[];
  @IsOptional() @IsInt() @Min(0) @Max(100) pct?: number;
  @IsOptional() @IsIn(['r', 's']) adkim?: 'r' | 's';
  @IsOptional() @IsIn(['r', 's']) aspf?: 'r' | 's';
}

class MtaStsGeneratorDto implements MtaStsGeneratorInput {
  @IsString() @MaxLength(253) domain!: string;
  @IsIn(['testing', 'enforce', 'none']) mode!: 'testing' | 'enforce' | 'none';
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsString({ each: true })
  @MaxLength(253, { each: true })
  mx?: string[];
  @IsOptional() @IsInt() @Min(0) @Max(100_000_000) maxAgeSeconds?: number;
  @IsOptional() @IsString() @MaxLength(32) id?: string;
}

class TlsRptGeneratorDto implements TlsRptGeneratorInput {
  @IsOptional() @IsString() @MaxLength(253) domain?: string;
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(500, { each: true })
  rua!: string[];
}

/**
 * Stateless, unauthenticated helpers: they only return text. SPF lookup
 * counting performs DNS reads (never writes) and is rate limited per client.
 */
@ApiTags('record-tools')
@Controller('tools/records')
export class RecordToolsController {
  constructor(
    private readonly rateLimit: RateLimitService,
    private readonly spfChecker: SpfChecker,
  ) {}

  @Post('spf')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Generate an SPF record and count its DNS lookups' })
  async spf(@Body() dto: SpfGeneratorDto, @Req() req: Request) {
    await this.throttle(req, dto.countNestedLookups === false ? 'gen' : 'dns');
    const record = this.run(() => generateSpfRecord(dto));
    const analysis =
      dto.countNestedLookups === false
        ? null
        : await this.spfChecker
            .analyzeRecord(dto.domain ?? 'spf-generator.invalid', record.value)
            .catch(() => null);
    return { record, lookupAnalysis: analysis };
  }

  @Post('spf/analyze')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Count DNS lookups (including nested includes) in an SPF record',
  })
  async analyzeSpf(@Body() dto: SpfAnalyzeDto, @Req() req: Request) {
    await this.throttle(req, 'dns');
    return {
      lookupAnalysis: await this.spfChecker.analyzeRecord(
        dto.domain?.trim().toLowerCase() || 'spf-generator.invalid',
        dto.record,
      ),
    };
  }

  @Post('dmarc')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Generate a DMARC record' })
  async dmarc(@Body() dto: DmarcGeneratorDto, @Req() req: Request) {
    await this.throttle(req, 'gen');
    return { record: this.run(() => generateDmarcRecord(dto)) };
  }

  @Post('mta-sts')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Generate an MTA-STS DNS record and policy file' })
  async mtaSts(@Body() dto: MtaStsGeneratorDto, @Req() req: Request) {
    await this.throttle(req, 'gen');
    return this.run(() => generateMtaSts(dto));
  }

  @Post('tls-rpt')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Generate a TLS-RPT record' })
  async tlsRpt(@Body() dto: TlsRptGeneratorDto, @Req() req: Request) {
    await this.throttle(req, 'gen');
    return { record: this.run(() => generateTlsRptRecord(dto)) };
  }

  private run<T>(fn: () => T): T {
    try {
      return fn();
    } catch (error) {
      if (error instanceof RecordGeneratorInputError) {
        throw new BadRequestException({
          statusCode: 400,
          message: error.problems,
          error: 'Bad Request',
        });
      }
      throw error;
    }
  }

  private async throttle(req: Request, kind: 'gen' | 'dns'): Promise<void> {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const result = await this.rateLimit.consume(
      `ratelimit:record_tools:${kind}:${ip}`,
      kind === 'dns' ? 20 : 60,
      60,
    );
    if (!result.allowed) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Too many requests. Please wait a moment and try again.',
          retryAfterSeconds: result.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
  }
}
