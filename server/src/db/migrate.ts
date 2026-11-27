import fs from 'fs';
import path from 'path';
import { getPool, withTransaction } from './pgPool.js';

export const CURRENT_SCHEMA_VERSION = '20261127_001_initial_db02_schema';

function resolveSchemaPath(): string {
  const candidates = [
    path.join(__dirname, 'schema.sql'),
    path.resolve(process.cwd(), 'src/db/schema.sql'),
    path.resolve(process.cwd(), 'server/src/db/schema.sql'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  throw new Error('Could not locate schema.sql');
}

/**
 * Runs idempotent PostgreSQL schema migration and seeds default promotions/coupons
 * if not already present. Safe to run on startup or via CLI.
 */
export async function runMigrations(): Promise<{ applied: boolean; version: string }> {
  const schemaSql = fs.readFileSync(resolveSchemaPath(), 'utf-8');
  const pool = getPool();

  // Execute DDL statements
  await pool.query(schemaSql);

  const applied = await withTransaction(async (client) => {
    const existing = await client.query(
      'SELECT version FROM schema_migrations WHERE version = $1',
      [CURRENT_SCHEMA_VERSION]
    );

    if (existing.rowCount && existing.rowCount > 0) {
      return false;
    }

    // Seed default promotions (idempotent)
    await client.query(`
      INSERT INTO promotions (id, title, subtitle, type, badge_text, status, min_deposit, bonus_percent, bonus_amount, time_window, expiry_date, action_text)
      VALUES
        ('promo-1', 'MORNING DEPOSIT BOOST', 'Get 10.00% reward on your next eligible action.', 'OFFER', '10% Bonus', 'SCHEDULED', 50, 10, NULL, '06:00 - 12:00', 'Until Dec 31', 'Play Games'),
        ('promo-2', 'DAILY CASHBACK', 'Get 15% cashback on your losses every day', 'CASHBACK', '15% Daily Cashback', 'ACTIVE', NULL, 15, NULL, NULL, 'Ongoing', 'Play Games'),
        ('promo-3', '100% MATCH ON YOUR FIRST DEPOSIT UP TO 500 BIRR', 'Claim Your 500 Birr Bonus! Get a 100% match on your first deposit.', 'OFFER', '100% Match', 'ACTIVE', 49, NULL, 500, NULL, 'Until Dec 31', 'Deposit')
      ON CONFLICT (id) DO NOTHING;
    `);

    // Seed default coupons (idempotent)
    await client.query(`
      INSERT INTO coupons (code, amount, max_uses, used_count, is_active)
      VALUES
        ('EDIL2026', 50, 1000, 0, TRUE),
        ('TELEBIRR', 25, 500, 0, TRUE),
        ('VIPBONUS', 100, 200, 0, TRUE)
      ON CONFLICT (code) DO NOTHING;
    `);

    await client.query(
      'INSERT INTO schema_migrations (version) VALUES ($1) ON CONFLICT (version) DO NOTHING',
      [CURRENT_SCHEMA_VERSION]
    );

    return true;
  });

  return { applied, version: CURRENT_SCHEMA_VERSION };
}
