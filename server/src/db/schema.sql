-- ============================================================================
-- EDILBET POSTGRESQL 17 SCHEMA (PHASE DB-02 / DB-03)
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 0. SCHEMA MIGRATIONS TRACKING
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS schema_migrations (
  version         TEXT PRIMARY KEY,
  applied_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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

CREATE INDEX IF NOT EXISTS idx_aviator_rounds_state       ON aviator_rounds(state);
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
  action               TEXT NOT NULL,
  target_type          TEXT NOT NULL,
  target_id            TEXT NOT NULL,
  previous_state       JSONB,
  new_state            JSONB,
  reason               TEXT,
  ip_address           INET,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_admin_created ON admin_audit_logs(admin_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_target        ON admin_audit_logs(target_type, target_id);
