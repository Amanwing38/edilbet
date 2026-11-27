# EDILBET — DB-06B: SAFE RECOVERY PLAN

**Project:** EdilBet Bot (`https://edilbet-bot.app.aletcloud.com`)  
**Database:** `edilbet-prod` (`edilbet_prod`)  
**Status:** No recovery actions executed — Awaiting Owner Approval.

---

## 1. Current State & Safety Posture

- Live probes at `2026-11-27T14:20:22Z` returned **HTTP 200 OK** on both `/` and `/api/health` (running the pre-DB-03 build).
- No AletCloud resources were restarted, resumed, redeployed, or modified.
- `edilbet-prod` was not touched, no migrations were run, and `server/data/edilbet_db.json` remains intact.

---

## 2. Minimum Safe Recovery Steps (Owner-Approved Only)

### Step 1: Confirm Cause in AletCloud Dashboard (Read-Only)
1. Check **Billing & Plan Status** for `edilbet` and `edilbet-prod` to confirm there is no unpaid balance, quota suspension, or free-tier sleep/suspension policy.
2. Inspect **Events & Runtime Logs** around the time `"This service is suspended"` appeared to confirm whether it was a billing/platform suspension or a container restart/OOM event.

### Step 2: Verify Environment Variables Before Any New Deployment
If/when the owner approves deploying the local DB-06A PostgreSQL 17 build:
- Confirm `replicas: 1` (single instance so only one Telegram polling loop runs).
- Confirm environment variables (values kept secret):
  - `NODE_ENV=production`
  - `DB_BACKEND=postgres`
  - `DATABASE_URL` (AletCloud private `edilbet-prod` link)
  - `PGSSLMODE=verify-full`
  - `ALETCLOUD_CA_CERT` (AletCloud Root CA PEM, if required by `verify-full`)
  - `BOT_TOKEN` (from `@BotFather`, no hardcoded fallback)
  - `BOT_POLLING_ENABLED=true`
  - `WEBAPP_URL=https://edilbet-bot.app.aletcloud.com`

### Step 3: Post-Recovery Verification (After Owner Approval)
1. Verify `GET https://edilbet-bot.app.aletcloud.com/api/health` returns `200 OK` with `"db": { "ok": true, "backend": "postgres" }`.
2. Verify `GET https://edilbet-bot.app.aletcloud.com/api/health/db` returns `200 OK` with `"status": "connected"`.
3. Run a private Telegram bot test using a dedicated test account (no real-money deposits/withdrawals).

---

**STOP:** Awaiting owner review of `EDILBET_DB06B_SUSPENSION_INVESTIGATION.md` and approval before taking any action on AletCloud.
