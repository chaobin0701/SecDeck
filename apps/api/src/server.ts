import { readConfig } from '@sentinelforge/shared/config';
import { buildApp } from './app.js';
import { stopTelemetry } from './telemetry.js';

const config = readConfig();
const { app } = await buildApp(config);
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    await app.close();
    await stopTelemetry();
    process.exit(0);
  });
}
try {
  await app.listen({ port: config.API_PORT, host: config.API_HOST });
} catch (error) {
  app.log.error(error instanceof Error ? error.message : 'Server startup failed');
  await app.close();
  process.exit(1);
}
