# EDILBET — PHASE DB-02: POSTGRESQL 17 ARCHITECTURE DESIGN

**Project:** `C:\Users\WINDOWS1\Desktop\betting\edilbet`  
**Target Engine:** AletCloud PostgreSQL 17 (`edilbet-prod`)  
**Prerequisite:** `EDILBET_DB01_IMPLEMENTATION_PLAN.md`  
**Status:** Architecture Design — Awaiting Owner Approval. No application files modified, no database connections opened, no tables created/dropped, no deployment executed.

---

## 1. Architecture Overview & Design Principles

EdilBet is a real-time Telegram Mini App & Bot gaming platform handling ETB wallet balances, Telebirr/CBE deposits and withdrawals, real-time multiplayer Aviator rounds, Fast Keno, Chicken Road 2.0, Slots, Affiliates, and Promotions.

The PostgreSQL 17 architecture enforces:
1. **Strict ACID Financial Integrity:** Every balance mutation executes inside a PostgreSQL transaction (`BEGIN ... COMMIT`) paired with an immutable ledger record (`transactions`).
2. **Zero Negative Balances:** Enforced at the database layer via `NUMERIC(14, 2)` precision and `CHECK` constraints (`>= 0`).
3. **Concurrency & Deadlock Safety:** Row-level locking (`SELECT ... FOR UPDATE`) with a deterministic lock order (`users` -> `wallets` -> `deposits`/`withdrawals`/`aviator_bets`/`chicken_road_games`) and `lock_timeout`.
4. **Idempotency & No Duplicate Settlements:** Dedicated `idempotency_keys` table, partial unique indexes on external payment references, and state-machine guards.
5. **Crash & Restart Recovery:** Persistent round/session state for Aviator and Chicken Road 2.0 so server restarts never orphan stakes or lose round sequences.
6. **Complete Auditability:** Immutable `admin_audit_logs` for every manual cashier, user, promotion, or system intervention.

---

## 2. Entity-Relationship Overview

```
users (1) ────────── (1) wallets
  │
  ├── (1:N) user_auth_events
  ├── (1:N) transactions ──┬── (0:1) deposits
  │                        └── (0:1) withdrawals
  ├── (1:N) aviator_bets ──── (N:1) aviator_rounds
  ├── (1:N) keno_games
  ├── (1:N) chicken_road_games
  ├── (1:N) slot_spins
  ├── (0:1) affiliate_profiles ──┬── (1:N) affiliate_referrals
  │                              ├── (1:N) affiliate_commissions
  │                              └── (1:N) affiliate_payouts
  ├── (1:N) coupon_redemptions ── (N:1) coupons
  ├── (1:N) money_rain_winners ── (N:1) money_rain_drops
  └── (1:N) admin_audit_logs
```

---

## 3. Complete PostgreSQL 17 SQL Schema

> **Note:** Uses built-in PostgreSQL 17 `gen_random_uuid()` (no extension required) and `TIMESTAMPTZ` for all timestamps.

