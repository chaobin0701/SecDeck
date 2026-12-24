import { describe, expect, it } from 'vitest';
import {
  inferModelReasoningMode,
  resolveWorkerThinkingLevel,
  runtimeRunSchema,
  type RuntimeRunInput,
} from '@sentinelforge/contracts';
import { resolveEffectiveThinkingLevel, runtimeModels } from '../src/models.js';

function makeInput(overrides?: Partial<RuntimeRunInput>): RuntimeRunInput {
  return runtimeRunSchema.parse({
    runId: '11111111-1111-4111-8111-111111111111',
    sessionId: '22222222-2222-4222-8222-222222222222',
    content: 'test',
    model: { provider: 'custom-gw', modelId: 'custom-model' },
    providers: [
      {
        id: 'custom-gw',
        protocol: 'openai',
        baseUrl: 'https://internal.example.local/v1',
        apiKey: 'sk-test',
        apiVersion: '2024-10-21',
        models: [
          {
            id: 'custom-model',
            alias: 'Custom Model',
            tokens: 128000,
            isDefault: true,
            enabled: true,
            desc: '',
            reasoningMode: 'auto',
            thinkingFormat: 'auto',
          },
        ],
        customHeaders: [],
      },
    ],
    maxSteps: 10,
    tools: [],
    ...overrides,
  });
}

describe('thinking level controls', () => {
  it('resolves worker thinking level across all policies', () => {
    expect(resolveWorkerThinkingLevel('high', 'downgrade')).toBe('medium');
    expect(resolveWorkerThinkingLevel('medium', 'downgrade')).toBe('low');
    expect(resolveWorkerThinkingLevel('low', 'downgrade')).toBe('off');
    expect(resolveWorkerThinkingLevel('off', 'downgrade')).toBe('off');

    expect(resolveWorkerThinkingLevel('high', 'inherit')).toBe('high');
    expect(resolveWorkerThinkingLevel('high', 'low')).toBe('low');
    expect(resolveWorkerThinkingLevel('off', 'low')).toBe('off');
    expect(resolveWorkerThinkingLevel('high', 'off')).toBe('off');
  });

  it('infers reasoning mode and honors explicit overrides', () => {
    expect(inferModelReasoningMode({ protocol: 'anthropic', modelId: 'claude-sonnet-4-5' })).toBe('multi');
    expect(inferModelReasoningMode({ protocol: 'openai', modelId: 'o3-mini' })).toBe('multi');
    expect(inferModelReasoningMode({ protocol: 'openai', modelId: 'deepseek-r1' })).toBe('multi');
    expect(inferModelReasoningMode({ protocol: 'openai', modelId: 'qwen3-235b' })).toBe('multi');
    expect(inferModelReasoningMode({ protocol: 'openai', modelId: 'gpt-4o-mini' })).toBe('none');

    expect(
      inferModelReasoningMode({
        protocol: 'openai',
        modelId: 'my-internal-llm',
        reasoningMode: 'multi',
      }),
    ).toBe('multi');
    expect(
      inferModelReasoningMode({
        protocol: 'anthropic',
        modelId: 'claude-sonnet-4-5',
        reasoningMode: 'none',
      }),
    ).toBe('none');
  });

  it('degrades non-reasoning models to off and preserves explicit thinkingFormat', () => {
    const nonReasoningInput = makeInput();
    expect(resolveEffectiveThinkingLevel(nonReasoningInput, 'high')).toBe('off');

    const registryNoReasoning = runtimeModels(nonReasoningInput);
    const nonReasoningModel = registryNoReasoning.getModel('custom-gw', 'custom-model');
    expect(nonReasoningModel?.reasoning).toBe(false);
    expect(
      (nonReasoningModel as { compat?: { supportsReasoningEffort?: boolean } })?.compat
        ?.supportsReasoningEffort,
    ).toBe(false);

    const explicitQwenInput = makeInput({
      providers: [
        {
          id: 'custom-gw',
          protocol: 'openai',
          baseUrl: 'https://internal.example.local/v1',
          apiKey: 'sk-test',
          apiVersion: '2024-10-21',
          models: [
            {
              id: 'custom-model',
              alias: 'Internal Qwen',
              tokens: 128000,
              isDefault: true,
              enabled: true,
              desc: '',
              reasoningMode: 'toggle',
              thinkingFormat: 'qwen',
            },
          ],
          customHeaders: [],
        },
      ],
    });
    expect(resolveEffectiveThinkingLevel(explicitQwenInput, 'high')).toBe('high');

    const registryQwen = runtimeModels(explicitQwenInput);
    const qwenModel = registryQwen.getModel('custom-gw', 'custom-model');
    expect(qwenModel?.reasoning).toBe(true);
    expect(
      (qwenModel as { compat?: { thinkingFormat?: string } })?.compat?.thinkingFormat,
    ).toBe('qwen');
  });
});
