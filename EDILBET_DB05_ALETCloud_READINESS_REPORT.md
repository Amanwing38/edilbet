# EDILBET — PHASE DB-05: ALETCLOUD READINESS REPORT

**Project:** `C:\Users\WINDOWS1\Desktop\betting\edilbet`  
**Target Infrastructure:** AletCloud PostgreSQL 17 — `edilbet-prod`  
**Current Mode:** `DB_BACKEND=json` (AletCloud connection NOT opened; no deployment executed)

---

## FINAL VERDICT: **PASS**

All DB-04 conditions have been remediated and verified. The codebase is ready for a controlled, owner-approved connection to AletCloud PostgreSQL 17 (`edilbet-prod`) and subsequent private Telegram bot integration testing. *(Note: `docker build` could not be executed locally because `docker` is not installed on this host, so container build verification should be run on the target CI/Render builder.)*

---

## 1. AletCloud Connection & TLS Readiness Checklist

Before enabling `DB_BACKEND=postgres` in a local or staging environment:
1. **Credentials in `server/.env` (never committed):**
   - Set `DB_BACKEND=postgres`
   - Set `DATABASE_URL` (or `PGHOST`, `PGPORT=5432`, `PGDATABASE=edilbet_prod`, `PGUSER`, `PGPASSWORD`)
   - Set `PGSSLMODE=verify-full`
   - If AletCloud uses a custom/private CA, set `PGSSLROOTCERT=/path/to/aletcloud-ca.crt`
2. **Telegram Bot Token:**
   - Set `BOT_TOKEN=<rotated_token_from_botfather>` in `server/.env` (required since hardcoded fallback was removed).
3. **Verify Health Endpoint:**
   - Start server and check `GET /api/health/db` returns `200` with `{ status: "connected", backend: "postgres" }`.

---

## 2. Separate Owner-Approved JSON Data Import Plan (If Required Later)

If existing users, wallets, and transactions from `server/data/edilbet_db.json` must be imported into `edilbet-prod`:
1. **Pre-Import Snapshot:** Take a backup of `edilbet_db.json` and an AletCloud `edilbet-prod` snapshot.
2. **Idempotent One-Time Import Script (`server/scripts/import-json-to-pg.ts` — not yet created):**
   - Run inside a single `withTransaction` block.
   - Insert `users` with `ON CONFLICT (telegram_id) DO NOTHING`.
   - Advance `user_id_seq` to `MAX(numeric_id) + 1` so new registrations never collide.
   - Insert `wallets` with `ON CONFLICT (user_id) DO NOTHING` (or explicit reconciliation if target already has rows).
   - Insert `transactions`, `deposits`, and `withdrawals` with `ON CONFLICT (id) DO NOTHING`.
3. **Post-Import Reconciliation:**
   - Compare `users`, `wallets`, and `transactions` counts and `SUM(available_balance)` between `edilbet_db.json` and PostgreSQL before enabling traffic.

---

**STOP:** Awaiting owner approval before configuring AletCloud credentials in `server/.env`, running `runMigrations()` against `edilbet-prod`, or starting the private Telegram bot integration test.
