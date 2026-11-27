import fs from 'fs';
import { Pool, PoolClient, PoolConfig } from 'pg';

let poolInstance: Pool | null = null;

const VALID_SSL_MODES = new Set(['disable', 'allow', 'prefer', 'require', 'verify-ca', 'verify-full', 'no-verify']);

interface ParsedDatabaseUrl {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  sslmode?: string;
  sslrootcert?: string;
}

function parseDatabaseUrlSafe(rawUrl: string): ParsedDatabaseUrl {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid DATABASE_URL format.');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('Invalid DATABASE_URL protocol; expected postgresql:// or postgres://.');
  }

  const database = parsed.pathname.replace(/^\//, '');
  if (!parsed.hostname || !database) {
    throw new Error('Invalid DATABASE_URL: hostname and database name are required.');
  }

  return {
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 5432,
    database: decodeURIComponent(database),
    user: decodeURIComponent(parsed.username || ''),
    password: decodeURIComponent(parsed.password || ''),
    sslmode: parsed.searchParams.get('sslmode')?.toLowerCase() || undefined,
    sslrootcert: parsed.searchParams.get('sslrootcert') || undefined,
  };
}

function resolveCaCertificate(urlSslRootCert?: string): string | undefined {
  const inlineRaw = process.env.ALETCLOUD_CA_CERT?.trim() || process.env.PG_CA_CERT?.trim();
  if (inlineRaw) {
    if (inlineRaw.includes('BEGIN CERTIFICATE')) {
      return inlineRaw.replace(/\\n/g, '\n');
    }
    if (fs.existsSync(inlineRaw)) {
      return fs.readFileSync(inlineRaw, 'utf-8');
    }
    // Support base64-encoded PEM
    const decoded = Buffer.from(inlineRaw, 'base64').toString('utf-8');
    if (decoded.includes('BEGIN CERTIFICATE')) {
      return decoded;
    }
    throw new Error('Invalid ALETCLOUD_CA_CERT / PG_CA_CERT: expected PEM certificate, base64 PEM, or readable file path.');
  }

  const certPath = process.env.PGSSLROOTCERT?.trim() || urlSslRootCert?.trim();
  if (certPath) {
    if (!fs.existsSync(certPath)) {
      throw new Error(`Configured PGSSLROOTCERT file not found at: ${certPath}`);
    }
    return fs.readFileSync(certPath, 'utf-8');
  }

  return undefined;
}

/**
 * Resolves effective SSL mode without allowing silent downgrades.
 */
export function resolveEffectiveSslMode(urlSslMode?: string): string {
  const envMode = process.env.PGSSLMODE?.trim().toLowerCase();
  const mode = envMode || urlSslMode || 'verify-full';

  if (!VALID_SSL_MODES.has(mode)) {
    throw new Error(`Invalid PGSSLMODE="${mode}". Expected one of: ${Array.from(VALID_SSL_MODES).join(', ')}.`);
  }

  // Prevent silent downgrade via DATABASE_URL query params if PGSSLMODE=verify-full is configured
  if (envMode === 'verify-full' && urlSslMode && urlSslMode !== 'verify-full') {
    throw new Error(`TLS downgrade blocked: DATABASE_URL specifies sslmode=${urlSslMode}, but PGSSLMODE=verify-full is required.`);
  }

  if (process.env.NODE_ENV === 'production' && mode !== 'verify-full') {
    throw new Error(`Insecure PGSSLMODE="${mode}" in production. Must be "verify-full" with hostname verification.`);
  }

  return mode;
}

/**
 * Validates PostgreSQL configuration at startup when DB_BACKEND=postgres.
 * Never logs or exposes credentials or connection strings.
 */
export function validatePgConfig(): void {
  const rawUrl = process.env.DATABASE_URL?.trim();
  let urlSslMode: string | undefined;
  let urlSslRootCert: string | undefined;

  if (rawUrl) {
    const parsed = parseDatabaseUrlSafe(rawUrl);
    urlSslMode = parsed.sslmode;
    urlSslRootCert = parsed.sslrootcert;
  } else {
    const hasDiscrete = Boolean(
      process.env.PGHOST?.trim() &&
        process.env.PGDATABASE?.trim() &&
        process.env.PGUSER?.trim() &&
        process.env.PGPASSWORD !== undefined
    );
    if (!hasDiscrete) {
      throw new Error(
        'PostgreSQL configuration incomplete: set DATABASE_URL or PGHOST, PGDATABASE, PGUSER, and PGPASSWORD.'
      );
    }
  }

  const mode = resolveEffectiveSslMode(urlSslMode);
  if (mode === 'verify-full' || mode === 'verify-ca') {
    resolveCaCertificate(urlSslRootCert);
  }
}

