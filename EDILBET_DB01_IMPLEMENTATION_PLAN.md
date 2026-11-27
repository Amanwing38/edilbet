# EDILBET — PHASE DB-01: NEW POSTGRESQL 17 DATABASE INTEGRATION PLAN

**Project:** `C:\Users\WINDOWS1\Desktop\betting\edilbet`  
**Target Database:** AletCloud PostgreSQL 17 (`edilbet-prod`)  
**Mode:** New database integration (non-destructive; no migration of existing data; existing `server/data/edilbet_db.json` untouched)  
**Status:** Awaiting Approval — No existing files modified, no destructive operations run, no deployment executed.

---

## 1. Codebase Inspection Findings

### 1.1 Project Structure & Packages
- **Root (`package.json` — `edilbet-platform`):** Monorepo scripts for building and running `client/` and `server/`.
- **Backend (`server/package.json` — `edilbet-server`):** Node.js + TypeScript (`tsx` in dev, `tsc` -> `server/dist/index.js` in prod). Dependencies: `express`, `socket.io`, `grammy`, `cors`, `dotenv`, `uuid`.
  - **Missing DB drivers:** Neither `pg` / `@types/pg` nor any SQLite driver (`sqlite3`, `better-sqlite3`) is installed.
- **Frontend (`client/package.json` — `edilbet-client`):** React 19, Vite 6, Tailwind CSS, `socket.io-client`, `lucide-react`. Built into `client/dist/` and served statically by Express.
- **Gitignore (`.gitignore`):** Already ignores `node_modules/`, `.env`, `.env.local`, `.env.*.local`, `*.log`. (`server/data/` and `*.db` / `*.sqlite` are not currently listed, though `server/data/edilbet_db.json` is local runtime data.)

### 1.2 Existing Database Architecture (Critical Finding)
- **No SQLite database exists in the project.** Although a comment in `server/src/services/walletService.ts` references "SQLite DB", there are no SQLite dependencies or `.sqlite`/`.db` files.
- **Current Persistence (`server/src/db/database.ts` — `DBService`):**
  - Uses in-memory `Map` collections (`users`, `usersByTelegramId`, `wallets`, `transactions`) loaded from and atomically persisted to `server/data/edilbet_db.json` via `edilbet_db.json.tmp` + `fs.renameSync`.
  - All `DBService` methods are **synchronous**.
- **Volatile In-Memory State Outside `DBService`:**
  - `AffiliateService` (`server/src/services/affiliateService.ts`): Stores `profiles` in a static `Map` (lost on restart).
  - `PromotionService` (`server/src/services/promotionService.ts`): Stores `coupons`, `redeemedUsers`, and `moneyRainHistory` in memory. Also, `redeemCoupon()` mutates `wallet.availableBalance` without calling `DBService.saveWallet()`.
  - `AviatorRoom` (`server/src/games/aviatorRoom.ts`): Stores `currentRound`, `currentBets`, `crashHistory`, and `roundCounter` in memory.

### 1.3 Wallet, Transaction & Game Logic
- **Wallet & Cashier (`server/src/services/walletService.ts`):**
  - `getOrCreateWallet`, `debitStake`, `creditWin`, `createDepositOrder`, `submitDepositProof`, `approveDeposit`, `rejectDeposit`, `requestWithdrawal`, `completeWithdrawal`, `rejectWithdrawal`.
  - **Concurrency & Atomicity Gaps for Async DB:** Currently relies on single-threaded synchronous execution. Once DB calls become `async`, concurrent requests (e.g., dual Aviator bets, simultaneous cashout + crash, double withdrawal, duplicate deposit proof) will be vulnerable to race conditions without PostgreSQL transactions (`BEGIN ... COMMIT`), row-level locking (`SELECT ... FOR UPDATE`), and atomic conditional balance updates.
