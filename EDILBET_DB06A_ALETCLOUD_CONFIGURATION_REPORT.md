# EDILBET — DB-06A: ALETCLOUD CONFIGURATION REPORT

**Project:** `C:\Users\WINDOWS1\Desktop\betting\edilbet`  
**Target Database:** AletCloud PostgreSQL 17 (`edilbet-prod`, database `edilbet_prod`)  
**Installed Driver:** `pg@8.23.1` (with `pg-connection-string@2.14.1`)  
**Status:** Ready for Private AletCloud Link — No connection opened, no deployment executed.

---

## 1. `pg@8.23.1` & `DATABASE_URL` TLS Implementation

### Critical Finding from `pg@8.23.1` Inspection
In `pg/lib/connection-parameters.js` (line 60), passing `connectionString` alongside `ssl` in `PoolConfig` causes `pg` to run `Object.assign({}, config, parse(config.connectionString))`. As a result, a `DATABASE_URL` containing `?sslmode=require` or `?sslmode=disable` would **overwrite** `PoolConfig.ssl` (and strip a custom `ca` certificate or downgrade verification).

### Implemented Solution (`server/src/db/pgPool.ts`)
1. **`parseDatabaseUrlSafe(rawUrl)`:** Parses `DATABASE_URL` using Node's `URL` API into discrete `host`, `port`, `database`, `user`, `password`, and query parameters (`sslmode`, `sslrootcert`), without ever logging the URL or credentials.
2. **`resolveEffectiveSslMode(urlSslMode)`:**
   - Defaults to `verify-full`.
   - **Blocks silent downgrades:** Throws immediately if `PGSSLMODE=verify-full` is set while `DATABASE_URL` specifies a weaker `sslmode` (e.g., `require`, `prefer`, `allow`, `disable`, `no-verify`).
   - In `NODE_ENV=production`, rejects any `sslmode` other than `verify-full`.
3. **`resolveCaCertificate()`:** Loads the AletCloud CA certificate from:
   - `ALETCLOUD_CA_CERT` or `PG_CA_CERT` (inline PEM, `\n`-escaped PEM, base64 PEM, or file path), or
   - `PGSSLROOTCERT` (file path) or `sslrootcert` query parameter in `DATABASE_URL`.
4. **Strict Hostname & Certificate Verification:** Passes explicit `{ host, port, database, user, password, ssl: { rejectUnauthorized: true, ca } }` to `pg.Pool` (never bypassing `checkServerIdentity`). If the AletCloud internal hostname does not match the certificate SAN/CN, Node TLS fails fast with a hostname mismatch error rather than silently bypassing verification.

---

## 2. Exact Environment Variables Required for AletCloud

| Variable | Value / Format | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `production` | Enforces strict `PGSSLMODE=verify-full`. |
| `PORT` | `10000` (or platform-assigned) | HTTP / Socket.IO listen port. |
| `DB_BACKEND` | `postgres` (currently defaults to `json`) | Activates `PgDBService` when explicitly set to `postgres`. |
| `DATABASE_URL` | `postgresql://<user>:<pass>@<host>:5432/edilbet_prod?sslmode=verify-full` | Injected by AletCloud managed DB link. Never logged or committed. |
| `PGSSLMODE` | `verify-full` | Enforces full CA + hostname verification. |
| `ALETCLOUD_CA_CERT` | AletCloud Root CA PEM (or base64 PEM) | Used if AletCloud CA is provided as an env secret. |
| `PGSSLROOTCERT` | `/etc/ssl/certs/aletcloud-ca.crt` (optional) | Alternative file path to AletCloud CA certificate. |
| `BOT_TOKEN` | Telegram Bot Token (via env secret only) | Required for Telegram bot; no hardcoded fallback. |
| `BOT_POLLING_ENABLED` | `true` (on single instance only) | Prevents duplicate `getUpdates` polling. |
| `WEBAPP_URL` | Private test URL | WebApp launch URL for Telegram menu/buttons. |
| `ADMIN_CHAT_ID` | Numeric Telegram admin ID (optional) | Additional authorized admin chat ID. |
| `ENABLE_RENDER_KEEPALIVE` | `false` (or unset) | Disables external Render keep-alive pings during private testing. |
| `PGPOOL_MAX` | `20` | Max pool connections. |
| `PG_STATEMENT_TIMEOUT_MS` | `5000` | Query execution timeout (5s). |
| `PG_LOCK_TIMEOUT_MS` | `3000` | Row-lock wait timeout (3s). |
