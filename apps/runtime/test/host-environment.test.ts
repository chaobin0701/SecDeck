import { describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { registerEnvConformance } from '@earendil-works/pi-durable/testing';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { HostEnvironment } from '../src/host-environment.js';

registerEnvConformance(
  { describe, expect, it },
  'HostEnvironment',
  async (use) => {
    const directory = await mkdtemp(
      path.join(tmpdir(), 'sentinelforge-env-conformance-'),
    );
    const env = new HostEnvironment(directory, 5);
    try {
      await use(env);
    } finally {
      await env.cleanup(BACKGROUND_CONTEXT);
      await rm(directory, { recursive: true, force: true });
    }
  },
);
