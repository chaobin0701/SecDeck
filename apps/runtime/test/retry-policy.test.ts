import { describe, expect, it } from 'vitest';
import {
  buildHarnessRetryPolicy,
  clampRetryCount,
  classifyRetryReason,
  DEFAULT_RETRY_COUNT,
  isTransientError,
  retryBackoffMs,
} from '../src/retry-policy.js';

describe('retry-policy', () => {
  it('clamps retry counts into [1, 5] with default 3', () => {
    expect(clampRetryCount(undefined)).toBe(DEFAULT_RETRY_COUNT);
    expect(clampRetryCount(null)).toBe(DEFAULT_RETRY_COUNT);
    expect(clampRetryCount('')).toBe(DEFAULT_RETRY_COUNT);
    expect(clampRetryCount(Number.NaN)).toBe(3);
    expect(clampRetryCount(0)).toBe(1);
    expect(clampRetryCount(-2)).toBe(1);
    expect(clampRetryCount(1)).toBe(1);
    expect(clampRetryCount(3)).toBe(3);
    expect(clampRetryCount(5)).toBe(5);
    expect(clampRetryCount(9)).toBe(5);
  });

  it('builds durable harness retry policy from user maxRetries', () => {
    expect(buildHarnessRetryPolicy(4)).toEqual({
      enabled: true,
      maxRetries: 4,
      baseDelayMs: 2000,
      maxAgentDelayMs: 30_000,
    });
    expect(buildHarnessRetryPolicy(99).maxRetries).toBe(5);
  });

  it('classifies timeouts, rate limits, 5xx, and stream disconnects as transient', () => {
    const retryableCases = [
      new Error('LLM request timed out after 120s'),
      new Error('connect ETIMEDOUT 10.0.0.1:443'),
      new Error('HTTP 429 Too Many Requests'),
      new Error('HTTP 500 Internal Server Error'),
      new Error('HTTP 502 Bad Gateway'),
      new Error('HTTP 503 Service Temporarily Unavailable'),
      new Error('HTTP 504 Gateway Timeout'),
      new Error('HTTP 529 overloaded_error'),
      new Error('read ECONNRESET'),
      new Error('socket hang up'),
      new Error('fetch failed'),
      new Error('Anthropic stream ended before message_stop'),
      new Error('stream disconnected before completion'),
    ];
    for (const err of retryableCases) {
      expect(isTransientError(err), err.message).toBe(true);
    }
  });

  it('rejects auth, bad request, quota/billing, and context overflow errors from retry', () => {
    const nonRetryableCases = [
      new Error('HTTP 401 Unauthorized: invalid_api_key'),
      new Error('HTTP 403 Forbidden'),
      new Error('HTTP 400 Bad Request'),
      new Error('HTTP 404 Model not found'),
      new Error('429 insufficient_quota: You exceeded your current quota'),
      new Error('GoUsageLimitError: Monthly usage limit reached'),
      new Error('context_length_exceeded: maximum context length is 128000'),
    ];
    for (const err of nonRetryableCases) {
      expect(isTransientError(err), err.message).toBe(false);
    }
  });

  it('produces readable Chinese retry reason labels and bounded backoff', () => {
    expect(classifyRetryReason('LLM request timed out after 120s')).toBe('服务响应超时');
    expect(classifyRetryReason('HTTP 429 rate_limit')).toBe('上游触发限流 (429)');
    expect(classifyRetryReason('529 overloaded')).toBe('上游服务过载繁忙');
    expect(classifyRetryReason('HTTP 503 Service Unavailable')).toBe('上游服务暂时不可用');
    expect(classifyRetryReason('read ECONNRESET')).toBe('网络连接或流式传输中断');
    expect(retryBackoffMs(1, 2000, 30_000)).toBeGreaterThanOrEqual(1700);
    expect(retryBackoffMs(1, 2000, 30_000)).toBeLessThanOrEqual(2600);
    expect(retryBackoffMs(10, 2000, 30_000)).toBeLessThanOrEqual(34_500);
  });
});
