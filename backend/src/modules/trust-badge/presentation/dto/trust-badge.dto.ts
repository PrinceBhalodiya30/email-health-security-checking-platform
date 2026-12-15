import { IsBoolean } from 'class-validator';

export class SetTrustBadgeDto {
  @IsBoolean()
  enabled!: boolean;
}