- **Games:**
  - **Aviator (`server/src/games/aviatorRoom.ts`, `provablyFair.ts`):** 5s `BETTING` -> `FLYING` (50ms tick loop) -> `CRASHED` (3s pause). Calls `WalletService.debitStake` and `WalletService.creditWin`.
  - **Fast Keno (`server/src/index.ts`, `kenoEngine.ts`, `provablyFair.ts`):** `POST /api/games/keno/play` debits stake, draws 20/80 numbers, credits win if `payout > 0`.
  - **Chicken Road 2.0 (`server/src/index.ts`):** `POST /api/games/chicken-road/step` debits on `stepIndex === 0` and credits on `isCashingOut`.
  - **Slot Machine (`server/src/index.ts`):** `POST /api/games/slot/spin` debits `SLOT_BET` and credits `SLOT_WIN` if `payout > 0`.

### 1.4 Existing Tests
- **None:** There are no existing test files (`*test*`, `*spec*`) and no `"test"` script in root or `server/package.json`.

---

## 2. Implementation Plan (Tasks A–K)

### Phase 1: Dependencies & Environment Configuration (Tasks B, C, D)
1. **Install PostgreSQL Driver (`server/`):**
   - Add `pg` to `server/package.json` dependencies and `@types/pg` to `devDependencies`.
   - Add `vitest` (or Node built-in `node --test` with `tsx`) for automated DB tests.
2. **Environment Variables & Security:**
   - Support `DATABASE_URL` and/or discrete `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `PGSSLMODE` in `server/.env` (never committed, never logged).
   - Add `DB_BACKEND=json|postgres` feature flag (defaulting to `json` until explicitly switched to `postgres`) so the new PostgreSQL database **never silently replaces** the existing `edilbet_db.json` store.
   - Add `server/.env.example` with placeholder keys only (no credentials).
   - Verify `.gitignore` covers `.env`, `server/.env`, `.env.*` (except `.env.example`).

### Phase 2: Connection Pool & Health Checks (Tasks E, J)
1. **Create `server/src/db/pgPool.ts`:**
   - Initialize `pg.Pool` with SSL enabled (`ssl: { rejectUnauthorized: ... }` configurable for AletCloud PostgreSQL 17), `max: 20`, `idleTimeoutMillis: 30000`, `connectionTimeoutMillis: 5000`.
   - Attach pool `error` listener (log error message only, never connection strings or credentials).
   - Provide `withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T>` helper with automatic `BEGIN`, `COMMIT`, `ROLLBACK`, and `client.release()`.
   - Provide graceful shutdown hook (`pool.end()`) on `SIGINT` / `SIGTERM`.
2. **Database Health Check (`GET /api/health` & `/api/health/db`):**
   - Execute `SELECT 1 AS ok, version() AS pg_version, current_database() AS db_name` with a short timeout.
   - Return `200` when healthy (`{ status: 'ok', db: 'connected', ... }`) and `503` when DB is unreachable (sanitized error, no credentials).

### Phase 3: PostgreSQL 17 Schema Design (Tasks F, G)
Create `server/src/db/schema.sql` (idempotent `CREATE TABLE IF NOT EXISTS` + indexes) and a safe schema initializer (`server/src/db/migrate.ts` or startup bootstrap):

1. **`users`**
   - `id TEXT PRIMARY KEY` (e.g., `EB-741891`)
   - `telegram_id BIGINT UNIQUE NOT NULL`
   - `username TEXT NOT NULL`
   - `first_name TEXT NOT NULL`
   - `phone_number TEXT`
   - `language TEXT NOT NULL DEFAULT 'am'`
   - `role TEXT NOT NULL DEFAULT 'user'`
   - `referred_by TEXT`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
   - Sequence `user_id_seq` starting at `741891` for race-free ID generation (`EB-<nextval>`).
2. **`wallets`**
   - `user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE`
   - `currency TEXT NOT NULL DEFAULT 'ETB'`
   - `available_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (available_balance >= 0)`
   - `bonus_balance NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (bonus_balance >= 0)`
   - `wager_remaining NUMERIC(14, 2) NOT NULL DEFAULT 0.00 CHECK (wager_remaining >= 0)`
   - `total_deposited NUMERIC(14, 2) NOT NULL DEFAULT 0.00`
   - `total_withdrawn NUMERIC(14, 2) NOT NULL DEFAULT 0.00`
   - `updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
