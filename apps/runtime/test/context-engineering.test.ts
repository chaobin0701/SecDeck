import type { Message } from '@earendil-works/pi-ai';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { pruneContextMessages } from '../src/context-pruner.js';
import { archiveEvidenceFiles, spilloverToolResult } from '../src/tool-output-spillover.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string) {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe('tool-output spillover & evidence archiving', () => {
  it('passes through small tool outputs untouched', async () => {
    const cwd = await makeTempDir('sf-spill-');
    const out = await spilloverToolResult(
      { output: [{ type: 'text', text: 'hello world' }] },
      { cwd, toolName: 'bash', callId: 'call-1' },
    );
    expect(out.spilled).toBe(false);
    expect(out.result.output?.[0]).toEqual({ type: 'text', text: 'hello world' });
  });

  it('spills oversized outputs to .tool-outputs and keeps head/tail + non-text parts', async () => {
    const cwd = await makeTempDir('sf-spill-');
    const big = `HEAD_MARKER\n${'A'.repeat(40_000)}\nTAIL_MARKER`;
    const out = await spilloverToolResult(
      {
        output: [
          { type: 'text', text: big },
          { type: 'image', data: 'abc', mimeType: 'image/png' },
        ],
      },
      { cwd, toolName: 'read', callId: 'call-80k', arguments: { path: '/tmp/ev.txt' } },
    );
    expect(out.spilled).toBe(true);
    expect(out.spilledPath).toBe('.tool-outputs/read-call-80k.txt');
    const text = (out.result.output?.[0] as { text: string }).text;
    expect(text).toContain('HEAD_MARKER');
    expect(text).toContain('TAIL_MARKER');
    expect(text).toContain('.tool-outputs/read-call-80k.txt');
    expect(out.result.output?.[1]).toEqual({ type: 'image', data: 'abc', mimeType: 'image/png' });

    const saved = await readFile(path.join(cwd, out.spilledPath!), 'utf8');
    expect(saved).toBe(big);
  });

  it('never spills protected anchor tools', async () => {
    const cwd = await makeTempDir('sf-spill-');
    const out = await spilloverToolResult(
      { output: [{ type: 'text', text: 'X'.repeat(30_000) }] },
      { cwd, toolName: 'update_task_progress', callId: 'call-p' },
    );
    expect(out.spilled).toBe(false);
  });

  it('archives allowed tmp/workspace evidence files and skips outside paths', async () => {
    const cwd = await makeTempDir('sf-ws-');
    const tmpDir = await makeTempDir('sf-tmp-');
    const srcFile = path.join(tmpDir, 'ev_config.txt');
    await writeFile(srcFile, 'secret-config-dump', 'utf8');

    const archived = await archiveEvidenceFiles([srcFile, '/etc/hosts'], cwd, 'task-99');
    expect(archived).toHaveLength(2);
    expect(archived[0]).toMatch(/^output\/evidence\/task-99-1-ev_config\.txt \(\d+ bytes\)$/);
    expect(archived[1]).toContain('跳过归档');

    const relDest = archived[0].split(' (')[0];
    expect(await readFile(path.join(cwd, relDest), 'utf8')).toBe('secret-config-dump');
  });
});

describe('watermark-based context pruning (KV-cache safe)', () => {
  function makeToolResult(toolName: string, text: string, isError = false): Message {
    return {
      role: 'toolResult',
      toolCallId: `tc-${Math.random()}`,
      toolName,
      content: [{ type: 'text', text }],
      isError,
      timestamp: Date.now(),
    } as unknown as Message;
  }

  function makeSaveFindingCall(evidence: string): Message {
    return {
      role: 'assistant',
      content: [
        {
          type: 'toolCall',
          id: 'call-sf',
          name: 'save_finding',
          arguments: { title: 'Leak', severity: 'high', description: 'd', evidence },
        },
      ],
      timestamp: Date.now(),
    } as unknown as Message;
  }

  it('stays strictly append-only below trigger threshold', () => {
    const msgs: Message[] = [
      makeToolResult('bash', 'A'.repeat(20_000)),
      { role: 'user', content: 'next', timestamp: Date.now() } as Message,
    ];
    const res = pruneContextMessages(msgs, {
      contextWindow: 128_000,
      overheadTokens: 10_000,
      watermark: 0,
    });
    expect(res.advanced).toBe(false);
    expect(res.watermark).toBe(0);
    expect(res.prunedCount).toBe(0);
  });

  it('advances watermark, masks old outputs & bulky save_finding args, preserves errors & protected tools, and keeps prefix frozen', () => {
    const msgs: Message[] = [
      makeToolResult('read', `完整输出已自动落盘保存至：.tool-outputs/read-1.txt\n${'X'.repeat(45_000)}`),
      makeToolResult('bash', `ERR_BOOM ${'E'.repeat(10_000)}`, true),
      makeToolResult('load_skill', 'S'.repeat(8_000)),
      makeSaveFindingCall('V'.repeat(40_000)),
      makeToolResult('save_finding', '{"saved":true}'),
      // Recent protected suffix
      { role: 'user', content: 'continue', timestamp: Date.now() } as Message,
      makeToolResult('bash', 'R'.repeat(60_000)),
    ];

    const first = pruneContextMessages(msgs, {
      contextWindow: 64_000,
      overheadTokens: 12_000,
      watermark: 0,
      triggerRatio: 0.65,
      minSavingsTokens: 5_000,
    });

    expect(first.advanced).toBe(true);
    expect(first.watermark).toBeGreaterThan(0);

    const readText = ((first.messages[0] as unknown as { content: Array<{ text: string }> }).content[0]).text;
    expect(readText).toContain('[已裁剪旧工具输出: read');
    expect(readText).toContain('.tool-outputs/read-1.txt');

    const errText = ((first.messages[1] as unknown as { content: Array<{ text: string }> }).content[0]).text;
    expect(errText).toContain('ERR_BOOM');

    const skillText = ((first.messages[2] as unknown as { content: Array<{ text: string }> }).content[0]).text;
    expect(skillText).toHaveLength(8_000);

    const sfArgs = (first.messages[3] as unknown as { content: Array<{ arguments: { evidence: string } }> })
      .content[0].arguments;
    expect(sfArgs.evidence).toContain('[已落库/已写入的旧入参: evidence');

    // Subsequent turn below next trigger keeps watermark frozen & prefix byte-identical
    const nextTurnMsgs: Message[] = [
      ...msgs,
      { role: 'user', content: 'another small question', timestamp: Date.now() } as Message,
    ];
    const second = pruneContextMessages(nextTurnMsgs, {
      contextWindow: 128_000,
      overheadTokens: 12_000,
      watermark: first.watermark,
    });
    expect(second.advanced).toBe(false);
    expect(second.watermark).toBe(first.watermark);
    expect(JSON.stringify(second.messages.slice(0, first.watermark))).toBe(
      JSON.stringify(first.messages.slice(0, first.watermark)),
    );
  });
});
