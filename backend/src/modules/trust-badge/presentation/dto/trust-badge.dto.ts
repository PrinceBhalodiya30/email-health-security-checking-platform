import { StrictBoolean } from '../../../../common/dto/strict-boolean.decorator';

export class SetTrustBadgeDto {
  @StrictBoolean()
  enabled!: boolean;
}
