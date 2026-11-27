# EDILBET — DB-06B: ALETCLOUD SUSPENSION INVESTIGATION

**Project:** EdilBet Bot  
**Hosting:** AletCloud App Hosting (`edilbet`)  
**Deployment URL:** `https://edilbet-bot.app.aletcloud.com`  
**Database:** `edilbet-prod` (`edilbet_prod`)  
**Investigation Time:** `2026-11-27T17:20` (`+03:00`)

---

## FINAL VERDICT: **UNDETERMINED**

Direct AletCloud MCP/API/CLI access is **not available** in this environment, so AletCloud internal deployment history, build/runtime logs, billing status, and suspension events could not be inspected. Furthermore, live HTTP probes during this investigation returned **HTTP 200 OK** rather than `"This service is suspended"`.

---

## 1. Live Evidence & Access Limitations

### 1.1 AletCloud Platform Access
- No AletCloud MCP server is configured, and `aletcloud` CLI is not installed on this host.
- As a result, platform-side suspension reason, container termination events (`OOMKilled`, exit codes), resource usage, and billing/plan status cannot be directly queried.

### 1.2 Live HTTP Probe Results (`2026-11-27T14:20:22Z`)
- `GET https://edilbet-bot.app.aletcloud.com/api/health`:
  - **Status:** `200 OK`
  - **Body:** `{"status":"ok","brand":"Edil Bet (ዕድል ቤት)","time":"2026-11-27T14:20:22.995Z"}`
- `GET https://edilbet-bot.app.aletcloud.com/`:
  - **Status:** `200 OK`
  - **Body:** EdilBet client HTML (`<title>Edil Bet (ዕድል ቤት) — ...`)

### 1.3 Key Finding from `/api/health` Payload
The live `/api/health` response does **not** include the `"db"` health object introduced in local Phase DB-03/DB-06A. This confirms the currently deployed AletCloud container is running the **pre-DB-03** repository state (latest git commit `e887bd8 feat: 3min keepalive`), **not** the uncommitted PostgreSQL 17 integration code.

---

## 2. EdilBet Configuration Review

| Item | Observed Configuration | Assessment |
| --- | --- | --- |
| **Dockerfile** | Multi-stage `node:22-alpine`, `WORKDIR /app`, builds `client` & `server`, copies `schema.sql`, `ENV PORT=10000`, `CMD ["node", "server/dist/index.js"]` | Valid |
| **server/package.json** | `"main": "dist/index.js"`, `"start": "node dist/index.js"`, `"build": "tsc"` | Valid |
| **Port Binding (`index.ts`)** | `server.listen(PORT, '0.0.0.0', ...)` with `PORT = Number(process.env.PORT) || 3001` | Valid |
| **Database Config (Local DB-06A)** | `DB_BACKEND` defaults to `json`; `postgres` requires `DATABASE_URL` + `PGSSLMODE=verify-full` + `ALETCLOUD_CA_CERT` (if custom CA) | Ready locally, not yet deployed |
| **Telegram Bot (`bot.ts`, `index.ts`)** | Local DB-06A requires `BOT_TOKEN` from env and supports `BOT_POLLING_ENABLED=true` (single instance) | Ready locally, not yet deployed |

---

## 3. Evaluation of Possible Suspension Causes

| # | Possible Cause | Evidence & Assessment |
| --- | --- | --- |
| 1 | **AletCloud application suspension** | `"This service is suspended"` is a platform proxy message. Since the app now returns `200 OK`, it may have been temporarily suspended/auto-paused and resumed; AletCloud event logs are needed to confirm. |
| 2 | **Account or billing restriction** | Cannot be verified without AletCloud billing/account dashboard access. |
| 3 | **Runtime container repeatedly crashing** | Not crashing at `14:20:22Z` (`200 OK`). Past crash loops (if any) require AletCloud runtime logs. |
| 4 | **Insufficient memory or CPU** | Cannot be verified without AletCloud container metrics / `OOMKilled` logs. |
| 5 | **Incorrect monorepo build configuration** | Ruled out for local code: `client` (`tsc && vite build`) and `server` (`tsc`) build cleanly, and `Dockerfile` packages both. |
| 6 | **Missing environment variables** | Not failing on live pre-DB-03 container (`200 OK`). For future DB-06A deployment, `BOT_TOKEN`, `DATABASE_URL`, `PGSSLMODE=verify-full`, and `DB_BACKEND=postgres` must be set. |
| 7 | **Incorrect application startup command** | Ruled out: `node server/dist/index.js` from `/app` matches `Dockerfile` and root `package.json`. |
| 8 | **Health-check or port configuration failure** | Currently passing (`GET /api/health` returned `200 OK` on `0.0.0.0:$PORT`). |
| 9 | **Platform infrastructure incident** | Cannot be verified without AletCloud status/incident history. |

---

## 4. Dashboard Information Needed from Owner

To determine the exact historical cause of `"This service is suspended"`, please provide from the AletCloud dashboard:
1. **App Overview / Status & Events tab** (screenshot or log of any `SUSPENDED` / `RESUMED` / `OOMKilled` events).
2. **Billing / Plan Status** (whether any plan limit, trial expiry, or invoice hold occurred).
3. **Latest Build Logs & Runtime Logs** (with any `DATABASE_URL` or `BOT_TOKEN` values redacted).
4. **Configured Environment Variables list** (key names only, confirming `PORT`, `BOT_TOKEN`, `DATABASE_URL`, `PGSSLMODE`).
