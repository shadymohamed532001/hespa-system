import { IsBoolean } from 'class-validator';

export class SetWalletLimitsDto {
  @IsBoolean()
  unlimited: boolean;
}
