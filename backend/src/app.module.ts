import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Schema1790087699416 } from './database/migrations/1790087699416-Schema.js';
import { LegacySchemaRepair1790087699417 } from './database/migrations/1790087699417-LegacySchemaRepair.js';
import { OperationsHardening1790087699418 } from './database/migrations/1790087699418-OperationsHardening.js';
import { RefreshTokens1790087699419 } from './database/migrations/1790087699419-RefreshTokens.js';
import { WalletOperations1790087699420 } from './database/migrations/1790087699420-WalletOperations.js';
import { WalletOwner1790087699421 } from './database/migrations/1790087699421-WalletOwner.js';
import { DevicePushTokens1790087699422 } from './database/migrations/1790087699422-DevicePushTokens.js';
import { EmployeeManageInventory1790087699423 } from './database/migrations/1790087699423-EmployeeManageInventory.js';
import { WalletCustomerCashFee1790087699424 } from './database/migrations/1790087699424-WalletCustomerCashFee.js';
import { FawryDailyDrop1790087699425 } from './database/migrations/1790087699425-FawryDailyDrop.js';
import { CollectionIncomingSplits1790087699426 } from './database/migrations/1790087699426-CollectionIncomingSplits.js';
import { FawryDeposits1790087699427 } from './database/migrations/1790087699427-FawryDeposits.js';
import { ProfitAccountType1790087699428 } from './database/migrations/1790087699428-ProfitAccountType.js';
import { ProfitQrAccountType1790087699429 } from './database/migrations/1790087699429-ProfitQrAccountType.js';
import { AgentCredit1790087699430 } from './database/migrations/1790087699430-AgentCredit.js';
import { AgentCreditPayments1790087699431 } from './database/migrations/1790087699431-AgentCreditPayments.js';
import { OwnerWithdrawal1790087699432 } from './database/migrations/1790087699432-OwnerWithdrawal.js';
import { PurchaseVisa1790087699433 } from './database/migrations/1790087699433-PurchaseVisa.js';
import { PurchaseVisaDetails1790087699434 } from './database/migrations/1790087699434-PurchaseVisaDetails.js';
import { CollectionPurchaseVisa1790087699435 } from './database/migrations/1790087699435-CollectionPurchaseVisa.js';
import { ProfitBasicOpenLimit1790087699437 } from './database/migrations/1790087699437-ProfitBasicOpenLimit.js';
import { PurchaseVisaOptionalCard1790087699438 } from './database/migrations/1790087699438-PurchaseVisaOptionalCard.js';
import { AccountsModule } from './accounts/accounts.module.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { AuthModule } from './auth/auth.module.js';
import { JwtAuthGuard } from './common/guards/jwt-auth.guard.js';
import { PermissionsGuard } from './common/guards/permissions.guard.js';
import { RolesGuard } from './common/guards/roles.guard.js';
import { LocaleMiddleware } from './common/i18n/locale.middleware.js';
import { SecurityModule } from './common/security.module.js';
import { ProfitVisibilityInterceptor } from './common/interceptors/profit-visibility.interceptor.js';
import { validateConfig } from './config/validate-config.js';
import { CollectionsModule } from './collections/collections.module.js';
import { ShopDebtsModule } from './shop-debts/shop-debts.module.js';
import { ShopDebtMovement } from './database/entities/shop-debt-movement.entity.js';
import { ShopDebts1790087699439 } from './database/migrations/1790087699439-ShopDebts.js';
import { RetireRegularProfit1790087699440 } from './database/migrations/1790087699440-RetireRegularProfit.js';
import { FawryDailyWithdrawLimit1790087699441 } from './database/migrations/1790087699441-FawryDailyWithdrawLimit.js';
import { UnlimitedWallets1790087699443 } from './database/migrations/1790087699443-UnlimitedWallets.js';
import {
  AppNotification,
  AgentCreditPayment,
  AuditEvent,
  DailyClose,
  Collection,
  DevicePushToken,
  FawryDailyDrop,
  FawryDeposit,
  FinancialAccount,
  InventoryProduct,
  InventorySale,
  InventoryStockMovement,
  InventoryTreasury,
  IdempotencyRecord,
  LedgerEntry,
  Machine,
  PurchaseVisa,
  RefreshToken,
  Treasury,
  User,
  Wallet,
} from './database/entities/index.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { LedgerModule } from './ledger/ledger.module.js';
import { MachinesModule } from './machines/machines.module.js';
import { PurchaseVisasModule } from './purchase-visas/purchase-visas.module.js';
import { NotificationsModule } from './notifications/notifications.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { TreasuryModule } from './treasury/treasury.module.js';
import { UsersModule } from './users/users.module.js';
import { WalletsModule } from './wallets/wallets.module.js';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true, validate: validateConfig }),
    ThrottlerModule.forRoot([
      {
        name: 'default',
        ttl: 60_000,
        limit: 120,
        blockDuration: 60_000,
      },
    ]),
    TypeOrmModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        type: 'postgres',
        host: config.get('DB_HOST', 'localhost'),
        port: Number(config.get('DB_PORT', 5432)),
        username: config.get('DB_USER', 'hesba'),
        password: config.get('DB_PASSWORD', 'hesba'),
        database: config.get('DB_NAME', 'hesba'),
        entities: [
          User,
          AgentCreditPayment,
          ShopDebtMovement,
          FawryDailyDrop,
          FawryDeposit,
          FinancialAccount,
          Wallet,
          Machine,
          PurchaseVisa,
          Treasury,
          Collection,
          LedgerEntry,
          AppNotification,
          DevicePushToken,
          InventoryProduct,
          InventorySale,
          InventoryTreasury,
          IdempotencyRecord,
          AuditEvent,
          DailyClose,
          InventoryStockMovement,
          RefreshToken,
        ],
        synchronize:
          config.get('NODE_ENV', 'development') !== 'production' &&
          config.get('DB_SYNC', 'true') === 'true',
        migrations: [
          Schema1790087699416,
          LegacySchemaRepair1790087699417,
          OperationsHardening1790087699418,
          RefreshTokens1790087699419,
          WalletOperations1790087699420,
          WalletOwner1790087699421,
          DevicePushTokens1790087699422,
          EmployeeManageInventory1790087699423,
          WalletCustomerCashFee1790087699424,
          FawryDailyDrop1790087699425,
          CollectionIncomingSplits1790087699426,
          FawryDeposits1790087699427,
          ProfitAccountType1790087699428,
          ProfitQrAccountType1790087699429,
          AgentCredit1790087699430,
          AgentCreditPayments1790087699431,
          OwnerWithdrawal1790087699432,
          PurchaseVisa1790087699433,
          PurchaseVisaDetails1790087699434,
          CollectionPurchaseVisa1790087699435,
          ProfitBasicOpenLimit1790087699437,
          PurchaseVisaOptionalCard1790087699438,
          ShopDebts1790087699439,
          RetireRegularProfit1790087699440,
          FawryDailyWithdrawLimit1790087699441,
          UnlimitedWallets1790087699443,
        ],
        migrationsTableName: 'schema_migrations',
        migrationsRun: config.get('MIGRATIONS_RUN', 'false') === 'true',
      }),
    }),
    AuthModule,
    UsersModule,
    AccountsModule,
    WalletsModule,
    MachinesModule,
    PurchaseVisasModule,
    CollectionsModule,
    ShopDebtsModule,
    TreasuryModule,
    LedgerModule,
    NotificationsModule,
    InventoryModule,
    ReportsModule,
    SecurityModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: JwtAuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
    { provide: APP_INTERCEPTOR, useClass: ProfitVisibilityInterceptor },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(LocaleMiddleware).forRoutes('*');
  }
}
