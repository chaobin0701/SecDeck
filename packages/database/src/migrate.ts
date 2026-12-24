import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDatabase } from './index.js';
import { readConfig } from '@sentinelforge/shared/config';

const { db, pool } = createDatabase(readConfig().DATABASE_URL);
try {
  await migrate(db, { migrationsFolder: fileURLToPath(new URL('../migrations', import.meta.url)) });
  console.log('Database migrations applied.');
} finally {
  await pool.end();
}
