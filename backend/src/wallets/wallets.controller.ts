import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  ParseBoolPipe,
  Patch,
  Post,
  Query,
  Request,
} from '@nestjs/common';
import { RequirePermissions } from '../common/decorators/permissions.decorator.js';
import { Idempotent } from '../common/decorators/idempotent.decorator.js';
import { Roles } from '../common/decorators/roles.decorator.js';
import { msg } from '../common/i18n/locale-context.js';
import { AppPermission, UserRole } from '../database/enums.js';
import { UsersService } from '../users/users.service.js';
import { CreateWalletDto } from './dto/create-wallet.dto.js';
import { CustomerWalletOperationDto } from './dto/customer-wallet-operation.dto.js';
import { SetWalletLimitsDto } from './dto/set-wallet-limits.dto.js';
import { TopUpWalletDto } from './dto/top-up-wallet.dto.js';
import { UseWalletDto } from './dto/use-wallet.dto.js';
import { WalletsService } from './wallets.service.js';

type UserRequest = {
  user: { userId: string; username: string; role?: UserRole };
};

@Controller('wallets')
@RequirePermissions(AppPermission.VIEW_BALANCES)
export class WalletsController {
  constructor(
    private readonly wallets: WalletsService,
    private readonly users: UsersService,
  ) {}

  @Get()
  findAll(
    @Query('includeInactive', new ParseBoolPipe({ optional: true }))
    includeInactive?: boolean,
  ) {
    return this.wallets.findAll(includeInactive ?? false);
  }

  @RequirePermissions(AppPermission.MANAGE_ASSETS)
  @Idempotent()
  @Post()
  create(@Body() dto: CreateWalletDto, @Request() request: UserRequest) {
    // Removing the limits is the owner's decision, not an asset manager's.
    if (dto.unlimited && request.user.role !== UserRole.ADMIN)
      throw new ForbiddenException(
        msg({
          ar: 'إلغاء حد المحفظة متاح للمدير فقط',
          en: 'Only an admin can remove wallet limits',
        }),
      );
    return this.wallets.create(dto, request.user.username);
  }

  @RequirePermissions(AppPermission.TOP_UP_ASSETS)
  @Idempotent()
  @Post(':id/top-up')
  async topUp(
    @Param('id') id: string,
    @Body() dto: TopUpWalletDto,
    @Request() request: UserRequest,
  ) {
    await this.users.assertAmountLimit(
      request.user.userId,
      'maxTopUpAmount',
      dto.amount,
    );
    return this.wallets.topUp(id, dto, request.user.username);
  }

  @RequirePermissions(AppPermission.USE_WALLETS)
  @Idempotent()
  @Post(':id/use')
  use(
    @Param('id') id: string,
    @Body() dto: UseWalletDto,
    @Request() request: UserRequest,
  ) {
    return this.wallets.customerOperation(
      id,
      { direction: 'send', amount: dto.amount, reference: dto.reference, purpose: dto.purpose },
      request.user.username,
    );
  }

  @RequirePermissions(AppPermission.USE_WALLETS)
  @Idempotent()
  @Post(':id/customer-operation')
  customerOperation(
    @Param('id') id: string,
    @Body() dto: CustomerWalletOperationDto,
    @Request() request: UserRequest,
  ) {
    return this.wallets.customerOperation(id, dto, request.user.username);
  }

  @Roles(UserRole.ADMIN)
  @Idempotent()
  @Patch(':id/limits')
  setLimits(@Param('id') id: string, @Body() dto: SetWalletLimitsDto) {
    return this.wallets.setUnlimited(id, dto.unlimited);
  }

  @RequirePermissions(AppPermission.MANAGE_ASSETS)
  @Idempotent()
  @Patch(':id/status')
  setStatus(
    @Param('id') id: string,
    @Body('active', ParseBoolPipe) active: boolean,
  ) {
    return this.wallets.setActive(id, active);
  }

  @RequirePermissions(AppPermission.MANAGE_ASSETS)
  @Idempotent()
  @Delete(':id')
  remove(@Param('id') id: string, @Request() request: UserRequest) {
    return this.wallets.remove(id, request.user.username);
  }
}