3. **`transactions`** (covers deposits, withdrawals, game bets/wins/refunds, bonuses)
   - `id UUID PRIMARY KEY`
   - `order_number TEXT NOT NULL`
   - `user_id TEXT NOT NULL REFERENCES users(id)`
   - `username TEXT NOT NULL`
   - `type TEXT NOT NULL`
   - `amount NUMERIC(14, 2) NOT NULL`
   - `fee NUMERIC(14, 2) NOT NULL DEFAULT 0.00`
   - `payment_method TEXT NOT NULL`
   - `sender_phone TEXT`
   - `recipient_phone TEXT`
   - `recipient_account TEXT`
   - `account_holder_name TEXT`
   - `reference_code TEXT` (partial unique index `UNIQUE (UPPER(TRIM(reference_code))) WHERE reference_code IS NOT NULL` to enforce duplicate Telebirr/CBE proof protection at DB level)
   - `status TEXT NOT NULL`
   - `admin_note TEXT`
   - `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`
   - `expires_at TIMESTAMPTZ`
   - `settled_at TIMESTAMPTZ`
   - Indexes on `(user_id, created_at DESC)` and `(type, status, created_at DESC)`.
4. **`deposits` & `withdrawals` Views or Dedicated Tables**
   - Either dedicated `deposits` and `withdrawals` tables linked to `transactions(id)` (for clean separation of cashier workflows, expiry, admin approvals, and payout details) OR unified `transactions` table with dedicated `deposit_orders` / `withdrawal_requests` tables. Recommended: keep `transactions` as the immutable financial ledger and add `deposits` and `withdrawals` tables (or keep exact `Transaction` API contract backed by `transactions` + `deposits`/`withdrawals`) so API responses to the frontend remain 100% backward-compatible.
5. **Game Records Tables:**
   - `aviator_rounds`: `id UUID PRIMARY KEY`, `round_number INTEGER UNIQUE NOT NULL`, `server_seed TEXT NOT NULL`, `server_seed_hash TEXT NOT NULL`, `client_seed TEXT NOT NULL`, `crash_multiplier NUMERIC(10, 2) NOT NULL`, `state TEXT NOT NULL`, `started_at TIMESTAMPTZ NOT NULL`, `crashed_at TIMESTAMPTZ`.
   - `aviator_bets`: `id UUID PRIMARY KEY`, `round_id UUID NOT NULL REFERENCES aviator_rounds(id)`, `user_id TEXT NOT NULL REFERENCES users(id)`, `stake NUMERIC(14, 2) NOT NULL`, `auto_cashout NUMERIC(10, 2)`, `cashed_out_at NUMERIC(10, 2)`, `payout NUMERIC(14, 2) NOT NULL DEFAULT 0`, `is_won BOOLEAN NOT NULL DEFAULT FALSE`, `cashed_out BOOLEAN NOT NULL DEFAULT FALSE`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.
   - `game_records` (for Keno, Chicken Road, Slot): `id UUID PRIMARY KEY`, `user_id TEXT NOT NULL REFERENCES users(id)`, `game_type TEXT NOT NULL` (`KENO`, `CHICKEN_ROAD`, `SLOT`), `stake NUMERIC(14, 2) NOT NULL`, `multiplier NUMERIC(10, 4) NOT NULL DEFAULT 0`, `payout NUMERIC(14, 2) NOT NULL DEFAULT 0`, `server_seed TEXT`, `client_seed TEXT`, `details JSONB NOT NULL DEFAULT '{}'::jsonb`, `created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`.

