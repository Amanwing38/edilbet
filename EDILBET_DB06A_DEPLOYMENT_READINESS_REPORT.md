# EDILBET — DB-06A: DEPLOYMENT READINESS REPORT

**Project:** `C:\Users\WINDOWS1\Desktop\betting\edilbet`  
**Target Infrastructure:** AletCloud App + Managed PostgreSQL 17 (`edilbet-prod`)  
**Status:** Ready for Owner Approval — No deployment, no AletCloud connection, and no production changes executed.

---

## 1. Application Architecture Decision

**Selected Architecture:** **One unified web application (`replicas: 1`)** running Express, Socket.IO (`AviatorRoom`), and the Grammy Telegram polling bot in a single Node.js process (`node server/dist/index.js`).

### Rationale
1. **Real-Time Wallet Sync:** `bot.ts` uses `registerSocketEmitter((userId, wallet) => io.emit('wallet_updated', ...))` so admin deposit/withdrawal approvals in Telegram immediately update connected Mini App clients over Socket.IO.
2. **In-Process Aviator Engine:** `AviatorRoom` runs a 50ms tick loop and broadcasts `aviator_tick` / `aviator_crashed` directly through `io`.
3. **Single Polling Instance Guarantee:** Deploying **1 replica** with `BOT_POLLING_ENABLED=true` ensures exactly one `getUpdates` polling loop runs, preventing Telegram `409 Conflict` duplicate-polling errors.
4. **Private Initial Testing:** Keep the AletCloud service private/unlisted (and `ENABLE_RENDER_KEEPALIVE` unset) until owner-approved testing completes.

---

## 2. Build, Startup & Health Check Configuration

| Item | Configuration |
| --- | --- |
| **Build Command** | `npm run build` (runs `client` `tsc && vite build` and `server` `tsc`) |
| **Startup Command** | `npm start` (`node server/dist/index.js`) |
| **Docker Image** | `Dockerfile` (Node 22 Alpine multi-stage; copies `client/dist`, `server/dist`, `server/src/db/schema.sql`, `server/dist/db/schema.sql`, and production `node_modules`) |
| **Health Check Endpoint** | `GET /api/health` (returns `200` when DB is healthy, `503` when degraded) and `GET /api/health/db` (executes `SELECT version(), current_database()`) |
| **Startup Sequence** | `DBService.init()` (`validatePgConfig()` + idempotent `runMigrations()`) -> `aviatorRoom.start()` (`recoverInterruptedAviatorRounds()`) -> `server.listen(PORT, '0.0.0.0')` |

---

## 3. Database Safety & Verification Summary

- **JSON Data Preserved:** `server/data/edilbet_db.json` is untouched (`9,359` bytes, `10/31/2026`); no JSON balances or users were imported.
- **Controlled Migrations:** `runMigrations()` uses `CREATE TABLE IF NOT EXISTS` and `schema_migrations` (`20261127_001_initial_db02_schema`) so repeated startups are safe and non-destructive.
- **Build & Test Verification (After DB-06A Changes):**
  - `client`: `npm.cmd run build` — **PASSED** (exit code `0`).
  - `server`: `npm.cmd run build` — **PASSED** (exit code `0`).
  - `server`: `npm.cmd test` (`vitest run`) — **14 / 14 PASSED** (`telegram.readiness.test.ts` 4/4 including `DATABASE_URL` + `verify-full` + `ALETCLOUD_CA_CERT` + downgrade-block tests; `postgres.integration.test.ts` 10/10).

---

**STOP:** Awaiting owner approval to link AletCloud `edilbet-prod`, inject `DATABASE_URL` / `ALETCLOUD_CA_CERT` / `BOT_TOKEN`, and run the private integration test.
