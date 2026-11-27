import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Pool } from 'pg';
import { resetPool, closePool, withTransaction, checkPgHealth, getPool } from '../src/db/pgPool.js';
import { runMigrations } from '../src/db/migrate.js';
import { PgDBService } from '../src/db/pgDatabase.js';

const TEST_DB_URL = process.env.TEST_DATABASE_URL || 'postgresql://postgres@127.0.0.1:5433/edilbet_test';

describe('EdilBet PostgreSQL 17 Integration & Financial Safety Suite', () => {
  beforeAll(async () => {
    process.env.DB_BACKEND = 'postgres';
    process.env.PGSSLMODE = 'disable';
    const testPool = new Pool({
      connectionString: TEST_DB_URL,
      ssl: false,
      max: 20,
      connectionTimeoutMillis: 5000,
    });
    await resetPool(testPool);
    await runMigrations();
  });

  afterAll(async () => {
    await closePool();
  });

  // 1. Database Connectivity
  it('1. connects to the isolated test PostgreSQL database and passes health check', async () => {
    const health = await checkPgHealth();
    expect(health.ok).toBe(true);
    expect(health.backend).toBe('postgres');
    expect(health.database).toBe('edilbet_test');
  });

  // 2. Schema Integrity
  it('2. creates all approved tables and enforces schema integrity', async () => {
    const expectedTables = [
      'schema_migrations',
      'users',
      'user_auth_events',
      'wallets',
      'idempotency_keys',
      'transactions',
      'deposits',
      'withdrawals',
      'aviator_rounds',
      'aviator_bets',
      'keno_games',
      'chicken_road_games',
      'slot_spins',
      'affiliate_profiles',
      'affiliate_referrals',
      'affiliate_commissions',
      'affiliate_payouts',
      'promotions',
      'coupons',
      'coupon_redemptions',
      'money_rain_drops',
      'money_rain_winners',
      'admin_audit_logs',
    ];
    const res = await getPool().query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`
    );
    const actual = new Set(res.rows.map((r) => r.table_name));
    for (const tbl of expectedTables) {
      expect(actual.has(tbl), `Missing table: ${tbl}`).toBe(true);
    }
  });

  // 3. User Persistence
  it('3. persists users, auth events, and phone updates', async () => {
    const tgId = 900000001;
    const { user, wallet, isNew } = await PgDBService.getOrCreateUser({
      telegramId: tgId,
      username: 'TestPlayer1',
      firstName: 'Abebe',
      authSource: 'TELEGRAM_BOT',
    });
    expect(isNew).toBe(true);
    expect(user.id).toMatch(/^EB-\d+$/);
    expect(wallet.availableBalance).toBeGreaterThanOrEqual(0);

    const updated = await PgDBService.updateUserPhone(tgId, '+251911223344');
    expect(updated?.phoneNumber).toBe('+251911223344');

    const again = await PgDBService.getOrCreateUser({
      telegramId: tgId,
      username: 'TestPlayer1Updated',
      firstName: 'Abebe',
    });
    expect(again.isNew).toBe(false);
    expect(again.user.username).toBe('TestPlayer1Updated');
  });

  // 4. Wallet Operations & Ledger Consistency
  it('4. records balance_before/balance_after and blocks negative balances', async () => {
    const { user } = await PgDBService.getOrCreateUser({ telegramId: 900000002, username: 'WalletUser' });
    const credited = await PgDBService.creditWin(user.id, 200, 'BONUS', 'Test Credit');
    expect(credited.wallet.availableBalance).toBe(200);

    const debited = await PgDBService.debitStake(user.id, 75, 'KENO_BET', 'Test Bet');
    expect(debited.wallet.availableBalance).toBe(125);

    await expect(PgDBService.debitStake(user.id, 150, 'KENO_BET', 'Overdraft')).rejects.toThrow(/Insufficient balance/i);

    const walletAfter = await PgDBService.getOrCreateWallet(user.id);
    expect(walletAfter.availableBalance).toBe(125);
  });

  // 5. Concurrent Bets Protection
  it('5. prevents double-spending under 10 concurrent bets', async () => {
    const { user } = await PgDBService.getOrCreateUser({ telegramId: 900000003, username: 'ConcurrentBetUser' });
    await PgDBService.creditWin(user.id, 100, 'BONUS', 'Seed 100');

    const attempts = Array.from({ length: 10 }, (_, i) =>
      PgDBService.debitStake(user.id, 30, 'AVIATOR_BET', `Concurrent Bet ${i}`)
        .then(() => ({ ok: true }))
        .catch(() => ({ ok: false }))
    );

    const results = await Promise.all(attempts);
    const successes = results.filter((r) => r.ok).length;
    expect(successes).toBe(3);

    const finalWallet = await PgDBService.getOrCreateWallet(user.id);
    expect(finalWallet.availableBalance).toBe(10);
  });

  // 6. Concurrent Withdrawals Protection
  it('6. prevents concurrent withdrawal overdrafts', async () => {
    const { user } = await PgDBService.getOrCreateUser({ telegramId: 900000004, username: 'ConcurrentWdUser' });
    await PgDBService.creditWin(user.id, 150, 'BONUS', 'Seed 150');

    const attempts = Array.from({ length: 3 }, () =>
      PgDBService.requestWithdrawal({
        userId: user.id,
        username: user.username,
        amount: 60,
        fee: 50,
        paymentMethod: 'TELEBIRR',
        phone: '0911000000',
      })
        .then(() => ({ ok: true }))
        .catch(() => ({ ok: false }))
    );

    const results = await Promise.all(attempts);
    expect(results.filter((r) => r.ok).length).toBe(1);

    const finalWallet = await PgDBService.getOrCreateWallet(user.id);
    expect(finalWallet.availableBalance).toBe(40);
  });

  // 7 & 8. Deposit Verification, Idempotency & Duplicate Transaction Prevention
  it('7 & 8. verifies deposits, blocks duplicate reference codes, and prevents duplicate settlements', async () => {
    const { user } = await PgDBService.getOrCreateUser({ telegramId: 900000005, username: 'DepositUser' });
    const order1 = await PgDBService.createDepositOrder({
      userId: user.id,
      username: user.username,
      amount: 500,
      paymentMethod: 'TELEBIRR',
      senderPhone: '0911223344',
      recipientPhone: '0938749239',
    });

    const proof1 = await PgDBService.submitDepositProof(order1.id, 'TB-REF-999111');
    expect(proof1.order.status).toBe('PENDING');
    expect(proof1.order.referenceCode).toBe('TB-REF-999111');
    // Unverified deposit proof MUST NOT credit the wallet
    expect(proof1.wallet.availableBalance).toBe(0);

    // Only admin approval credits the wallet, and repeat approval is idempotent
    const approved1 = await PgDBService.approveDeposit(order1.id, 'Admin', 8148611275);
    expect(approved1.order.status).toBe('APPROVED');
    expect(approved1.wallet.availableBalance).toBe(500);

    const proof1Again = await PgDBService.submitDepositProof(order1.id, 'TB-REF-999111');
    expect(proof1Again.wallet.availableBalance).toBe(500);

    const approveAgain = await PgDBService.approveDeposit(order1.id, 'Admin', 8148611275);
    expect(approveAgain.wallet.availableBalance).toBe(500);

    // Duplicate reference code on a second order must be rejected
    const order2 = await PgDBService.createDepositOrder({
      userId: user.id,
      username: user.username,
      amount: 300,
      paymentMethod: 'TELEBIRR',
      senderPhone: '0911223344',
      recipientPhone: '0938749239',
    });
    await expect(PgDBService.submitDepositProof(order2.id, 'tb-ref-999111')).rejects.toThrow(/Duplicate/i);
  });

  // 9. Game Settlement (Aviator, Keno, Chicken Road, Slot, Coupons)
  it('9. persists Aviator, Keno, Chicken Road, Slot, and Coupon settlements without duplicate payouts', async () => {
    const { user } = await PgDBService.getOrCreateUser({ telegramId: 900000006, username: 'GamerUser' });
    await PgDBService.creditWin(user.id, 500, 'BONUS', 'Seed 500');

    // Aviator round & bet + duplicate cashout guard
    const round = await PgDBService.createAviatorRound({
      serverSeed: 'seed123',
      serverSeedHash: 'hash123',
      clientSeed: 'client123',
      crashMultiplier: 3.5,
    });
    const avBet = await PgDBService.placeAviatorBet({
      roundId: round.id,
      roundNumber: round.roundNumber,
      userId: user.id,
      username: user.username,
      stake: 50,
    });
    const cash1 = await PgDBService.cashoutAviatorBet(avBet.id, 2.0);
    expect(cash1.alreadySettled).toBe(false);
    expect(cash1.payout).toBe(100);

    const cash2 = await PgDBService.cashoutAviatorBet(avBet.id, 2.0);
    expect(cash2.alreadySettled).toBe(true);

    // Keno
    const keno = await PgDBService.playKenoAtomic({
      userId: user.id,
      pickedNumbers: [1, 2, 3],
      drawnNumbers: Array.from({ length: 20 }, (_, i) => i + 1),
      matchedNumbers: [1, 2, 3],
      matchedCount: 3,
      multiplier: 2,
      stake: 10,
      payout: 20,
      serverSeed: 's',
      serverSeedHash: 'h',
      clientSeed: 'c',
    });
    expect(keno.gameId).toBeTruthy();

    // Chicken Road
    const cr = await PgDBService.startChickenRoadAtomic({ userId: user.id, difficulty: 'low', stake: 20 });
    await PgDBService.stepChickenRoadAtomic({ gameId: cr.gameId, userId: user.id, stepIndex: 1, survives: true, nextMultiplier: 1.5 });
    const crCash = await PgDBService.cashoutChickenRoadAtomic({ gameId: cr.gameId, userId: user.id });
    expect(crCash.payout).toBe(30);
    await expect(PgDBService.cashoutChickenRoadAtomic({ gameId: cr.gameId, userId: user.id })).rejects.toThrow(/already CASHED_OUT/i);

    // Slot
    const slot = await PgDBService.spinSlotAtomic({
      userId: user.id,
      gameId: 'crazy-777',
      stake: 10,
      reels: ['🍒', '🍒', '🍒'],
      multiplier: 10,
      payout: 100,
    });
    expect(slot.spinId).toBeTruthy();

    // Coupon redemption + duplicate guard
    const couponRes = await PgDBService.redeemCouponAtomic(user.id, 'EDIL2026');
    expect(couponRes.amount).toBe(50);
    await expect(PgDBService.redeemCouponAtomic(user.id, 'EDIL2026')).rejects.toThrow(/already redeemed/i);

    // Final expected balance: 500 - 50 + 100 (Aviator) - 10 + 20 (Keno) - 20 + 30 (Chicken) - 10 + 100 (Slot) + 50 (Coupon) = 710
    const finalWallet = await PgDBService.getOrCreateWallet(user.id);
    expect(finalWallet.availableBalance).toBe(710);
  });

  // 10. Server Restart Recovery
  it('10. recovers interrupted Aviator rounds and refunds active bets on server restart', async () => {
    const { user } = await PgDBService.getOrCreateUser({ telegramId: 900000007, username: 'RestartUser' });
    await PgDBService.creditWin(user.id, 100, 'BONUS', 'Seed 100');

    const round = await PgDBService.createAviatorRound({
      serverSeed: 'rs1',
      serverSeedHash: 'rh1',
      clientSeed: 'rc1',
      crashMultiplier: 5.0,
    });
    await PgDBService.placeAviatorBet({
      roundId: round.id,
      roundNumber: round.roundNumber,
      userId: user.id,
      username: user.username,
      stake: 40,
    });
    await PgDBService.updateAviatorRoundState(round.id, 'FLYING');

    const afterBet = await PgDBService.getOrCreateWallet(user.id);
    expect(afterBet.availableBalance).toBe(60);

    const recovery = await PgDBService.recoverInterruptedAviatorRounds();
    expect(recovery.refundedBetsCount).toBeGreaterThanOrEqual(1);

    const afterRecovery = await PgDBService.getOrCreateWallet(user.id);
    expect(afterRecovery.availableBalance).toBe(100);
  });

  // 11. Database Failure Recovery & Transaction Rollback
  it('11. rolls back partial mutations on error and reports degraded health when DB is unreachable', async () => {
    const { user } = await PgDBService.getOrCreateUser({ telegramId: 900000008, username: 'RollbackUser' });
    await PgDBService.creditWin(user.id, 100, 'BONUS', 'Seed 100');

    await expect(
      withTransaction(async (client) => {
        await PgDBService.debitStakeInTx(client, user.id, 50, 'KENO_BET', 'Should Rollback');
        throw new Error('Simulated mid-transaction failure');
      })
    ).rejects.toThrow('Simulated mid-transaction failure');

    const wallet = await PgDBService.getOrCreateWallet(user.id);
    expect(wallet.availableBalance).toBe(100);

    // Verify health check failure handling against unreachable port
    const badPool = new Pool({
      connectionString: 'postgresql://postgres@127.0.0.1:59999/nonexistent',
      ssl: false,
      connectionTimeoutMillis: 500,
    });
    await resetPool(badPool);
    const badHealth = await checkPgHealth();
    expect(badHealth.ok).toBe(false);
    expect(badHealth.error).toBeTruthy();

    // Restore a fresh test pool for clean shutdown
    await resetPool(
      new Pool({
        connectionString: TEST_DB_URL,
        ssl: false,
        max: 5,
        connectionTimeoutMillis: 5000,
      })
    );
  });
});