```sql
-- ============================================================================
-- EDILBET POSTGRESQL 17 SCHEMA (PHASE DB-02)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. USERS & AUTHENTICATION
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS user_id_seq START WITH 741891 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS users (
  id              TEXT PRIMARY KEY DEFAULT ('EB-' || nextval('user_id_seq')::TEXT),
  telegram_id     BIGINT NOT NULL UNIQUE,
  username        TEXT NOT NULL,
  first_name      TEXT NOT NULL,
  phone_number    TEXT,
  language        TEXT NOT NULL DEFAULT 'am' CHECK (language IN ('am', 'en')),
  role            TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin', 'operator')),
  status          TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'SUSPENDED', 'BANNED')),
  referred_by     TEXT REFERENCES users(id) ON DELETE SET NULL,
  last_login_at   TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_telegram_id ON users(telegram_id);
CREATE INDEX IF NOT EXISTS idx_users_referred_by ON users(referred_by) WHERE referred_by IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_users_created_at  ON users(created_at DESC);

CREATE TABLE IF NOT EXISTS user_auth_events (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  auth_source     TEXT NOT NULL CHECK (auth_source IN ('TELEGRAM_BOT', 'TELEGRAM_MINIAPP', 'ADMIN_API')),
  ip_address      INET,
  user_agent      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_auth_events_user ON user_auth_events(user_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 2. WALLETS & FINANCIAL LEDGER
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wallets (
  user_id            TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  currency           TEXT NOT NULL DEFAULT 'ETB' CHECK (currency = 'ETB'),
  available_balance  NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (available_balance >= 0),
  bonus_balance      NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (bonus_balance >= 0),
  wager_remaining    NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (wager_remaining >= 0),
  total_deposited    NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (total_deposited >= 0),
  total_withdrawn    NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (total_withdrawn >= 0),
  version            BIGINT NOT NULL DEFAULT 1,
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  scope              TEXT NOT NULL,
  idempotency_key    TEXT NOT NULL,
  user_id            TEXT REFERENCES users(id) ON DELETE SET NULL,
  request_hash       TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('IN_PROGRESS', 'COMPLETED', 'FAILED')),
  response_code      INTEGER,
  response_body      JSONB,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at         TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
  PRIMARY KEY (scope, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_idempotency_expires ON idempotency_keys(expires_at);

CREATE TABLE IF NOT EXISTS transactions (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number        TEXT NOT NULL UNIQUE,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  username            TEXT NOT NULL,
  type                TEXT NOT NULL CHECK (type IN (
                        'DEPOSIT', 'WITHDRAWAL',
                        'AVIATOR_BET', 'AVIATOR_WIN', 'AVIATOR_REFUND',
                        'KENO_BET', 'KENO_WIN',
                        'SLOT_BET', 'SLOT_WIN',
                        'CHICKEN_BET', 'CHICKEN_WIN',
                        'MONEY_RAIN', 'CASHBACK', 'BONUS',
                        'AFFILIATE_COMMISSION', 'AFFILIATE_PAYOUT'
                      )),
  amount              NUMERIC(14, 2) NOT NULL,
  fee                 NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (fee >= 0),
  balance_before      NUMERIC(14, 2) NOT NULL CHECK (balance_before >= 0),
  balance_after       NUMERIC(14, 2) NOT NULL CHECK (balance_after >= 0),
  payment_method      TEXT NOT NULL CHECK (payment_method IN ('TELEBIRR', 'CBE_BIRR', 'CBE_BANK', 'WALLET')),
  status              TEXT NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'COMPLETED', 'CANCELLED', 'EXPIRED')),
  reference_type      TEXT,
  reference_id        TEXT,
  idempotency_key     TEXT UNIQUE,
  admin_note          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at          TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_tx_user_created      ON transactions(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tx_type_status       ON transactions(type, status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_settlement_guard
  ON transactions(reference_type, reference_id, type)
  WHERE reference_type IS NOT NULL AND reference_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 3. DEPOSITS & WITHDRAWALS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS deposits (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id      UUID NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE RESTRICT,
  order_number        TEXT NOT NULL UNIQUE,
  user_id             TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount              NUMERIC(14, 2) NOT NULL CHECK (amount >= 50 AND amount <= 10000),
  payment_method      TEXT NOT NULL CHECK (payment_method IN ('TELEBIRR', 'CBE_BIRR')),
  sender_phone        TEXT NOT NULL,
  recipient_phone     TEXT,
  recipient_account   TEXT,
  reference_code      TEXT,
  status              TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'COMPLETED', 'REJECTED', 'EXPIRED')),
  reviewed_by         TEXT REFERENCES users(id) ON DELETE SET NULL,
  admin_note          TEXT,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at          TIMESTAMPTZ NOT NULL,
  settled_at          TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_deposits_status_created ON deposits(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_deposits_user_created   ON deposits(user_id, created_at DESC);
-- Prevents duplicate Telebirr/CBE transaction IDs across all non-null submissions
CREATE UNIQUE INDEX IF NOT EXISTS idx_deposits_unique_ref_code
  ON deposits((UPPER(TRIM(reference_code))))
  WHERE reference_code IS NOT NULL;

CREATE TABLE IF NOT EXISTS withdrawals (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id       UUID NOT NULL UNIQUE REFERENCES transactions(id) ON DELETE RESTRICT,
  order_number         TEXT NOT NULL UNIQUE,
  user_id              TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount               NUMERIC(14, 2) NOT NULL CHECK (amount >= 50 AND amount <= 10000),
  fee                  NUMERIC(14, 2) NOT NULL DEFAULT 50.00 CHECK (fee >= 0),
  total_deducted       NUMERIC(14, 2) NOT NULL CHECK (total_deducted = amount + fee),
  payment_method       TEXT NOT NULL CHECK (payment_method IN ('TELEBIRR', 'CBE_BIRR')),
  recipient_phone      TEXT,
  recipient_account    TEXT,
  account_holder_name  TEXT,
  bonus_cancelled      BOOLEAN NOT NULL DEFAULT FALSE,
  status               TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'COMPLETED', 'REJECTED')),
  reviewed_by          TEXT REFERENCES users(id) ON DELETE SET NULL,
  admin_note           TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at           TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_withdrawals_status_created ON withdrawals(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_withdrawals_user_created   ON withdrawals(user_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 4. AVIATOR ROUNDS & BETS
-- ----------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS aviator_round_seq START WITH 1043 INCREMENT BY 1;

CREATE TABLE IF NOT EXISTS aviator_rounds (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  round_number         INTEGER NOT NULL UNIQUE DEFAULT nextval('aviator_round_seq'),
  server_seed          TEXT NOT NULL,
  server_seed_hash     TEXT NOT NULL,
  client_seed          TEXT NOT NULL,
  crash_multiplier     NUMERIC(10, 2) NOT NULL CHECK (crash_multiplier >= 1.00),
  state                TEXT NOT NULL CHECK (state IN ('BETTING', 'FLYING', 'CRASHED', 'ABORTED')),
  flight_duration_ms   INTEGER NOT NULL DEFAULT 0,
  started_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  crashed_at           TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_aviator_rounds_state      ON aviator_rounds(state);
CREATE INDEX IF NOT EXISTS idx_aviator_rounds_number_desc ON aviator_rounds(round_number DESC);

CREATE TABLE IF NOT EXISTS aviator_bets (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  round_id             UUID NOT NULL REFERENCES aviator_rounds(id) ON DELETE RESTRICT,
  user_id              TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  slot                 SMALLINT NOT NULL DEFAULT 1 CHECK (slot IN (1, 2)),
  stake                NUMERIC(14, 2) NOT NULL CHECK (stake >= 1),
  auto_cashout         NUMERIC(10, 2) CHECK (auto_cashout IS NULL OR auto_cashout >= 1.01),
  cashed_out_at        NUMERIC(10, 2),
  payout               NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (payout >= 0),
  status               TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CASHED_OUT', 'LOST', 'CANCELLED', 'REFUNDED')),
  bet_tx_id            UUID REFERENCES transactions(id),
  settle_tx_id         UUID REFERENCES transactions(id),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at           TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_aviator_bets_round  ON aviator_bets(round_id, status);
CREATE INDEX IF NOT EXISTS idx_aviator_bets_user   ON aviator_bets(user_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 5. KENO GAME RECORDS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS keno_games (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  stake                NUMERIC(14, 2) NOT NULL CHECK (stake > 0),
  picked_numbers       SMALLINT[] NOT NULL CHECK (cardinality(picked_numbers) BETWEEN 1 AND 10),
  drawn_numbers        SMALLINT[] NOT NULL CHECK (cardinality(drawn_numbers) = 20),
  matched_numbers      SMALLINT[] NOT NULL,
  matched_count        SMALLINT NOT NULL CHECK (matched_count >= 0 AND matched_count <= 10),
  multiplier           NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (multiplier >= 0),
  payout               NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (payout >= 0),
  server_seed          TEXT NOT NULL,
  server_seed_hash     TEXT NOT NULL,
  client_seed          TEXT NOT NULL,
  bet_tx_id            UUID NOT NULL REFERENCES transactions(id),
  win_tx_id            UUID REFERENCES transactions(id),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_keno_games_user_created ON keno_games(user_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 6. CHICKEN ROAD RECORDS (WITH SERVER-SIDE SESSION STATE)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS chicken_road_games (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  difficulty           TEXT NOT NULL CHECK (difficulty IN ('low', 'medium', 'high')),
  stake                NUMERIC(14, 2) NOT NULL CHECK (stake >= 1),
  current_step         INTEGER NOT NULL DEFAULT 0 CHECK (current_step >= 0),
  current_multiplier   NUMERIC(10, 2) NOT NULL DEFAULT 1.00 CHECK (current_multiplier >= 1.00),
  payout               NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (payout >= 0),
  status               TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'CRASHED', 'CASHED_OUT')),
  step_history         JSONB NOT NULL DEFAULT '[]'::jsonb,
  bet_tx_id            UUID NOT NULL REFERENCES transactions(id),
  win_tx_id            UUID REFERENCES transactions(id),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at           TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_chicken_user_status ON chicken_road_games(user_id, status, created_at DESC);

-- ----------------------------------------------------------------------------
-- 7. SLOT MACHINE RECORDS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS slot_spins (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  game_id              TEXT NOT NULL,
  stake                NUMERIC(14, 2) NOT NULL CHECK (stake > 0),
  reels                TEXT[] NOT NULL CHECK (cardinality(reels) = 3),
  multiplier           NUMERIC(10, 2) NOT NULL DEFAULT 0 CHECK (multiplier >= 0),
  payout               NUMERIC(14, 2) NOT NULL DEFAULT 0 CHECK (payout >= 0),
  bet_tx_id            UUID NOT NULL REFERENCES transactions(id),
  win_tx_id            UUID REFERENCES transactions(id),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_slot_spins_user_created ON slot_spins(user_id, created_at DESC);

-- ----------------------------------------------------------------------------
-- 8. AFFILIATES & COMMISSIONS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS affiliate_profiles (
  id                           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                      TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  affiliate_code               TEXT NOT NULL UNIQUE,
  rev_share_percentage         NUMERIC(5, 2) NOT NULL DEFAULT 10.00 CHECK (rev_share_percentage >= 0 AND rev_share_percentage <= 100),
  total_earnings               NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (total_earnings >= 0),
  available_balance            NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (available_balance >= 0),
  on_hold_balance              NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (on_hold_balance >= 0),
  telebirr_payout_number       TEXT,
  min_payout_threshold         NUMERIC(14, 2) NOT NULL DEFAULT 500.00,
  min_active_players_required  INTEGER NOT NULL DEFAULT 3,
  created_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at                   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS affiliate_referrals (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  affiliate_user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  referred_user_id     TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  joined_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_aff_referrals_aff ON affiliate_referrals(affiliate_user_id);

CREATE TABLE IF NOT EXISTS affiliate_commissions (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  affiliate_user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  referred_user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  source_tx_id         UUID REFERENCES transactions(id),
  ngr_amount           NUMERIC(14, 2) NOT NULL,
  commission_amount    NUMERIC(14, 2) NOT NULL,
  status               TEXT NOT NULL DEFAULT 'ON_HOLD' CHECK (status IN ('ON_HOLD', 'RELEASED', 'CANCELLED')),
  release_at           TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '7 days'),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_aff_comm_aff_status ON affiliate_commissions(affiliate_user_id, status);

CREATE TABLE IF NOT EXISTS affiliate_payouts (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  affiliate_user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount               NUMERIC(14, 2) NOT NULL CHECK (amount >= 500),
  telebirr_number      TEXT NOT NULL,
  status               TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'COMPLETED', 'REJECTED')),
  ledger_tx_id         UUID REFERENCES transactions(id),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  settled_at           TIMESTAMPTZ
);

-- ----------------------------------------------------------------------------
-- 9. PROMOTIONS, COUPONS & MONEY RAIN
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS promotions (
  id                   TEXT PRIMARY KEY,
  title                TEXT NOT NULL,
  subtitle             TEXT NOT NULL,
  type                 TEXT NOT NULL CHECK (type IN ('OFFER', 'CASHBACK', 'RAIN')),
  badge_text           TEXT NOT NULL,
  status               TEXT NOT NULL CHECK (status IN ('ACTIVE', 'SCHEDULED', 'EXPIRED')),
  min_deposit          NUMERIC(14, 2),
  bonus_percent        NUMERIC(5, 2),
  bonus_amount         NUMERIC(14, 2),
  time_window          TEXT,
  expiry_date          TEXT NOT NULL,
  action_text          TEXT NOT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS coupons (
  code                 TEXT PRIMARY KEY,
  amount               NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  max_uses             INTEGER NOT NULL CHECK (max_uses > 0),
  used_count           INTEGER NOT NULL DEFAULT 0 CHECK (used_count >= 0 AND used_count <= max_uses),
  is_active            BOOLEAN NOT NULL DEFAULT TRUE,
  expires_at           TIMESTAMPTZ,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS coupon_redemptions (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_code          TEXT NOT NULL REFERENCES coupons(code) ON DELETE RESTRICT,
  user_id              TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  amount               NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  tx_id                UUID NOT NULL REFERENCES transactions(id),
  redeemed_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (coupon_code, user_id)
);

CREATE TABLE IF NOT EXISTS money_rain_drops (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  total_amount         NUMERIC(14, 2) NOT NULL CHECK (total_amount > 0),
  recipients_count     INTEGER NOT NULL CHECK (recipients_count > 0),
  amount_per_winner    NUMERIC(14, 2) NOT NULL CHECK (amount_per_winner > 0),
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS money_rain_winners (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  drop_id              UUID NOT NULL REFERENCES money_rain_drops(id) ON DELETE CASCADE,
  user_id              TEXT REFERENCES users(id) ON DELETE SET NULL,
  username             TEXT NOT NULL,
  masked_phone         TEXT NOT NULL,
  amount               NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  tx_id                UUID REFERENCES transactions(id)
);

CREATE INDEX IF NOT EXISTS idx_money_rain_winners_drop ON money_rain_winners(drop_id);

-- ----------------------------------------------------------------------------
-- 10. ADMINISTRATIVE AUDIT LOGS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_audit_logs (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_user_id        TEXT REFERENCES users(id) ON DELETE SET NULL,
  admin_telegram_id    BIGINT,
  admin_username       TEXT NOT NULL,
  action               TEXT NOT NULL, -- e.g. 'APPROVE_DEPOSIT', 'REJECT_WITHDRAWAL', 'TRIGGER_MONEY_RAIN'
  target_type          TEXT NOT NULL, -- e.g. 'DEPOSIT', 'WITHDRAWAL', 'USER', 'COUPON'
  target_id            TEXT NOT NULL,
  previous_state       JSONB,
  new_state            JSONB,
  reason               TEXT,
  ip_address           INET,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_admin_created ON admin_audit_logs(admin_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_target        ON admin_audit_logs(target_type, target_id);
```

