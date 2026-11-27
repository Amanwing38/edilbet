# EDILBET — PHASE DB-04: SECURITY REPORT

**Project:** `C:\Users\WINDOWS1\Desktop\betting\edilbet`  
**Scope:** PostgreSQL 17 integration, credential management, TLS, access control, financial safety, and pre-existing repository secrets check.

---

## 1. Database Security Assessment

| Control | Current State | Risk Level | Recommendation |
| --- | --- | --- | --- |
| **Credential Storage** | Read from `process.env` (`DATABASE_URL` / `PG*`); `.env` is in `.gitignore`; `.env.example` has placeholders only. | Low | Maintain `.env` outside Git; configure AletCloud secrets in Render/host environment variables. |
| **Credential Logging** | Scanned `server/src/**/*.ts`: no `console.log`/`warn`/`error` prints `DATABASE_URL`, `PGPASSWORD`, or pool config. | Low | Keep `err.message`-only logging in `pgPool.ts` and `index.ts`. |
| **TLS / Transport Encryption** | `pgPool.ts` enables SSL by default (`PGSSLMODE=require`), but `rejectUnauthorized` is `false` unless `PGSSLMODE` is `verify-full` or `verify-ca`. | Medium | Set `PGSSLMODE=verify-full` (with AletCloud CA certificate if needed) in production to prevent MITM attacks. |
| **Database Role Privileges** | Architecture specifies separate `edilbet_app` (`SELECT, INSERT, UPDATE`) and `edilbet_migrator` roles. | Medium | Ensure the AletCloud connection string used by the Node.js runtime uses `edilbet_app` (not superuser) after initial migration. |
| **SQL Injection Protection** | All queries in `pgDatabase.ts` and `pgPool.ts` use parameterized `$1, $2, ...` placeholders; zero string-interpolated user inputs in SQL. | Low | Maintain strict parameterized queries for all future endpoints. |
| **Timeouts & DoS Protection** | `pgPool.ts` sets `statement_timeout=5000`, `lock_timeout=3000`, `idle_in_transaction_session_timeout=10000`, `connectionTimeoutMillis=5000`, `max=20`. | Low | Monitor pool saturation under peak Aviator traffic. |

---

## 2. Financial & Concurrency Security

- **Overdraft / Negative Balance Prevention:** Enforced at both query level (`WHERE available_balance >= $1`) and schema level (`CHECK (available_balance >= 0)`). Verified with 10 concurrent bet requests and 3 concurrent withdrawal requests.
- **Duplicate Settlement Prevention:** Enforced via `SELECT ... FOR UPDATE` row locks, `idempotency_key UNIQUE` on `transactions`, `idx_tx_settlement_guard`, and `idx_deposits_unique_ref_code` on `UPPER(TRIM(reference_code))`.
- **Authoritative Server-Side Game State:** Aviator, Keno, Chicken Road 2.0, and Slots compute outcomes and payouts server-side; `cashoutChickenRoadAtomic` caps payout using the server-stored `current_multiplier` in `chicken_road_games`.

---

## 3. Pre-Existing Repository Findings (Outside DB-03 Scope)

During the security scan, the following **pre-existing** issues from the original repository were observed (not introduced by DB-03, and left untouched per "DO NOT MODIFY APPLICATION FILES"):

1. **Hardcoded `BOT_TOKEN` Fallback (High):** `server/src/index.ts` (line 47) and `render.yaml` (lines 11–12) contain a hardcoded Telegram `BOT_TOKEN` fallback literal. **Action Required:** Rotate the Telegram bot token via `@BotFather`, remove the literal from `render.yaml` and `index.ts`, and inject `BOT_TOKEN` strictly via environment variables.
2. **Unauthenticated Admin & Header-Spoofable `getUserId` (High):** `getUserId(req)` in `server/src/index.ts` accepts `x-user-id`, `query.userId`, or `body.userId` without Telegram `initData` HMAC signature verification, and `/api/admin/*` endpoints lack admin authentication middleware. **Action Required:** Add Telegram WebApp `initData` HMAC validation and admin role/token verification before public production exposure.
3. **Dockerfile Runner Missing `schema.sql` (Medium):** `Dockerfile` runner stage copies `server/dist` and `server/package.json`, but not `server/src/db/schema.sql`. **Action Required:** Copy `server/src/db/schema.sql` (or include `.sql` in the server build step) before building Docker images for production.
