import { config as loadDotenv } from 'dotenv';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { z } from 'zod';

export const rootDirectory = fileURLToPath(new URL('../../../', import.meta.url));
loadDotenv({ path: path.join(rootDirectory, '.env'), quiet: true });

const environmentSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.url(),
  BETTER_AUTH_SECRET: z.string().min(32),
  ENCRYPTION_KEY: z.string().regex(/^[a-f\d]{64}$/i),
  INTERNAL_SERVICE_TOKEN: z.string().min(32),
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  SERVE_WEB: z.enum(['true', 'false']).default('true').transform((value) => value === 'true'),
  APP_URL: z.url().default('http://localhost:5173'),
  TRUSTED_ORIGINS: z.string().default('http://localhost:5173,http://localhost:3000'),
  OPEN_CORS: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  DATA_DIR: z.string().default('./data'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  RUNTIME_URL: z.url().default('http://127.0.0.1:3100'),
  INTERNAL_API_URL: z.url().default('http://127.0.0.1:3000'),
});

export function readConfig(environment: NodeJS.ProcessEnv = process.env) {
  const parsed = environmentSchema.safeParse(environment);
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join('.')).join(', ');
    throw new Error(`Invalid environment fields: ${fields}. Run pnpm setup and review .env.`);
  }
  return {
    ...parsed.data,
    dataDirectory: path.resolve(rootDirectory, parsed.data.DATA_DIR),
    trustedOrigins: parsed.data.TRUSTED_ORIGINS.split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  };
}
export type AppConfig = ReturnType<typeof readConfig>;