---

## 4. Mandatory Safety & Concurrency Guarantees

### 4.1 Atomic Financial Transactions & Row-Level Locking
All balance-changing operations run inside `withTransaction` (`BEGIN ... COMMIT`, `ROLLBACK` on any error):
- **Deterministic Lock Order:** Always lock `wallets` before inserting/updating `transactions` or game records, and when locking a `deposit` or `withdrawal`, lock `deposits`/`withdrawals` first -> then `wallets`. This prevents circular lock waits (deadlocks).
- **Atomic Stake Debit (`debitStake`):**
  ```sql
  UPDATE wallets
  SET available_balance = available_balance - $1,
      wager_remaining = GREATEST(0, wager_remaining - $1),
      version = version + 1,
      updated_at = NOW()
  WHERE user_id = $2 AND available_balance >= $1
  RETURNING *;
  ```
  If 0 rows are returned, throw `Insufficient balance` and roll back. Even under 100 concurrent requests, PostgreSQL row-level locking serializes updates to that `user_id` row, and `CHECK (available_balance >= 0)` acts as a hard database backstop.

### 4.2 Idempotency & Duplicate Settlement Prevention
- **Deposit Proof Submission (`submitDepositProof`) & Approval (`approveDeposit`):**
  1. `SELECT * FROM deposits WHERE id = $1 FOR UPDATE;`
  2. If `status IN ('COMPLETED', 'APPROVED')`, return the existing deposit and wallet without crediting again.
  3. Update `deposits.reference_code` — `idx_deposits_unique_ref_code` rejects duplicate Telebirr/CBE transaction IDs at the database level (`23505` unique violation).
  4. Insert `transactions` with `idempotency_key = 'deposit_credit:' || deposit_id` (unique constraint guarantees at-most-once settlement).
