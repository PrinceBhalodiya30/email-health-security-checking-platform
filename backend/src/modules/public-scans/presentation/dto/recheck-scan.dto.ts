import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, Matches, MaxLength } from 'class-validator';
import { ScannerCheckType } from '../../../scanner/domain/scanner.types';

const RECHECKABLE_CHECK_TYPES: ScannerCheckType[] = [
  'MX',
  'SPF',
  'DKIM',
  'DMARC',
  'MTA_STS',
  'TLS_RPT',
  'DNSSEC',
  'CAA',
  'BLOCKLISTS',
  'LOOKALIKE_DOMAINS',
  'FORGOTTEN_SERVICES',
  'DOMAIN_EXPIRY',
  'TLS_CERTIFICATE',
];

export class CheckDkimSelectorDto {
  @ApiProperty({ example: 'kl' })
  @IsString()
  @MaxLength(63)
  @Matches(/^[a-z0-9._-]+$/i, {
    message:
      'DKIM selector may only contain letters, digits, dots, underscores, and hyphens.',
  })
  selector!: string;
}

export class RecheckCheckDto {
  @ApiProperty({ enum: RECHECKABLE_CHECK_TYPES, example: 'DMARC' })
  @IsString()
  @IsIn(RECHECKABLE_CHECK_TYPES)
  checkType!: ScannerCheckType;
}
