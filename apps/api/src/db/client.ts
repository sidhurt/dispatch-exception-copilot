// The copilot's database. Like the mock ERP, it runs on PGlite (Postgres inside this process)
// instead of a separate server. Data lives in memory unless COPILOT_DB_DIR names a folder.
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import * as schema from './schema';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

export async function createDb(dataDir?: string) {
  const client = new PGlite(dataDir);
  const db = drizzle({ client, schema, casing: 'snake_case' });
  await migrate(db, { migrationsFolder });
  return { db, close: () => client.close() };
}

export type Db = Awaited<ReturnType<typeof createDb>>['db'];