- **Withdrawal Request & Rejection:**
  - `requestWithdrawal` locks `wallets` (`FOR UPDATE`), verifies `available_balance >= amount + 50`, clears `bonus_balance`/`wager_remaining`, deducts `amount + 50`, and inserts `withdrawals` + `transactions`.
  - `rejectWithdrawal` locks `withdrawals` (`FOR UPDATE`); if `status = 'REJECTED'`, returns idempotently; otherwise marks `REJECTED` and refunds `amount + fee` with `idempotency_key = 'withdrawal_refund:' || withdrawal_id`.
- **Aviator Cashouts:**
  - `executeCashout` locks `aviator_bets` (`FOR UPDATE`); if `status != 'ACTIVE'`, returns idempotently without double-crediting.
  - Combined with an in-memory `cashingOut` guard in `AviatorRoom` so the 50ms tick loop never queues duplicate DB calls for the same `betId`.

### 4.3 Game Recovery After Server Restart
- **Aviator (`AviatorRoom.start()`):**
  - Query `SELECT * FROM aviator_rounds WHERE state IN ('BETTING', 'FLYING') ORDER BY round_number DESC LIMIT 1`.
  - For any interrupted round: lock uncashed `aviator_bets` (`status = 'ACTIVE'`), refund stakes (`AVIATOR_REFUND`) atomically in `withTransaction`, mark bets `REFUNDED`, and mark the round `ABORTED`.
  - Resume `aviator_round_seq` from `MAX(round_number)` and load the last 20 `CRASHED` multipliers into `crashHistory`.