export function buildPoolConfig(): PoolConfig {
  const rawUrl = process.env.DATABASE_URL?.trim();
  const parsedUrl = rawUrl ? parseDatabaseUrlSafe(rawUrl) : null;

  const sslMode = resolveEffectiveSslMode(parsedUrl?.sslmode);
  let ssl: PoolConfig['ssl'] = false;
  if (sslMode !== 'disable') {
    if (sslMode !== 'verify-full') {
      throw new Error(`Unsupported insecure SSL mode "${sslMode}" for AletCloud pool. Use "verify-full" (or "disable" in non-production local tests).`);
    }
    const ca = resolveCaCertificate(parsedUrl?.sslrootcert);
    ssl = {
      rejectUnauthorized: true,
      ...(ca ? { ca } : {}),
    };
  }

  const statementTimeout = Number(process.env.PG_STATEMENT_TIMEOUT_MS) || 5000;
  const lockTimeout = Number(process.env.PG_LOCK_TIMEOUT_MS) || 3000;
  const max = Number(process.env.PGPOOL_MAX) || 20;

  return {
    host: parsedUrl ? parsedUrl.host : process.env.PGHOST || 'localhost',
    port: parsedUrl ? parsedUrl.port : Number(process.env.PGPORT) || 5432,
    database: parsedUrl ? parsedUrl.database : process.env.PGDATABASE || 'edilbet_prod',
    user: parsedUrl ? parsedUrl.user : process.env.PGUSER,
    password: parsedUrl ? parsedUrl.password : process.env.PGPASSWORD,
    max,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    ssl,
    options: `-c statement_timeout=${statementTimeout} -c lock_timeout=${lockTimeout} -c idle_in_transaction_session_timeout=10000`,
  };
}

export function getPool(): Pool {
  if (!poolInstance) {
    poolInstance = new Pool(buildPoolConfig());
    poolInstance.on('error', (err) => {
      // Log only sanitized error message; never log connection strings or credentials
      console.error('⚠️ PostgreSQL pool idle client error:', err.message);
    });
  }
  return poolInstance;
}

/**
 * Allows tests to inject or reset a dedicated test pool.
 */
export async function resetPool(customPool?: Pool): Promise<void> {
  if (poolInstance && poolInstance !== customPool) {
    await poolInstance.end().catch(() => {});
  }
  poolInstance = customPool ?? null;
}

export async function closePool(): Promise<void> {
  if (poolInstance) {
    const p = poolInstance;
    poolInstance = null;
    await p.end();
  }
}

/**
 * Executes a callback inside an ACID PostgreSQL transaction.
 * Automatically commits on success and rolls back on any error.
 */
export async function withTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackErr: any) {
      console.error('⚠️ PostgreSQL rollback error:', rollbackErr?.message || rollbackErr);
    }
    throw err;
  } finally {
    client.release();
  }
}

export interface DbHealthResult {
  ok: boolean;
  backend: 'postgres' | 'json';
  latencyMs: number;
  version?: string;
  database?: string;
  error?: string;
}

export async function checkPgHealth(): Promise<DbHealthResult> {
  const start = Date.now();
  try {
    const res = await getPool().query<{ pg_version: string; db_name: string }>(
      'SELECT version() AS pg_version, current_database() AS db_name'
    );
    const row = res.rows[0];
    return {
      ok: true,
      backend: 'postgres',
      latencyMs: Date.now() - start,
      version: row?.pg_version?.split(' ').slice(0, 2).join(' '),
      database: row?.db_name,
    };
  } catch (err: any) {
    return {
      ok: false,
      backend: 'postgres',
      latencyMs: Date.now() - start,
      error: err?.message || 'Database connection failed',
    };
  }
}
