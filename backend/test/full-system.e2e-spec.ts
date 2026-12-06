import { randomUUID } from 'node:crypto';
import { loadEnvFile } from 'node:process';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';

try {
  loadEnvFile('.env');
} catch {
  // CI supplies its database settings through the environment.
}

const databaseName = `hesba_full_${process.pid}_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
const databaseSettings = {
  type: 'postgres' as const,
  host: process.env.DB_HOST ?? 'localhost',
  port: Number(process.env.DB_PORT ?? 5432),
  username: process.env.DB_USER ?? 'hesba',
  password: process.env.DB_PASSWORD ?? 'hesba',
};

describe.sequential('full system lifecycle (e2e)', () => {
  let app: INestApplication;
  let administrator: DataSource;
  let dataSource: DataSource;
  let adminToken = '';
  let employeeToken = '';
  let employeeId = '';
  let accountId = '';
  let walletId = '';
  let machineId = '';
  let productId = '';
  let reversedSaleId = '';

  const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });
  const mutation = (token: string, label: string) => ({
    ...bearer(token),
    'Idempotency-Key': `full-${label}-${randomUUID()}`,
  });

  beforeAll(async () => {
    administrator = new DataSource({
      ...databaseSettings,
      database: 'postgres',
    });
    await administrator.initialize();
    await administrator.query(`CREATE DATABASE "${databaseName}"`);

    process.env.NODE_ENV = 'test';
    process.env.DB_NAME = databaseName;
    process.env.DB_SYNC = 'false';
    process.env.MIGRATIONS_RUN = 'true';
    process.env.SEED_DEMO_DATA = 'false';
    process.env.JWT_SECRET =
      'full-system-secret-that-is-longer-than-32-characters';
    process.env.BOOTSTRAP_ADMIN_USERNAME = 'full-admin';
    process.env.BOOTSTRAP_ADMIN_PASSWORD = 'FullSystemAdminPassword123!';

    const { AppModule } = await import('../src/app.module.js');
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.set('trust proxy', true);
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    dataSource = app.get(DataSource);
  });

  afterAll(async () => {
    // Audit writes are intentionally non-blocking. Let the final write leave
    // the pool before closing it so teardown remains silent and deterministic.
    await new Promise((resolve) => setTimeout(resolve, 30));
    if (app) await app.close();
    if (administrator?.isInitialized) {
      await administrator.query(
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
        [databaseName],
      );
      await administrator.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      await administrator.destroy();
    }
  });

  it('boots from an empty database, migrates it, and protects the API', async () => {
    await request(app.getHttpServer())
      .get('/api/health')
      .expect(200)
      .expect(({ body }) => {
        expect(body).toMatchObject({ status: 'ok', database: 'up' });
        expect(body.latencyMs).toBeGreaterThanOrEqual(0);
      });
    await request(app.getHttpServer())
      .get('/api')
      .expect(200)
      .expect('Hesba API is running');
    await request(app.getHttpServer()).get('/api/accounts').expect(401);
    await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({
        username: 'full-admin',
        password: 'wrong-password',
        portal: 'admin',
      })
      .expect(401);

    const login = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({
        username: 'full-admin',
        password: 'FullSystemAdminPassword123!',
        portal: 'admin',
      })
      .expect(201);
    adminToken = login.body.accessToken as string;
    expect(login.body.refreshToken).toEqual(expect.any(String));
    expect(login.body.user.role).toBe('admin');
    expect(login.body.user.permissions).toEqual(
      expect.arrayContaining([
        'reverse_operations',
        'reconcile_balances',
        'daily_rollover',
      ]),
    );

    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set(bearer(adminToken))
      .expect(200)
      .expect(({ body }) => expect(body.username).toBe('full-admin'));

    await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({
        username: 'full-admin',
        password: 'FullSystemAdminPassword123!',
        portal: 'employee',
      })
      .expect(401);
    const migrations = (await dataSource.query(
      `SELECT name FROM schema_migrations ORDER BY id`,
    )) as Array<{ name: string }>;
    expect(migrations.map((row) => row.name)).toEqual([
      'Schema1790087699416',
      'LegacySchemaRepair1790087699417',
      'OperationsHardening1790087699418',
      'RefreshTokens1790087699419',
      'WalletOperations1790087699420',
      'WalletOwner1790087699421',
      'DevicePushTokens1790087699422',
      'EmployeeManageInventory1790087699423',
      'WalletCustomerCashFee1790087699424',
      'FawryDailyDrop1790087699425',
      'CollectionIncomingSplits1790087699426',
      'FawryDeposits1790087699427',
      'ProfitAccountType1790087699428',
      'ProfitQrAccountType1790087699429',
      'AgentCredit1790087699430',
      'AgentCreditPayments1790087699431',
      'OwnerWithdrawal1790087699432',
      'PurchaseVisa1790087699433',
      'PurchaseVisaDetails1790087699434',
      'CollectionPurchaseVisa1790087699435',
      'ProfitBasicOpenLimit1790087699437',
      'PurchaseVisaOptionalCard1790087699438',
      'ShopDebts1790087699439',
      'RetireRegularProfit1790087699440',
      'FawryDailyWithdrawLimit1790087699441',
      'UnlimitedWallets1790087699443',
    ]);
  });

  it('enforces validation, idempotency, permissions, and employee limits', async () => {
    const catalog = await request(app.getHttpServer())
      .get('/api/users/permission-catalog')
      .set(bearer(adminToken))
      .expect(200);
    expect(catalog.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'reverse_operations' }),
        expect.objectContaining({ key: 'reconcile_balances' }),
      ]),
    );

    const employee = await request(app.getHttpServer())
      .post('/api/users')
      .set(mutation(adminToken, 'create-employee'))
      .send({
        username: 'full-employee',
        password: 'FullEmployeePassword123!',
        displayName: 'موظف الاختبار الشامل',
        role: 'employee',
        permissions: [
          'view_balances',
          'receive_collections',
          'top_up_assets',
          'sell_inventory',
          'use_machines',
        ],
        limits: {
          maxReceiveAmount: 75,
          maxTopUpAmount: 50,
          maxSaleAmount: 100,
          maxTransferAmount: 20,
        },
      })
      .expect(201);
    employeeId = employee.body.id as string;

    const employeeLogin = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({
        username: 'full-employee',
        password: 'FullEmployeePassword123!',
        portal: 'employee',
      })
      .expect(201);
    employeeToken = employeeLogin.body.accessToken as string;

    await request(app.getHttpServer())
      .post('/api/accounts')
      .set(bearer(adminToken))
      .send({ name: 'No idempotency', type: 'company', openingBalance: 0 })
      .expect(400);
    await request(app.getHttpServer())
      .post('/api/accounts')
      .set(mutation(adminToken, 'invalid-account'))
      .send({
        name: 'Invalid payload',
        type: 'not-an-account-type',
        openingBalance: -1,
        unexpected: true,
      })
      .expect(400);
    // Employees get every permission except user management.
    await request(app.getHttpServer())
      .post('/api/users')
      .set(mutation(employeeToken, 'forbidden-create-user'))
      .send({
        username: 'forbidden-user',
        password: 'ForbiddenPassword123!',
        displayName: 'Forbidden',
        role: 'employee',
      })
      .expect(403);
    // The shop owner's personal loans are admin-only.
    await request(app.getHttpServer())
      .get('/api/shop-debts')
      .set(bearer(employeeToken))
      .expect(403);

    const accountKey = `full-account-idempotency-${randomUUID()}`;
    const accountBody = {
      name: `الحساب الشامل ${randomUUID()}`,
      type: 'company',
      openingBalance: 1000,
    };
    const created = await request(app.getHttpServer())
      .post('/api/accounts')
      .set({ ...bearer(adminToken), 'Idempotency-Key': accountKey })
      .send(accountBody)
      .expect(201);
    accountId = created.body.id as string;
    const replay = await request(app.getHttpServer())
      .post('/api/accounts')
      .set({ ...bearer(adminToken), 'Idempotency-Key': accountKey })
      .send(accountBody)
      .expect(201);
    expect(replay.body.id).toBe(accountId);
    await request(app.getHttpServer())
      .post('/api/accounts')
      .set({ ...bearer(adminToken), 'Idempotency-Key': accountKey })
      .send({ ...accountBody, name: 'Different request body' })
      .expect(409);

    const disposable = await request(app.getHttpServer())
      .post('/api/accounts')
      .set(mutation(adminToken, 'disposable-account'))
      .send({
        name: `حساب قابل للحذف ${randomUUID()}`,
        type: 'operating',
        openingBalance: 0,
      })
      .expect(201);
    await request(app.getHttpServer())
      .patch(`/api/accounts/${disposable.body.id}/status`)
      .set(bearer(adminToken))
      .send({ active: false })
      .expect(200);
    const activeAccounts = await request(app.getHttpServer())
      .get('/api/accounts')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (activeAccounts.body as Array<{ id: string }>).some(
        (item) => item.id === disposable.body.id,
      ),
    ).toBe(false);
    const allAccounts = await request(app.getHttpServer())
      .get('/api/accounts?includeInactive=true')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (allAccounts.body as Array<{ id: string }>).some(
        (item) => item.id === disposable.body.id,
      ),
    ).toBe(true);
    await request(app.getHttpServer())
      .delete(`/api/accounts/${disposable.body.id}`)
      .set(mutation(adminToken, 'delete-disposable-account'))
      .expect(200)
      .expect(({ body }) => expect(body.deleted).toBe(true));

    const correctionKey = `full-corrected-topup-${randomUUID()}`;
    await request(app.getHttpServer())
      .post(`/api/accounts/${accountId}/top-up`)
      .set({ ...bearer(employeeToken), 'Idempotency-Key': correctionKey })
      .send({ amount: 60 })
      .expect(403);
    await request(app.getHttpServer())
      .post(`/api/accounts/${accountId}/top-up`)
      .set({ ...bearer(employeeToken), 'Idempotency-Key': correctionKey })
      .send({ amount: 40, reference: 'EMPLOYEE-TOPUP' })
      .expect(201)
      .expect(({ body }) => expect(body.balance).toBe(1040));
  });

  it('moves money through accounts, wallets, machines, reversals, and reconciliation', async () => {
    const wallet = await request(app.getHttpServer())
      .post('/api/wallets')
      .set(mutation(adminToken, 'create-wallet'))
      .send({
        name: `المحفظة الشاملة ${randomUUID()}`,
        ownerName: 'صاحب المحفظة التجريبية',
        type: 'vodafone_cash',
        openingBalance: 100,
      })
      .expect(201);
    walletId = wallet.body.id as string;

    const machine = await request(app.getHttpServer())
      .post('/api/machines')
      .set(mutation(adminToken, 'create-machine'))
      .send({
        name: `الماكينة الشاملة ${randomUUID()}`,
        openingBalance: 200,
      })
      .expect(201);
    machineId = machine.body.id as string;

    const topUpKey = `full-account-topup-${randomUUID()}`;
    const topUp = await request(app.getHttpServer())
      .post(`/api/accounts/${accountId}/top-up`)
      .set({ ...bearer(adminToken), 'Idempotency-Key': topUpKey })
      .send({ amount: 100, reference: 'ACCOUNT-TOPUP-100' })
      .expect(201);
    expect(topUp.body.balance).toBe(1140);
    const topUpReplay = await request(app.getHttpServer())
      .post(`/api/accounts/${accountId}/top-up`)
      .set({ ...bearer(adminToken), 'Idempotency-Key': topUpKey })
      .send({ amount: 100, reference: 'ACCOUNT-TOPUP-100' })
      .expect(201);
    expect(topUpReplay.body.balance).toBe(1140);

    await request(app.getHttpServer())
      .post(`/api/wallets/${walletId}/top-up`)
      .set(mutation(adminToken, 'wallet-topup'))
      .send({ amount: 200, reference: 'WALLET-TOPUP-200' })
      .expect(201)
      .expect(({ body }) => {
        expect(body.balance).toBe(300);
        expect(body.dailyTopUp).toBe(200);
        expect(body.monthlyTopUp).toBe(200);
      });
    await request(app.getHttpServer())
      .post(`/api/wallets/${walletId}/use`)
      .set(mutation(adminToken, 'wallet-use'))
      .send({
        amount: 40,
        reference: 'WALLET-USE-40',
        purpose: 'تحويل عميل تجريبي',
      })
      .expect(201)
      .expect(({ body }) => {
        expect(body.wallet.balance).toBe(260);
        expect(body.wallet.commissionBalance).toBe(5);
        expect(body.cashToCollect).toBe(45);
      });
    const walletLedger = await request(app.getHttpServer())
      .get('/api/ledger?limit=500')
      .set(bearer(adminToken))
      .expect(200);
    const walletUsage = (
      walletLedger.body as Array<{
        id: string;
        category: string;
        reference: string;
      }>
    ).find(
      (entry) =>
        entry.reference === 'WALLET-USE-40' &&
        entry.category === 'internal_transfer',
    );
    expect(walletUsage?.category).toBe('internal_transfer');
    await request(app.getHttpServer())
      .post(`/api/ledger/${walletUsage!.id}/reverse`)
      .set(mutation(adminToken, 'reverse-wallet-use'))
      .send({ reason: 'اختبار عكس استخدام المحفظة' })
      .expect(201);
    await request(app.getHttpServer())
      .get('/api/wallets')
      .set(bearer(adminToken))
      .expect(200)
      .expect(({ body }) => {
        const saved = (body as Array<Record<string, unknown>>).find(
          (item) => item.id === walletId,
        );
        expect(saved).toMatchObject({ balance: 300, commissionBalance: 0 });
      });
    await request(app.getHttpServer())
      .post(`/api/machines/${machineId}/load`)
      .set(mutation(adminToken, 'machine-load'))
      .send({ amount: 300, reference: 'MACHINE-LOAD-300' })
      .expect(201)
      .expect(({ body }) => expect(body.remainingBalance).toBe(500));
    await request(app.getHttpServer())
      .post(`/api/machines/${machineId}/use`)
      .set(mutation(employeeToken, 'machine-use'))
      .send({
        serviceType: 'mobile_package',
        customerNumber: '01012345678',
        amount: 120,
        commission: 12,
        reference: 'MACHINE-USE-120',
      })
      .expect(201)
      .expect(({ body }) => {
        expect(body.remainingBalance).toBe(380);
        expect(body.commissionBalance).toBeUndefined();
      });

    await request(app.getHttpServer())
      .post('/api/treasury/transfer')
      .set(mutation(adminToken, 'account-wallet-transfer'))
      .send({
        fromType: 'account',
        fromId: accountId,
        toType: 'wallet',
        toId: walletId,
        amount: 50,
        reference: 'TRANSFER-ACCOUNT-WALLET',
      })
      .expect(201);
    let ledger = await request(app.getHttpServer())
      .get('/api/ledger?limit=500')
      .set(bearer(adminToken))
      .expect(200);
    const transfer = (
      ledger.body as Array<{ id: string; category: string; reference: string }>
    ).find((entry) => entry.reference === 'TRANSFER-ACCOUNT-WALLET');
    expect(transfer?.category).toBe('internal_transfer');
    await request(app.getHttpServer())
      .post(`/api/ledger/${transfer!.id}/reverse`)
      .set(mutation(adminToken, 'reverse-transfer'))
      .send({ reason: 'اختبار عكس التحويل الداخلي' })
      .expect(201);

    await request(app.getHttpServer())
      .post(`/api/accounts/${accountId}/top-up`)
      .set(mutation(adminToken, 'reversible-topup'))
      .send({ amount: 25, reference: 'REVERSIBLE-TOPUP-25' })
      .expect(201);
    ledger = await request(app.getHttpServer())
      .get('/api/ledger?limit=500')
      .set(bearer(adminToken))
      .expect(200);
    const reversibleTopUp = (
      ledger.body as Array<{ id: string; category: string; reference: string }>
    ).find((entry) => entry.reference === 'REVERSIBLE-TOPUP-25');
    expect(reversibleTopUp?.category).toBe('top_up');
    await request(app.getHttpServer())
      .post(`/api/ledger/${reversibleTopUp!.id}/reverse`)
      .set(mutation(adminToken, 'reverse-topup'))
      .send({ reason: 'اختبار عكس شحن الحساب' })
      .expect(201);

    const beforeReconcile = await request(app.getHttpServer())
      .get('/api/treasury/summary')
      .set(bearer(adminToken))
      .expect(200);
    await request(app.getHttpServer())
      .post('/api/treasury/reconcile')
      .set(mutation(adminToken, 'reconcile-treasury'))
      .send({
        assetType: 'treasury',
        countedBalance: Number(beforeReconcile.body.actualBalance) + 5,
        note: 'فرق جرد للاختبار الشامل',
      })
      .expect(201)
      .expect(({ body }) => expect(body.difference).toBe(5));
    ledger = await request(app.getHttpServer())
      .get('/api/ledger?limit=500')
      .set(bearer(adminToken))
      .expect(200);
    const reconciliation = (
      ledger.body as Array<{ id: string; category: string }>
    ).find((entry) => entry.category === 'reconciliation');
    await request(app.getHttpServer())
      .post(`/api/ledger/${reconciliation!.id}/reverse`)
      .set(mutation(adminToken, 'reverse-reconciliation'))
      .send({ reason: 'إلغاء فرق الجرد التجريبي' })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/ledger/${reconciliation!.id}/reverse`)
      .set(mutation(adminToken, 'repeat-reconciliation-reversal'))
      .send({ reason: 'محاولة عكس مكرر' })
      .expect(400);

    const machineUsage = (
      ledger.body as Array<{ id: string; category: string; reference: string }>
    ).find(
      (entry) =>
        entry.reference === 'MACHINE-USE-120' &&
        entry.category === 'machine_usage',
    );
    await request(app.getHttpServer())
      .post(`/api/ledger/${machineUsage!.id}/reverse`)
      .set(mutation(adminToken, 'reverse-machine'))
      .send({ reason: 'عكس استخدام الماكينة وعمولتها' })
      .expect(201);

    const machines = await request(app.getHttpServer())
      .get('/api/machines')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (machines.body as Array<Record<string, unknown>>).find(
        (item) => item.id === machineId,
      ),
    ).toMatchObject({ remainingBalance: 500, commissionBalance: 0 });
  });

  it('executes collections without breaking treasury or commission balances', async () => {
    const correctionKey = `full-corrected-collection-${randomUUID()}`;
    const largePayload = {
      agentName: 'مندوب الاختبار',
      companyName: 'شركة الاختبار',
      amount: 80,
      executionMode: 'hold',
    };
    await request(app.getHttpServer())
      .post('/api/collections/receive')
      .set({ ...bearer(employeeToken), 'Idempotency-Key': correctionKey })
      .send(largePayload)
      .expect(403);
    const hold = await request(app.getHttpServer())
      .post('/api/collections/receive')
      .set({ ...bearer(employeeToken), 'Idempotency-Key': correctionKey })
      .send({ ...largePayload, amount: 50 })
      .expect(201);
    expect(hold.body.status).toBe('pending');
    expect(hold.body.cashAmount).toBe(50);
    expect(hold.body.incomingSplits).toBeNull();

    const pendingSummary = await request(app.getHttpServer())
      .get('/api/treasury/summary')
      .set(bearer(adminToken))
      .expect(200);
    expect(pendingSummary.body).toMatchObject({
      actualBalance: 50,
      pendingAmount: 50,
      availableBalance: 0,
    });

    await request(app.getHttpServer())
      .post(`/api/collections/${hold.body.id}/execute`)
      .set(mutation(adminToken, 'execute-hold'))
      .send({ accountId, commission: 5 })
      .expect(201)
      .expect(({ body }) => expect(body.status).toBe('done'));
    // Collection reversal was removed; the route must not exist anymore.
    await request(app.getHttpServer())
      .post(`/api/collections/${hold.body.id}/reverse`)
      .set(mutation(adminToken, 'reverse-hold'))
      .send({ reason: 'إلغاء التحصيل المعلق بعد التنفيذ' })
      .expect(404);

    const immediate = await request(app.getHttpServer())
      .post('/api/collections/receive')
      .set(mutation(adminToken, 'immediate-collection'))
      .send({
        agentName: 'مندوب دائم',
        companyName: 'شركة دائمة',
        amount: 30,
        executionMode: 'immediate',
        accountId,
        commission: 3,
      })
      .expect(201);
    expect(immediate.body.status).toBe('done');
    expect(immediate.body.cashAmount).toBe(30);
    expect(immediate.body.incomingSplits).toBeNull();

    const finalSummary = await request(app.getHttpServer())
      .get('/api/treasury/summary')
      .set(bearer(adminToken))
      .expect(200);
    expect(finalSummary.body).toMatchObject({
      actualBalance: 80,
      pendingAmount: 0,
      availableBalance: 80,
    });
    const accounts = await request(app.getHttpServer())
      .get('/api/accounts')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (accounts.body as Array<Record<string, unknown>>).find(
        (item) => item.id === accountId,
      ),
    ).toMatchObject({ balance: 1060, commissionBalance: 8 });
  });

  it('tracks weighted inventory cost, profit, stock movements, limits, and sale reversal', async () => {
    const product = await request(app.getHttpServer())
      .post('/api/inventory/products')
      .set(mutation(adminToken, 'create-product'))
      .send({
        name: `منتج الاختبار الشامل ${randomUUID()}`,
        category: 'mobile',
        openingStock: 5,
        defaultPrice: 180,
        costPrice: 100,
      })
      .expect(201);
    productId = product.body.id as string;
    await request(app.getHttpServer())
      .post(`/api/inventory/products/${productId}/stock-in`)
      .set(mutation(adminToken, 'stock-in'))
      .send({
        quantity: 5,
        unitCost: 200,
        supplier: 'مورد الاختبار',
        note: 'فاتورة توريد تجريبية',
      })
      .expect(201)
      .expect(({ body }) => {
        expect(body.stockQty).toBe(10);
        expect(body.costPrice).toBe(150);
      });

    const adminSale = await request(app.getHttpServer())
      .post(`/api/inventory/products/${productId}/sell`)
      .set(mutation(adminToken, 'admin-sale'))
      .send({ quantity: 2, unitPrice: 220, note: 'بيع سيُعكس' })
      .expect(201);
    reversedSaleId = adminSale.body.sale.id as string;
    expect(adminSale.body.sale).toMatchObject({
      unitCost: 150,
      totalAmount: 440,
      grossProfit: 140,
    });

    const correctionKey = `full-corrected-sale-${randomUUID()}`;
    await request(app.getHttpServer())
      .post(`/api/inventory/products/${productId}/sell`)
      .set({ ...bearer(employeeToken), 'Idempotency-Key': correctionKey })
      .send({ quantity: 2, unitPrice: 80 })
      .expect(403);
    const employeeSale = await request(app.getHttpServer())
      .post(`/api/inventory/products/${productId}/sell`)
      .set({ ...bearer(employeeToken), 'Idempotency-Key': correctionKey })
      .send({ quantity: 1, unitPrice: 80, note: 'بيع داخل الحد' })
      .expect(201);
    expect(employeeSale.body.sale.grossProfit).toBeUndefined();

    await request(app.getHttpServer())
      .post(`/api/inventory/products/${productId}/sell`)
      .set(mutation(adminToken, 'oversell'))
      .send({ quantity: 1000, unitPrice: 220 })
      .expect(400);
    await request(app.getHttpServer())
      .post(`/api/inventory/sales/${reversedSaleId}/reverse`)
      .set(mutation(adminToken, 'reverse-sale'))
      .send({ reason: 'إلغاء البيع وإرجاع القطعتين' })
      .expect(201);

    const products = await request(app.getHttpServer())
      .get('/api/inventory/products')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (products.body as Array<Record<string, unknown>>).find(
        (item) => item.id === productId,
      ),
    ).toMatchObject({ stockQty: 9, soldQty: 1, costPrice: 150 });

    const summary = await request(app.getHttpServer())
      .get('/api/inventory/treasury/summary')
      .set(bearer(adminToken))
      .expect(200);
    expect(summary.body).toMatchObject({
      balance: 80,
      salesCount: 1,
      salesTotal: 80,
      grossProfit: -70,
      soldUnitsRecorded: 1,
    });
    const movements = await request(app.getHttpServer())
      .get('/api/inventory/movements?limit=100')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (movements.body as Array<{ type: string }>).map((row) => row.type),
    ).toEqual(
      expect.arrayContaining(['opening', 'stock_in', 'sale', 'reversal']),
    );
  });

  it('keeps ledger, reports, notifications, and audit data consistent', async () => {
    const range = {
      from: new Date(Date.now() - 86_400_000).toISOString(),
      to: new Date(Date.now() + 86_400_000).toISOString(),
      entityType: 'all',
    };
    const report = await request(app.getHttpServer())
      .get('/api/reports/summary')
      .set(bearer(adminToken))
      .query(range)
      .expect(200);
    expect(report.body.summary).toMatchObject({
      commissions: 8,
      salesAmount: 80,
      salesCount: 1,
      soldUnits: 1,
      grossProfit: -70,
      collectionsAmount: 80,
      collectionsCount: 2,
      pendingCollectionsCount: 0,
    });
    expect(report.body.inventory).toMatchObject({
      currentBalance: 80,
      stockUnits: 9,
      stockValue: 1350,
    });
    expect(report.body.operations.length).toBeGreaterThan(10);
    expect(report.body.daily).toHaveLength(3);
    expect(
      (report.body.daily as Array<{ operationCount: number }>).some(
        (row) => row.operationCount > 10,
      ),
    ).toBe(true);
    await request(app.getHttpServer())
      .get('/api/reports/summary')
      .set(bearer(adminToken))
      .query({
        from: '2024-01-01T00:00:00.000Z',
        to: '2026-01-03T00:00:00.000Z',
        entityType: 'all',
      })
      .expect(400);

    const inventoryReport = await request(app.getHttpServer())
      .get('/api/reports/summary')
      .set(bearer(adminToken))
      .query({ ...range, entityType: 'inventory' })
      .expect(200);
    expect(inventoryReport.body.summary).toMatchObject({
      salesAmount: 80,
      salesCount: 1,
    });
    expect(
      (inventoryReport.body.operations as Array<{ entityType: string }>).every(
        (row) => row.entityType === 'inventory',
      ),
    ).toBe(true);

    const notifications = await request(app.getHttpServer())
      .get('/api/notifications?limit=100')
      .set(bearer(adminToken))
      .expect(200);
    expect(notifications.body.length).toBeGreaterThan(10);
    expect(
      (notifications.body as Array<{ title: string }>).some((item) =>
        item.title.includes('عمولة'),
      ),
    ).toBe(true);
    await request(app.getHttpServer())
      .patch(`/api/notifications/${notifications.body[0].id}/read`)
      .set(bearer(adminToken))
      .expect(200)
      .expect(({ body }) => expect(body.isRead).toBe(true));
    await request(app.getHttpServer())
      .post('/api/notifications/read-all')
      .set(bearer(adminToken))
      .expect(201);
    await request(app.getHttpServer())
      .get('/api/notifications/unread-count')
      .set(bearer(adminToken))
      .expect(200)
      .expect(({ body }) => expect(body.count).toBe(0));

    await request(app.getHttpServer())
      .get('/api/audit-events')
      .set(bearer(employeeToken))
      .expect(403);
    const audit = await request(app.getHttpServer())
      .get('/api/audit-events?limit=500')
      .set(bearer(adminToken))
      .expect(200);
    expect(audit.body.length).toBeGreaterThan(20);
    expect(
      (audit.body as Array<{ success: boolean }>).some(
        (event) => event.success === false,
      ),
    ).toBe(true);
    expect(JSON.stringify(audit.body)).not.toContain(
      'FullSystemAdminPassword123!',
    );
    expect(JSON.stringify(audit.body)).not.toContain(
      'FullEmployeePassword123!',
    );
  });

  it('closes the day once, revokes stale sessions, and satisfies database invariants', async () => {
    const close = await request(app.getHttpServer())
      .post('/api/treasury/close-day')
      .set(mutation(adminToken, 'close-day'))
      .send({ note: 'إقفال الاختبار الشامل' })
      .expect(201);
    expect(close.body).toMatchObject({
      closed: true,
      accounts: 1,
      wallets: 1,
      machines: 1,
    });
    expect(close.body.close).toMatchObject({
      totalAssets: 1940,
      pendingCollections: 0,
      closedBy: 'full-admin',
    });
    expect(close.body.close.snapshot).toMatchObject({
      treasury: { balance: 80 },
    });
    await request(app.getHttpServer())
      .post('/api/treasury/close-day')
      .set(mutation(adminToken, 'repeat-close-day'))
      .send({})
      .expect(201)
      .expect(({ body }) =>
        expect(body).toMatchObject({ closed: false, alreadyClosed: true }),
      );
    await request(app.getHttpServer())
      .get('/api/treasury/daily-closes')
      .set(bearer(adminToken))
      .expect(200)
      .expect(({ body }) => expect(body).toHaveLength(1));

    const accountsAfterClose = await request(app.getHttpServer())
      .get('/api/accounts')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (accountsAfterClose.body as Array<Record<string, unknown>>).find(
        (item) => item.id === accountId,
      ),
    ).toMatchObject({ balance: 1060, openingBalance: 1060, todayTopUp: 0 });

    await request(app.getHttpServer())
      .patch(`/api/users/${employeeId}`)
      .set(mutation(adminToken, 'change-employee-permissions'))
      .send({ permissions: ['view_balances'] })
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set(bearer(employeeToken))
      .expect(401);
    const renewedLogin = await request(app.getHttpServer())
      .post('/api/auth/login')
      .send({
        username: 'full-employee',
        password: 'FullEmployeePassword123!',
        portal: 'employee',
      })
      .expect(201);
    const renewedToken = renewedLogin.body.accessToken as string;
    // The renewed session works, but user management stays admin-only.
    await request(app.getHttpServer())
      .get('/api/users')
      .set(bearer(renewedToken))
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/api/users/${employeeId}/status`)
      .set(mutation(adminToken, 'disable-employee'))
      .send({ active: false })
      .expect(200);
    await request(app.getHttpServer())
      .get('/api/auth/me')
      .set(bearer(renewedToken))
      .expect(401);
    await request(app.getHttpServer())
      .post('/api/auth/login')
      .set('X-Forwarded-For', '198.51.100.24')
      .send({
        username: 'full-employee',
        password: 'FullEmployeePassword123!',
        portal: 'employee',
      })
      .expect(401);

    const currentAdmin = await request(app.getHttpServer())
      .get('/api/auth/me')
      .set(bearer(adminToken))
      .expect(200);
    await request(app.getHttpServer())
      .delete(`/api/users/${currentAdmin.body.id}`)
      .set(mutation(adminToken, 'reject-self-delete'))
      .expect(400)
      .expect(({ body }) =>
        expect(body.message).toBe('لا يمكنك حذف حسابك الحالي'),
      );

    await request(app.getHttpServer())
      .delete(`/api/users/${employeeId}`)
      .set(mutation(adminToken, 'delete-employee'))
      .expect(200)
      .expect(({ body }) =>
        expect(body).toMatchObject({ ok: true, id: employeeId }),
      );
    await request(app.getHttpServer())
      .get('/api/users')
      .set(bearer(adminToken))
      .expect(200)
      .expect(({ body }) =>
        expect(body).not.toEqual(
          expect.arrayContaining([expect.objectContaining({ id: employeeId })]),
        ),
      );

    const [{ refresh_tokens: deletedUserRefreshTokens }] =
      (await dataSource.query(
        `SELECT count(*) AS refresh_tokens FROM refresh_tokens WHERE user_id = $1`,
        [employeeId],
      )) as Array<{ refresh_tokens: string }>;
    expect(deletedUserRefreshTokens).toBe('0');

    const [invariants] = (await dataSource.query(`
      SELECT
        (SELECT count(*) FROM financial_accounts WHERE balance < 0 OR commission_balance < 0) AS negative_accounts,
        (SELECT count(*) FROM wallets WHERE balance < 0 OR commission_balance < 0) AS negative_wallets,
        (SELECT count(*) FROM machines WHERE loaded_balance < used_balance OR commission_balance < 0) AS invalid_machines,
        (SELECT count(*) FROM inventory_products WHERE stock_qty < 0 OR sold_qty < 0) AS invalid_stock,
        (SELECT count(*) FROM idempotency_records WHERE status <> 'completed') AS unfinished_idempotency,
        (SELECT count(*) FROM daily_closes) AS close_count,
        (SELECT count(*) FROM ledger_entries WHERE reverses_entry_id IS NOT NULL) AS reversal_count,
        (SELECT count(*) FROM inventory_sales WHERE reversed_at IS NOT NULL) AS reversed_sales,
        (SELECT count(*) FROM inventory_stock_movements movement LEFT JOIN inventory_products product ON product.id = movement.product_id WHERE product.id IS NULL) AS orphan_movements,
        (SELECT count(*) FROM audit_events WHERE details::text LIKE '%FullSystem%Password%') AS leaked_passwords
    `)) as Array<Record<string, string>>;
    expect(invariants).toMatchObject({
      negative_accounts: '0',
      negative_wallets: '0',
      invalid_machines: '0',
      invalid_stock: '0',
      unfinished_idempotency: '0',
      close_count: '1',
      reversed_sales: '1',
      orphan_movements: '0',
      leaked_passwords: '0',
    });
    expect(Number(invariants.reversal_count)).toBeGreaterThanOrEqual(7);
  });

  it('records Fawry commission as the next-day admin drop, not on the operation', async () => {
    const fawry = await request(app.getHttpServer())
      .post('/api/accounts')
      .set(mutation(adminToken, 'fawry-drop-account'))
      .send({
        name: `فوري النزلة ${randomUUID()}`,
        type: 'fawry',
        openingBalance: 1000,
      })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/collections/receive')
      .set(mutation(adminToken, 'fawry-commission-rejected'))
      .send({
        agentName: 'مندوب فوري',
        companyName: 'شركة فوري',
        amount: 10,
        executionMode: 'immediate',
        accountId: fawry.body.id,
        commission: 4,
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/api/collections/receive')
      .set(mutation(adminToken, 'fawry-without-commission'))
      .send({
        agentName: 'مندوب فوري',
        companyName: 'شركة فوري',
        amount: 10,
        executionMode: 'immediate',
        accountId: fawry.body.id,
        commission: 0,
      })
      .expect(201);

    const afterPayment = await request(app.getHttpServer())
      .get('/api/accounts')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (afterPayment.body as Array<Record<string, unknown>>).find(
        (item) => item.id === fawry.body.id,
      ),
    ).toMatchObject({ balance: 990, commissionBalance: 0 });

    const viewer = await request(app.getHttpServer())
      .post('/api/users')
      .set(mutation(adminToken, 'fawry-viewer'))
      .send({
        username: `fawry-viewer-${randomUUID().slice(0, 8)}`,
        password: 'FawryViewerPassword123!',
        displayName: 'متابع فوري',
        role: 'employee',
        permissions: ['view_balances'],
      })
      .expect(201);
    const { AuthService } = await import('../src/auth/auth.service.js');
    const { LoginPortal } = await import('../src/auth/dto/login.dto.js');
    const viewerLogin = await app.get(AuthService).login({
      username: viewer.body.username as string,
      password: 'FawryViewerPassword123!',
      portal: LoginPortal.EMPLOYEE,
    });
    const viewerToken = viewerLogin.accessToken;

    await request(app.getHttpServer())
      .get('/api/accounts/fawry-daily-drops')
      .set(bearer(viewerToken))
      .expect(403);
    await request(app.getHttpServer())
      .post(`/api/accounts/${fawry.body.id}/fawry-daily-drop`)
      .set(mutation(viewerToken, 'employee-fawry-drop'))
      .send({ amount: 15 })
      .expect(403);

    const recorded = await request(app.getHttpServer())
      .post(`/api/accounts/${fawry.body.id}/fawry-daily-drop`)
      .set(mutation(adminToken, 'admin-fawry-drop'))
      .send({ amount: 15 })
      .expect(201);
    expect(recorded.body).toMatchObject({
      amount: 15,
      account: { balance: 1005, commissionBalance: 15 },
    });
    await request(app.getHttpServer())
      .post(`/api/accounts/${fawry.body.id}/fawry-daily-drop`)
      .set(mutation(adminToken, 'repeat-fawry-drop'))
      .send({ amount: 1 })
      .expect(400);

    const listed = await request(app.getHttpServer())
      .get('/api/accounts/fawry-daily-drops')
      .set(bearer(adminToken))
      .expect(200);
    expect(listed.body.drops).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ accountId: fawry.body.id, amount: 15 }),
      ]),
    );

    const hold = await request(app.getHttpServer())
      .post('/api/collections/receive')
      .set(mutation(adminToken, 'fawry-hold'))
      .send({
        agentName: 'مندوب معلّق',
        companyName: 'شركة معلّقة',
        amount: 20,
        executionMode: 'hold',
      })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/collections/${hold.body.id}/execute`)
      .set(mutation(adminToken, 'fawry-hold-commission'))
      .send({ accountId: fawry.body.id, commission: 2 })
      .expect(400);
    await request(app.getHttpServer())
      .post(`/api/collections/${hold.body.id}/execute`)
      .set(mutation(adminToken, 'fawry-hold-execute'))
      .send({ accountId: fawry.body.id, commission: 0 })
      .expect(201);

    const { FawryDropReminderService } =
      await import('../src/accounts/fawry-drop-reminder.service.js');
    const { instantAtCairoHour } =
      await import('../src/accounts/cairo-time.js');
    const reminder = app.get(FawryDropReminderService);
    expect(
      (await reminder.remindIfDue(instantAtCairoHour('2099-01-15', 7))).sent,
    ).toBe(false);
    expect(
      (await reminder.remindIfDue(instantAtCairoHour('2099-01-15', 9))).sent,
    ).toBe(true);
    expect(
      (await reminder.remindIfDue(instantAtCairoHour('2099-01-15', 10))).sent,
    ).toBe(false);

    const adminNotes = await request(app.getHttpServer())
      .get('/api/notifications?limit=100')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (adminNotes.body as Array<{ title: string }>).some((item) =>
        item.title.includes('نزلة فوري'),
      ),
    ).toBe(true);
    const employeeNotes = await request(app.getHttpServer())
      .get('/api/notifications?limit=100')
      .set(bearer(viewerToken))
      .expect(200);
    expect(
      (employeeNotes.body as Array<{ title: string }>).some((item) =>
        item.title.includes('نزلة فوري'),
      ),
    ).toBe(false);
  });

  it('splits an agent receipt so one account is debited in full while cash and a wallet are credited separately', async () => {
    const account = await request(app.getHttpServer())
      .post('/api/accounts')
      .set(mutation(adminToken, 'split-fawry'))
      .send({
        name: `فوري التقسيم ${randomUUID()}`,
        type: 'fawry',
        openingBalance: 100000,
      })
      .expect(201);
    const wallet = await request(app.getHttpServer())
      .post('/api/wallets')
      .set(mutation(adminToken, 'split-vodafone'))
      .send({
        name: `فودافون التقسيم ${randomUUID()}`,
        ownerName: 'المحل',
        type: 'vodafone_cash',
        openingBalance: 500,
      })
      .expect(201);

    const before = await request(app.getHttpServer())
      .get('/api/treasury/summary')
      .set(bearer(adminToken))
      .expect(200);

    await request(app.getHttpServer())
      .post('/api/collections/receive')
      .set(mutation(adminToken, 'split-mismatch'))
      .send({
        agentName: 'مندوب التقسيم',
        companyName: 'شركة التقسيم',
        amount: 50000,
        executionMode: 'immediate',
        accountId: account.body.id,
        commission: 0,
        cashAmount: 40000,
        incomingParts: [{ walletId: wallet.body.id, amount: 9000 }],
      })
      .expect(400);
    await request(app.getHttpServer())
      .post('/api/collections/receive')
      .set(mutation(adminToken, 'credit-hold'))
      .send({
        // A hold may be split (covered in operation-corrections), but agent
        // credit is settled only on immediate execution.
        agentName: 'مندوب التقسيم',
        companyName: 'شركة التقسيم',
        amount: 50000,
        executionMode: 'hold',
        cashAmount: 40000,
        useAgentCredit: true,
      })
      .expect(400);

    const received = await request(app.getHttpServer())
      .post('/api/collections/receive')
      .set(mutation(adminToken, 'split-receive'))
      .send({
        agentName: 'مندوب التقسيم',
        companyName: 'شركة التقسيم',
        amount: 50000,
        executionMode: 'immediate',
        accountId: account.body.id,
        commission: 0,
        cashAmount: 40000,
        incomingParts: [{ walletId: wallet.body.id, amount: 10000 }],
      })
      .expect(201);
    expect(received.body).toMatchObject({
      amount: 50000,
      cashAmount: 40000,
      status: 'done',
      incomingSplits: [
        {
          walletId: wallet.body.id,
          walletName: wallet.body.name,
          amount: 10000,
        },
      ],
    });

    const after = await request(app.getHttpServer())
      .get('/api/treasury/summary')
      .set(bearer(adminToken))
      .expect(200);
    expect(after.body.actualBalance).toBe(before.body.actualBalance + 40000);

    const accounts = await request(app.getHttpServer())
      .get('/api/accounts')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (accounts.body as Array<Record<string, unknown>>).find(
        (item) => item.id === account.body.id,
      ),
    ).toMatchObject({ balance: 50000 });

    const wallets = await request(app.getHttpServer())
      .get('/api/wallets')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (wallets.body as Array<Record<string, unknown>>).find(
        (item) => item.id === wallet.body.id,
      ),
    ).toMatchObject({
      balance: 10500,
      dailyTopUp: 10000,
      monthlyTopUp: 10000,
    });

    const ledger = (await dataSource.query(
      `SELECT id, category, amount::float AS amount, entity_type
       FROM ledger_entries WHERE reference = $1`,
      [received.body.reference],
    )) as Array<{
      id: string;
      category: string;
      amount: number;
      entity_type: string;
    }>;
    expect(ledger).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          category: 'cash_receipt',
          amount: 40000,
          entity_type: 'collection',
        }),
        expect.objectContaining({
          category: 'top_up',
          amount: 10000,
          entity_type: 'wallet',
        }),
        expect.objectContaining({
          category: 'company_execution',
          amount: -50000,
          entity_type: 'account',
        }),
      ]),
    );
    expect(ledger).toHaveLength(3);

    const walletEntry = ledger.find((entry) => entry.category === 'top_up');
    await request(app.getHttpServer())
      .post(`/api/ledger/${walletEntry!.id}/reverse`)
      .set(mutation(adminToken, 'split-reverse-wallet'))
      .send({ reason: 'محاولة عكس جزء المحفظة لوحده' })
      .expect(400);
    const unchanged = await request(app.getHttpServer())
      .get('/api/wallets')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (unchanged.body as Array<Record<string, unknown>>).find(
        (item) => item.id === wallet.body.id,
      ),
    ).toMatchObject({ balance: 10500 });
  });

  it('adds an incoming split to a QR profit account and increases its balance', async () => {
    const suffix = randomUUID();
    const source = await request(app.getHttpServer())
      .post('/api/accounts')
      .set(mutation(adminToken, 'qr-split-source'))
      .send({
        name: `فوري QR ${suffix}`,
        type: 'fawry',
        openingBalance: 100000,
      })
      .expect(201);
    const qr = await request(app.getHttpServer())
      .post('/api/accounts')
      .set(mutation(adminToken, 'qr-split-account'))
      .send({
        name: `مكسب QR ${suffix}`,
        type: 'profit_qr',
        openingBalance: 500,
      })
      .expect(201);
    const company = await request(app.getHttpServer())
      .post('/api/accounts')
      .set(mutation(adminToken, 'qr-split-company'))
      .send({
        name: `شركة QR ${suffix}`,
        type: 'company',
        openingBalance: 1000,
      })
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/collections/receive')
      .set(mutation(adminToken, 'qr-split-reject'))
      .send({
        agentName: 'مندوب QR',
        companyName: 'شركة QR',
        amount: 1000,
        executionMode: 'immediate',
        accountId: source.body.id,
        commission: 0,
        cashAmount: 0,
        incomingParts: [{ accountId: company.body.id, amount: 1000 }],
      })
      .expect(400);

    const before = await request(app.getHttpServer())
      .get('/api/treasury/summary')
      .set(bearer(adminToken))
      .expect(200);

    const received = await request(app.getHttpServer())
      .post('/api/collections/receive')
      .set(mutation(adminToken, 'qr-split-receive'))
      .send({
        agentName: 'مندوب QR',
        companyName: 'شركة QR',
        amount: 50000,
        executionMode: 'immediate',
        accountId: source.body.id,
        commission: 0,
        cashAmount: 40000,
        incomingParts: [{ accountId: qr.body.id, amount: 10000 }],
      })
      .expect(201);
    expect(received.body).toMatchObject({
      amount: 50000,
      cashAmount: 40000,
      incomingSplits: [
        {
          accountId: qr.body.id,
          walletName: qr.body.name,
          amount: 10000,
        },
      ],
    });

    const after = await request(app.getHttpServer())
      .get('/api/treasury/summary')
      .set(bearer(adminToken))
      .expect(200);
    expect(after.body.actualBalance).toBe(before.body.actualBalance + 40000);

    const accounts = await request(app.getHttpServer())
      .get('/api/accounts')
      .set(bearer(adminToken))
      .expect(200);
    const rows = accounts.body as Array<Record<string, unknown>>;
    expect(rows.find((item) => item.id === source.body.id)).toMatchObject({
      balance: 50000,
    });
    expect(rows.find((item) => item.id === qr.body.id)).toMatchObject({
      balance: 10500,
      todayTopUp: 10000,
    });

    const ledger = (await dataSource.query(
      `SELECT category, amount::float AS amount, entity_type, entity_id
       FROM ledger_entries WHERE reference = $1 AND category = 'top_up'`,
      [received.body.reference],
    )) as Array<{
      category: string;
      amount: number;
      entity_type: string;
      entity_id: string;
    }>;
    expect(ledger).toEqual([
      expect.objectContaining({
        category: 'top_up',
        amount: 10000,
        entity_type: 'account',
        entity_id: qr.body.id,
      }),
    ]);

    const hold = await request(app.getHttpServer())
      .post('/api/collections/receive')
      .set(mutation(adminToken, 'qr-split-hold'))
      .send({
        agentName: 'مندوب QR',
        companyName: 'شركة QR',
        amount: 20000,
        executionMode: 'hold',
      })
      .expect(201);
    await request(app.getHttpServer())
      .post(`/api/collections/${hold.body.id}/execute`)
      .set(mutation(adminToken, 'qr-split-execute'))
      .send({
        accountId: source.body.id,
        commission: 0,
        cashAmount: 12000,
        incomingParts: [{ accountId: qr.body.id, amount: 8000 }],
      })
      .expect(201);

    const settled = await request(app.getHttpServer())
      .get('/api/accounts')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (settled.body as Array<Record<string, unknown>>).find(
        (item) => item.id === qr.body.id,
      ),
    ).toMatchObject({ balance: 18500, todayTopUp: 18000 });
    expect(
      (settled.body as Array<Record<string, unknown>>).find(
        (item) => item.id === source.body.id,
      ),
    ).toMatchObject({ balance: 30000 });
  });

  it('splits one agent receipt across cash, a QR account, and InstaPay', async () => {
    const suffix = randomUUID();
    const source = await request(app.getHttpServer())
      .post('/api/accounts')
      .set(mutation(adminToken, 'mixed-split-source'))
      .send({
        name: `فوري مختلط ${suffix}`,
        type: 'fawry',
        openingBalance: 100000,
      })
      .expect(201);
    const qr = await request(app.getHttpServer())
      .post('/api/accounts')
      .set(mutation(adminToken, 'mixed-split-qr'))
      .send({
        name: `فودافون QR ${suffix}`,
        type: 'profit_qr',
        openingBalance: 200,
      })
      .expect(201);
    const instapay = await request(app.getHttpServer())
      .post('/api/wallets')
      .set(mutation(adminToken, 'mixed-split-instapay'))
      .send({
        name: `InstaPay ${suffix}`,
        type: 'instapay',
        openingBalance: 1000,
      })
      .expect(201);

    const before = await request(app.getHttpServer())
      .get('/api/treasury/summary')
      .set(bearer(adminToken))
      .expect(200);

    const received = await request(app.getHttpServer())
      .post('/api/collections/receive')
      .set(mutation(adminToken, 'mixed-split-receive'))
      .send({
        agentName: 'مندوب مختلط',
        companyName: 'شركة مختلطة',
        amount: 70000,
        executionMode: 'immediate',
        accountId: source.body.id,
        commission: 0,
        cashAmount: 50000,
        incomingParts: [
          { accountId: qr.body.id, amount: 10000 },
          { walletId: instapay.body.id, amount: 10000 },
        ],
      })
      .expect(201);
    expect(received.body).toMatchObject({
      amount: 70000,
      cashAmount: 50000,
      incomingSplits: [
        {
          accountId: qr.body.id,
          walletName: qr.body.name,
          amount: 10000,
        },
        {
          walletId: instapay.body.id,
          walletName: instapay.body.name,
          amount: 10000,
        },
      ],
    });

    const after = await request(app.getHttpServer())
      .get('/api/treasury/summary')
      .set(bearer(adminToken))
      .expect(200);
    expect(after.body.actualBalance).toBe(before.body.actualBalance + 50000);

    const accounts = await request(app.getHttpServer())
      .get('/api/accounts')
      .set(bearer(adminToken))
      .expect(200);
    const accountRows = accounts.body as Array<Record<string, unknown>>;
    expect(
      accountRows.find((item) => item.id === source.body.id),
    ).toMatchObject({
      balance: 30000,
    });
    expect(accountRows.find((item) => item.id === qr.body.id)).toMatchObject({
      balance: 10200,
      todayTopUp: 10000,
    });

    const wallets = await request(app.getHttpServer())
      .get('/api/wallets')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (wallets.body as Array<Record<string, unknown>>).find(
        (item) => item.id === instapay.body.id,
      ),
    ).toMatchObject({ balance: 11000 });
  });

  it('tracks agent credit and settles it directly into treasury', async () => {
    const agentName = `مندوب آجل ${randomUUID().slice(0, 8)}`;
    const credit = await request(app.getHttpServer())
      .post('/api/collections/receive')
      .set(mutation(adminToken, 'agent-credit-open'))
      .send({
        agentName,
        companyName: 'شركة الآجل',
        amount: 50,
        cashAmount: 48,
        useAgentCredit: true,
        executionMode: 'immediate',
        accountId,
        commission: 0,
      })
      .expect(201);
    expect(credit.body).toMatchObject({
      amount: 50,
      cashAmount: 48,
      agentCreditChange: 2,
    });

    const openCredits = await request(app.getHttpServer())
      .get('/api/collections/agent-credits')
      .set(bearer(adminToken))
      .expect(200);
    expect(openCredits.body).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ agentName, balance: 2, movementsCount: 1 }),
      ]),
    );

    // The agent owes us, so there is no deposit to hand back.
    await request(app.getHttpServer())
      .post('/api/collections/agent-credits/refunds')
      .set(mutation(adminToken, 'agent-credit-no-deposit'))
      .send({ agentName, amount: 1 })
      .expect(400);

    const beforePayment = await request(app.getHttpServer())
      .get('/api/treasury/summary')
      .set(bearer(adminToken))
      .expect(200);
    const settlement = await request(app.getHttpServer())
      .post('/api/collections/agent-credits/payments')
      .set(mutation(adminToken, 'agent-credit-settle'))
      .send({ agentName, amount: 2 })
      .expect(201);
    expect(settlement.body).toMatchObject({
      agentName,
      amount: 2,
      remainingBalance: 0,
      treasuryBalance: beforePayment.body.actualBalance + 2,
    });

    const settledCredits = await request(app.getHttpServer())
      .get('/api/collections/agent-credits')
      .set(bearer(adminToken))
      .expect(200);
    expect(
      (settledCredits.body as Array<{ agentName: string }>).some(
        (item) => item.agentName === agentName,
      ),
    ).toBe(false);

    const summary = await request(app.getHttpServer())
      .get('/api/treasury/summary')
      .set(bearer(adminToken))
      .expect(200);
    expect(summary.body.agentCreditBalance).toBe(0);
    expect(summary.body.actualBalance).toBe(
      beforePayment.body.actualBalance + 2,
    );
  });

  it('enforces wallet incoming limits for customer transfers', async () => {
    const wallet = await request(app.getHttpServer())
      .post('/api/wallets')
      .set(mutation(adminToken, 'wallet-incoming-limit-create'))
      .send({
        name: `محفظة حد التحويل ${randomUUID()}`,
        type: 'vodafone_cash',
        openingBalance: 0,
      })
      .expect(201);
    const day = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Africa/Cairo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());

    await dataSource.query(
      `UPDATE wallets SET daily_top_up = 59999, monthly_top_up = 59999,
       counter_day = $2, counter_month = $3 WHERE id = $1`,
      [wallet.body.id, day, day.slice(0, 7)],
    );
    await request(app.getHttpServer())
      .post(`/api/wallets/${wallet.body.id}/customer-operation`)
      .set(mutation(adminToken, 'wallet-incoming-daily-limit'))
      .send({ direction: 'receive', amount: 1.01, feePaymentMode: 'separate' })
      .expect(400)
      .expect(({ body }) => expect(body.limit).toBe(60_000));

    await dataSource.query(
      `UPDATE wallets SET daily_top_up = 1000, monthly_top_up = 199999 WHERE id = $1`,
      [wallet.body.id],
    );
    await request(app.getHttpServer())
      .post(`/api/wallets/${wallet.body.id}/customer-operation`)
      .set(mutation(adminToken, 'wallet-incoming-monthly-limit'))
      .send({ direction: 'receive', amount: 1.01, feePaymentMode: 'separate' })
      .expect(400)
      .expect(({ body }) => expect(body.limit).toBe(200_000));

    const rows = (await dataSource.query(
      `SELECT balance, daily_top_up, monthly_top_up FROM wallets WHERE id = $1`,
      [wallet.body.id],
    )) as Array<{
      balance: string;
      daily_top_up: string;
      monthly_top_up: string;
    }>;
    expect(rows[0]).toMatchObject({
      balance: '0.00',
      daily_top_up: '1000.00',
      monthly_top_up: '199999.00',
    });
  });

  it('lets only an admin mark a wallet unlimited, which then skips both incoming limits', async () => {
    const username = `assets-${randomUUID().slice(0, 8)}`;
    await request(app.getHttpServer())
      .post('/api/users')
      .set(mutation(adminToken, 'unlimited-assets-user'))
      .send({
        username,
        password: 'AssetsManagerPassword123!',
        displayName: 'مدير أصول',
        role: 'employee',
        permissions: ['view_balances', 'manage_assets', 'top_up_assets'],
      })
      .expect(201);
    const { AuthService } = await import('../src/auth/auth.service.js');
    const { LoginPortal } = await import('../src/auth/dto/login.dto.js');
    const employeeToken = (
      await app.get(AuthService).login({
        username,
        password: 'AssetsManagerPassword123!',
        portal: LoginPortal.EMPLOYEE,
      })
    ).accessToken;

    const name = `InstaPay بنكي ${randomUUID()}`;
    await request(app.getHttpServer())
      .post('/api/wallets')
      .set(mutation(employeeToken, 'unlimited-by-employee'))
      .send({ name, ownerName: 'صاحب المحل', type: 'instapay', unlimited: true })
      .expect(403);
    const wallet = await request(app.getHttpServer())
      .post('/api/wallets')
      .set(mutation(adminToken, 'unlimited-by-admin'))
      .send({ name, ownerName: 'صاحب المحل', type: 'instapay', unlimited: true })
      .expect(201);
    expect(wallet.body.unlimited).toBe(true);

    // 70k in one top-up and 250k in the month: both above the normal limits.
    for (const [key, amount] of [
      ['unlimited-top-up-1', 70_000],
      ['unlimited-top-up-2', 180_000],
    ] as const) {
      await request(app.getHttpServer())
        .post(`/api/wallets/${wallet.body.id}/top-up`)
        .set(mutation(adminToken, key))
        .send({ amount })
        .expect(201);
    }
    const [row] = (await dataSource.query(
      'SELECT balance, daily_top_up, monthly_top_up FROM wallets WHERE id = $1',
      [wallet.body.id],
    )) as Array<Record<string, string>>;
    expect(row).toMatchObject({
      balance: '250000.00',
      daily_top_up: '250000.00',
      monthly_top_up: '250000.00',
    });
    const notices = (await dataSource.query(
      'SELECT id FROM notifications WHERE dedupe_key LIKE $1',
      [`wallet-daily-50k:${wallet.body.id}:%`],
    )) as unknown[];
    expect(notices).toHaveLength(0);

    await request(app.getHttpServer())
      .patch(`/api/wallets/${wallet.body.id}/limits`)
      .set(mutation(employeeToken, 'limits-by-employee'))
      .send({ unlimited: false })
      .expect(403);
    await request(app.getHttpServer())
      .patch(`/api/wallets/${wallet.body.id}/limits`)
      .set(mutation(adminToken, 'limits-by-admin'))
      .send({ unlimited: false })
      .expect(200)
      .expect(({ body }) => expect(body.unlimited).toBe(false));
    await request(app.getHttpServer())
      .post(`/api/wallets/${wallet.body.id}/top-up`)
      .set(mutation(adminToken, 'limited-again-top-up'))
      .send({ amount: 1 })
      .expect(400)
      .expect(({ body }) => expect(body.limit).toBe(60_000));
  });
});