- **Chicken Road 2.0:**
  - Every `stepIndex === 0` creates an `ACTIVE` row in `chicken_road_games`.
  - Subsequent steps lock the `ACTIVE` row (`FOR UPDATE`), compute survival server-side, and update `current_step` / `current_multiplier` / `step_history`.
  - Cashout locks the `ACTIVE` row, verifies `status = 'ACTIVE'`, computes `payout = stake * current_multiplier` strictly from DB state (never trusting client-supplied multipliers), and marks `CASHED_OUT`.
- **Keno & Slot:**
  - Executed as a single atomic transaction: debit stake -> compute outcome -> insert game record -> credit win (if `payout > 0`). No intermediate state can be orphaned on crash.

---

## 5. Secure Database Connections (AletCloud PostgreSQL 17)

- **Credentials:** Read exclusively from `server/.env` (`DATABASE_URL` or `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `PGSSLMODE`). Never hardcoded, never printed in logs or error responses, never committed (`.env` in `.gitignore`).
- **TLS/SSL:** Enforce encrypted transport (`ssl: { rejectUnauthorized: true, ca: ... }` when CA cert is provided, or `PGSSLMODE=require`).
- **Least-Privilege Roles:**
  - `edilbet_app`: `SELECT, INSERT, UPDATE` on application tables, `USAGE, SELECT` on sequences (`user_id_seq`, `aviator_round_seq`). **No `DROP`, `TRUNCATE`, or `ALTER` privileges.**
  - `edilbet_migrator`: Used only during approved schema migrations.
- **Pool & Timeouts (`pg.Pool`):**
  - `max: 20` connections, `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 5000`.
  - Per-session safety defaults: `statement_timeout = 5000` (5s), `lock_timeout = 3000` (3s), `idle_in_transaction_session_timeout = 10000` (10s).

---

## 6. Backup & Restoration Strategy

1. **Automated Backups (AletCloud Managed + Off-Site):**
   - Continuous WAL archiving for Point-In-Time Recovery (PITR) to any second within the retention window.
   - Daily logical/physical snapshots (`pg_dump --format=custom --no-owner --no-acl`) encrypted at rest.
   - Retention policy: **7 daily**, **4 weekly**, **3 monthly** backups.
2. **Pre-Change Snapshots:**
   - Mandatory manual snapshot before any schema migration or major release.
3. **Restoration & Verification Drill:**
   - Monthly automated restore test into an isolated staging database using `pg_restore --clean --if-exists`.
   - Post-restore integrity checks:
     - Verify row counts across `users`, `wallets`, `transactions`, `deposits`, `withdrawals`.
     - Run financial reconciliation query: confirm `SUM(transactions.amount)` matches `wallets.available_balance` invariants and zero negative balances exist.
   - **RPO Target:** <= 5 minutes (via PITR). **RTO Target:** <= 30 minutes.

---

**Status:** Ready for owner review. Please approve `EDILBET_DB02_POSTGRESQL_ARCHITECTURE.md` before any schema creation or code implementation begins.
