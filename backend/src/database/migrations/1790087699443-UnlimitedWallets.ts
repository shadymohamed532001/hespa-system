import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * A wallet can be marked "unlimited" (e.g. the owner's bank InstaPay account):
 * it keeps its counters for display but skips the 60k/200k incoming limits.
 * Timestamp 443 leaves 442 free for the SMS-sync branch.
 */
export class UnlimitedWallets1790087699443 implements MigrationInterface {
  name = 'UnlimitedWallets1790087699443';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "wallets" ADD COLUMN IF NOT EXISTS "unlimited" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "wallets" DROP COLUMN IF EXISTS "unlimited"`,
    );
  }
}
