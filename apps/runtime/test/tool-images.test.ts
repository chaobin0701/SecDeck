import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { validateToolImages } from '../src/tool-images.js';

// Minimal valid 1x1 PNG
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

describe('validateToolImages read path handling', () => {
  let workspaceDir: string | null = null;

  afterEach(async () => {
    if (workspaceDir) {
      await rm(workspaceDir, { recursive: true, force: true });
      workspaceDir = null;
    }
  });

  const makeStore = () => {
    const map = new Map<string, unknown>();
    return {
      metadata: (k: string) => map.get(k),
      saveMetadata: (k: string, v: unknown) => map.set(k, v),
    };
  };

  it('accepts both relative and absolute paths inside workspace output/', async () => {
    workspaceDir = await mkdtemp(path.join(os.tmpdir(), 'sf-img-test-'));
    const outputDir = path.join(workspaceDir, 'output');
    await mkdir(outputDir, { recursive: true });
    const imgPath = path.join(outputDir, 'proof.png');
    await writeFile(imgPath, Buffer.from(SAMPLE_PNG_BASE64, 'base64'));

    const payload = {
      output: [{ type: 'image' as const, data: SAMPLE_PNG_BASE64, mimeType: 'image/png' }],
      isError: false,
    };

    const relRes = await validateToolImages(makeStore(), payload, {
      runId: 'run-1',
      taskId: 't-1',
      toolName: 'read',
      source: 'native',
      arguments: { path: 'output/proof.png' },
      cwd: workspaceDir,
    });
    expect(relRes.rejected).toBe(false);

    const absRes = await validateToolImages(makeStore(), payload, {
      runId: 'run-1',
      taskId: 't-2',
      toolName: 'read',
      source: 'native',
      arguments: { path: imgPath },
      cwd: workspaceDir,
    });
    expect(absRes.rejected).toBe(false);
  });

  it('rejects absolute paths outside workspace input/ or output/', async () => {
    workspaceDir = await mkdtemp(path.join(os.tmpdir(), 'sf-img-test-'));
    const outsideFile = path.join(workspaceDir, 'secret.png');
    await writeFile(outsideFile, Buffer.from(SAMPLE_PNG_BASE64, 'base64'));

    const payload = {
      output: [{ type: 'image' as const, data: SAMPLE_PNG_BASE64, mimeType: 'image/png' }],
      isError: false,
    };

    const res = await validateToolImages(makeStore(), payload, {
      runId: 'run-1',
      taskId: 't-3',
      toolName: 'read',
      source: 'native',
      arguments: { path: outsideFile },
      cwd: workspaceDir,
    });
    expect(res.rejected).toBe(true);
  });
});
