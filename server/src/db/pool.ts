import pg from 'pg';
import type { Config } from '../config.js';

export type Db = pg.Pool;

export function createPool(config: Config): Db {
  const pool = new pg.Pool({
    connectionString: config.DATABASE_URL,
    // Supabase requires TLS; its pooler certificate is not in Node's default store.
    ssl: config.DB_SSL ? { rejectUnauthorized: false } : undefined,
    // Supabase's free plan allows about 15 in all, shared by every server, including both
    // the old and the new one during a deploy.
    max: 3,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 15_000,
    // Tests run in their own schema so they never touch live data. The pool waits for this,
    // and a connection that fails it is never handed out.
    onConnect: async (client) => {
      if (config.DB_SCHEMA !== 'public') await client.query(`SET search_path TO ${config.DB_SCHEMA}`);
    },
  });
  pool.on('error', (err) => {
    console.error('[db] idle client error:', err.message);
  });
  return pool;
}

/** Runs fn inside a transaction on one client. */
export async function withTransaction<T>(db: Db, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
