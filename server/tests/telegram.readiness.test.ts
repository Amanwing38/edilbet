import { describe, it, expect, afterEach } from 'vitest';
import { launchBot, isAdminTelegramUser } from '../src/bot.js';
import { validatePgConfig, buildPoolConfig } from '../src/db/pgPool.js';

describe('EdilBet Telegram & AletCloud Pre-Connection Readiness', () => {
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
  });

  it('1. bot startup fails/skips safely when BOT_TOKEN is missing or placeholder', () => {
    expect(launchBot('')).toBeNull();
    expect(launchBot('your_token_here')).toBeNull();
  });

  it('2. restricts Telegram admin operations to authorized admin IDs only', () => {
    expect(isAdminTelegramUser(8148611275)).toBe(true);
    expect(isAdminTelegramUser(7742644071)).toBe(true);
    expect(isAdminTelegramUser(123456789)).toBe(false);
    expect(isAdminTelegramUser(undefined)).toBe(false);
  });

  it('3. validates PostgreSQL connection & TLS settings at startup without silent downgrade', () => {
    delete process.env.DATABASE_URL;
    delete process.env.PGHOST;
    delete process.env.PGDATABASE;
    delete process.env.PGUSER;
    delete process.env.PGPASSWORD;

    expect(() => validatePgConfig()).toThrow(/PostgreSQL configuration incomplete/i);

    process.env.DATABASE_URL = 'postgresql://user:pass@host:5432/edilbet_prod';
    process.env.NODE_ENV = 'production';
    process.env.PGSSLMODE = 'disable';
    expect(() => validatePgConfig()).toThrow(/Insecure PGSSLMODE/i);

    process.env.PGSSLMODE = 'require';
    expect(() => validatePgConfig()).toThrow(/Insecure PGSSLMODE/i);

    process.env.PGSSLMODE = 'verify-full';
    expect(() => validatePgConfig()).not.toThrow();
  });

  it('4. parses AletCloud DATABASE_URL with verify-full + CA cert and blocks URL sslmode downgrade', () => {
    process.env.PGSSLMODE = 'verify-full';
    process.env.DATABASE_URL = 'postgresql://edilbet_app:secret@edilbet-prod.internal:5432/edilbet_prod?sslmode=require';
    expect(() => buildPoolConfig()).toThrow(/TLS downgrade blocked/i);

    process.env.DATABASE_URL = 'postgresql://edilbet_app:secret@edilbet-prod.internal:5432/edilbet_prod?sslmode=verify-full';
    process.env.ALETCLOUD_CA_CERT = '-----BEGIN CERTIFICATE-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8A\n-----END CERTIFICATE-----';
    const cfg = buildPoolConfig();
    expect(cfg.host).toBe('edilbet-prod.internal');
    expect(cfg.port).toBe(5432);
    expect(cfg.database).toBe('edilbet_prod');
    expect(cfg.user).toBe('edilbet_app');
    expect(typeof cfg.ssl).toBe('object');
    expect((cfg.ssl as any).rejectUnauthorized).toBe(true);
    expect((cfg.ssl as any).ca).toContain('BEGIN CERTIFICATE');
  });
});
