import { describe, expect, it } from 'vitest';
import { BrowserSessionManager } from '../src/browser-manager.js';
import { createBrowserTools } from '../src/browser-tools.js';
import { validateToolImages } from '../src/tool-images.js';

const ONE_PIXEL_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

describe('browser native tools', () => {
  it('registers all 6 browser_* tools and closes cleanly when idle', async () => {
    const manager = new BrowserSessionManager();
    const tools = createBrowserTools(manager, 'session-1', '/tmp');
    expect(tools.map((t) => t.name)).toEqual([
      'browser_navigate',
      'browser_interact',
      'browser_network',
      'browser_auth_state',
      'browser_screenshot',
      'browser_close',
    ]);

    const closed = await manager.closeContext('session-1');
    expect(closed).toEqual({ closedContexts: [] });
    await manager.closeAll();
  });

  it('allows browser_screenshot to return validated PNG image blocks', async () => {
    const meta = new Map<string, unknown>();
    const store = {
      metadata: (key: string) => meta.get(key),
      saveMetadata: (key: string, value: unknown) => meta.set(key, value),
    };
    const checked = await validateToolImages(
      store,
      {
        output: [
          { type: 'text', text: '{"path":"output/shot.png"}' },
          { type: 'image', data: ONE_PIXEL_PNG, mimeType: 'image/png' },
        ],
        isError: false,
      },
      {
        runId: 'run-1',
        taskId: 'task-1',
        toolName: 'browser_screenshot',
        source: 'native',
        arguments: {},
        cwd: '/tmp',
      },
    );
    expect(checked.rejected).toBe(false);
    expect(checked.result.isError).toBe(false);
  });
});
