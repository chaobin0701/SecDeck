import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const envPath = path.join(root, '.env');
if (!existsSync(envPath)) {
  const databasePassword = randomBytes(24).toString('hex');
  const values = [
    'NODE_ENV=development',
    'API_HOST=127.0.0.1',
    'API_PORT=3000',
    'SERVE_WEB=true',
    'APP_URL=http://localhost:5173',
    'TRUSTED_ORIGINS=http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://127.0.0.1:3000',
    'OPEN_CORS=true',
    `POSTGRES_PASSWORD=${databasePassword}`,
    `DATABASE_URL=postgresql://sentinelforge:${databasePassword}@localhost:5432/sentinelforge`,
    `BETTER_AUTH_SECRET=${randomBytes(48).toString('hex')}`,
    `ENCRYPTION_KEY=${randomBytes(32).toString('hex')}`,
    `INTERNAL_SERVICE_TOKEN=${randomBytes(32).toString('hex')}`,
    'DATA_DIR=./data',
    'LOG_LEVEL=info',
  ];
  writeFileSync(envPath, `${values.join('\n')}\n`, { mode: 0o600, flag: 'wx' });
  console.log('Created .env with unique local service credentials.');
} else {
  console.log('Using existing .env.');
}
for (const directory of ['artifacts', 'runtime', 'workspaces']) {
  mkdirSync(path.join(root, 'data', directory), { recursive: true });
}
console.log('Next: pnpm db:up && pnpm db:migrate && pnpm dev');