### Phase 4: Async Repository, Atomic Wallet & Concurrency Protection (Tasks C, H, I)
1. **Refactor `DBService` (`server/src/db/database.ts`) behind a clean async interface:**
   - Implement `PgDBService` alongside the existing `JsonDBService` (keeping `edilbet_db.json` completely intact).
   - Switch via `DB_BACKEND=postgres` (explicit opt-in).
2. **Atomic Wallet & Ledger Operations (`withTransaction` + Row Locking):**
   - `debitStake`: Inside `withTransaction`, run `UPDATE wallets SET available_balance = available_balance - $1, wager_remaining = GREATEST(0, wager_remaining - $1), updated_at = NOW() WHERE user_id = $2 AND available_balance >= $1 RETURNING *`. If 0 rows returned, throw `Insufficient balance`. Insert `transactions` row in the same transaction.
   - `creditWin`: Inside `withTransaction`, run `UPDATE wallets SET available_balance = available_balance + $1, updated_at = NOW() WHERE user_id = $2 RETURNING *` and insert `transactions` row.
   - `submitDepositProof` & `approveDeposit`: Inside `withTransaction`, lock the deposit row with `SELECT ... FROM transactions WHERE id = $1 FOR UPDATE`. If already `COMPLETED`/`APPROVED`, return idempotently without double-crediting. Otherwise update status, rely on the unique index on `reference_code` to reject duplicates, and atomically credit `wallets`.
   - `requestWithdrawal`: Inside `withTransaction`, lock `wallets` row with `SELECT ... FOR UPDATE`, verify `available_balance >= amount + 50`, clear `bonus_balance`/`wager_remaining` if > 0, deduct `amount + 50`, and insert `PENDING` withdrawal transaction.
   - `rejectWithdrawal`: Inside `withTransaction`, lock transaction row `FOR UPDATE`; if already `REJECTED`, return idempotently; otherwise mark `REJECTED` and refund `amount + fee` to `wallets`.
   - Fix `PromotionService.redeemCoupon` to use `WalletService.creditWin(..., 'BONUS', ...)` so coupon credits persist in PostgreSQL.
3. **Async Call-Site Updates:**
   - Update `UserService`, `WalletService`, `server/src/index.ts` routes/socket handlers, `server/src/bot.ts` handlers, and `server/src/games/aviatorRoom.ts` to `await` DB operations.
   - In `AviatorRoom`, guard `executeCashout` with an in-memory `cashingOut` set per `betId` before awaiting the DB credit so the 50ms tick loop cannot trigger duplicate auto-cashouts for the same bet.

### Phase 5: Automated Database Tests (Task K)
1. Add a test suite under `server/tests/` covering:
   - Connection pool & `/api/health/db` verification.
   - User creation & lookup (`getOrCreateUser`, `updateUserPhone`).
   - Atomic `debitStake` (success + insufficient balance rejection + `CHECK (available_balance >= 0)`).
   - Concurrent `debitStake` / `requestWithdrawal` stress test (`Promise.all` racing against a single wallet balance to prove no double-spend or negative balance).
   - Deposit lifecycle (`createDepositOrder` -> `submitDepositProof` idempotency & duplicate `referenceCode` rejection -> `approveDeposit` idempotency).
   - Withdrawal lifecycle (`requestWithdrawal` fee + bonus cancellation -> `rejectWithdrawal` refund idempotency).
   - Game record persistence (`aviator_rounds`, `aviator_bets`, `game_records` for Keno/Chicken Road/Slot).

---

## 3. Safety & Rollback Guarantees
- Existing `server/data/edilbet_db.json` will **not** be modified, deleted, or overwritten.
- Existing `DBService` JSON behavior remains preserved when `DB_BACKEND` is unset or `json`.
- No credentials will be hardcoded, printed to logs, or committed to Git.
- No production deployment (`render.yaml`, `Dockerfile`, or remote push) will be executed without explicit approval.

---

**Next Step:** Please review and approve this implementation plan (`EDILBET_DB01_IMPLEMENTATION_PLAN.md`). Once approved, I will begin Phase 1 (dependencies, `.env` configuration, and `pgPool.ts`).
