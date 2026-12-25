import dns from 'node:dns';
import net from 'node:net';
import { readConfig } from '@sentinelforge/shared/config';
import { buildRuntimeApp } from './app.js';

// Avoid Node.js 22 Happy Eyeballs 250ms timeout causing spurious "fetch failed" on IPv4-only hosts
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamily(false);

process.on('unhandledRejection', (reason) => {
  console.error('[runtime] unhandledRejection:', reason);
});

const config = readConfig();
const { app } = await buildRuntimeApp(config);
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, async () => {
    await app.close();
    process.exit(0);
  });
await app.listen({
  host: new URL(config.RUNTIME_URL).hostname,
  port: Number(new URL(config.RUNTIME_URL).port),
});
console.log(`Runtime ready at ${config.RUNTIME_URL}`);
