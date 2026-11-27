# EDILBET — PHASE DB-05: PRE-CONNECTION REMEDIATION REPORT

**Project:** `C:\Users\WINDOWS1\Desktop\betting\edilbet`  
**Technology Provider:** AL TechWorks  
**Baseline:** `EDILBET_DB04_INDEPENDENT_AUDIT.md` (`CONDITIONAL PASS`)  
**Target Database:** AletCloud PostgreSQL 17 (`edilbet-prod`)

---

## 1. Summary of Remediations Completed

### Part A — DB-04 Conditions Resolved
1. **Dockerfile Schema Inclusion (`Dockerfile`):**
   - Added `COPY --from=builder /app/server/src/db/schema.sql ./server/dist/db/schema.sql` and `COPY --from=builder /app/server/src/db/schema.sql ./server/src/db/schema.sql` to the production runner stage so `migrate.ts` (`resolveSchemaPath()`) always finds `schema.sql` inside containers.
2. **Removed Hardcoded Telegram Bot Token (`server/src/index.ts`, `render.yaml`):**
   - Removed the hardcoded `BOT_TOKEN` fallback literal from `server/src/index.ts` (`const BOT_TOKEN = process.env.BOT_TOKEN?.trim();`).
   - Replaced the hardcoded `BOT_TOKEN` value in `render.yaml` with `sync: false`, and added `DB_BACKEND=json` and `PGSSLMODE=verify-full` defaults.
   - Verified `launchBot()` safely skips initialization (returns `null`) when `BOT_TOKEN` is missing or a placeholder.
3. **PostgreSQL TLS & Startup Validation (`server/src/db/pgPool.ts`, `server/src/db/database.ts`, `server/.env.example`):**
   - Changed default `PGSSLMODE` to `verify-full` (`rejectUnauthorized: true`) with optional `PGSSLROOTCERT` / `PG_CA_CERT` CA certificate support. Never silently downgrades TLS.
   - Added `validatePgConfig()` called during `DBService.init()` when `DB_BACKEND=postgres`: validates presence of `DATABASE_URL` or (`PGHOST`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`), validates `PGSSLMODE`, and rejects non-`verify-full`/`verify-ca` modes in `NODE_ENV=production`.

### Part B — Existing Data Preserved
- `server/data/edilbet_db.json` remains completely untouched (`9,359` bytes, `10/31/2026 8:59:35 AM`).
- `DB_BACKEND` remains `json` by default.
- Zero automatic data import or deletion was performed.

### Part C — Telegram & Cashier Safety Hardening
1. **Admin Access Control (`server/src/bot.ts`):**
   - Exported `isAdminTelegramUser(telegramId)` checking `adminChatIds`.
   - Protected `\admin`/`admin`/`\stats`/`stats` text commands, `/stats`/`/admin`/`/users` slash commands, and all 4 admin inline callbacks (`approve_dep`, `reject_dep`, `paid_with`, `reject_with`) against unauthorized ordinary Telegram users.
2. **Unverified Deposit Proof Protection (`server/src/db/pgDatabase.ts`, `server/src/services/walletService.ts`, `server/src/index.ts`):**
   - Updated `submitDepositProof` in both PostgreSQL and JSON backends so submitting a `referenceCode` records the proof and keeps `status = 'PENDING'` **without crediting `wallet.availableBalance`**.
   - Only admin-verified `approveDeposit` credits the wallet atomically inside `withTransaction` with `FOR UPDATE` locking and idempotency protection.

---

## 2. Verification Results

| Check | Outcome | Details |
| --- | --- | --- |
| **Client Production Build** | **PASS** | `npm.cmd run build` (`tsc && vite build`) exited `0`. |
| **Server Production Build** | **PASS** | `npm.cmd run build` (`tsc`) exited `0`. |
| **PostgreSQL Integration Tests** | **PASS** | `tests/postgres.integration.test.ts`: **10 / 10 passed** against isolated `127.0.0.1:5433/edilbet_test` (including updated Test 7 & 8 verifying unverified proofs do not credit wallets). |
| **Telegram Readiness Tests** | **PASS** | `tests/telegram.readiness.test.ts`: **3 / 3 passed** (missing `BOT_TOKEN` safe skip, admin-only Telegram guard, `validatePgConfig()` TLS enforcement). |
| **Docker CLI & Schema Check** | **NOT RUN (CLI Missing) / INSPECTED** | `docker` CLI is not installed on this Windows host, so `docker build` could not execute locally. `Dockerfile` `COPY` directives were inspected and confirmed to copy `schema.sql` into both `./server/dist/db/schema.sql` and `./server/src/db/schema.sql`. |
| **Secret Scan & Git Status** | **PASS** | `Select-String` scan found zero hardcoded bot tokens or PG passwords in `render.yaml` and `server/src/**/*.ts`. `server/data/edilbet_db.json` unchanged. |
