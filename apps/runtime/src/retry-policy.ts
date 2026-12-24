export const MIN_RETRY_COUNT = 1;
export const MAX_RETRY_COUNT = 5;
export const DEFAULT_RETRY_COUNT = 3;

export function clampRetryCount(value: unknown, fallback = DEFAULT_RETRY_COUNT): number {
  if (value === null || value === undefined || value === '') return fallback;
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(MAX_RETRY_COUNT, Math.max(MIN_RETRY_COUNT, Math.round(numeric)));
}

export function buildHarnessRetryPolicy(maxRetries: unknown) {
  return {
    enabled: true,
    maxRetries: clampRetryCount(maxRetries),
    baseDelayMs: 2000,
    maxAgentDelayMs: 30_000,
  };
}

const NON_RETRYABLE_PATTERN =
  /(GoUsageLimitError|FreeUsageLimitError|Monthly usage limit reached|available balance|insufficient_quota|out of budget|quota exceeded|billing|subscription_sharing_usage_limit_exceeded|invalid_api_key|authentication.?failed|unauthorized|forbidden|context_length_exceeded|maximum context length|\b400\b|\b401\b|\b403\b|\b404\b|\b422\b)/i;

const TRANSIENT_ERROR_PATTERN =
  /(timed? out|timeout|ETIMEDOUT|(?<![a-z0-9])(?:408|429|500|502|503|504|520|524|529)(?![a-z0-9])|rate.?limit|too many requests|overloaded|server_busy|servers are currently busy|currently experiencing high demand|model is at capacity|service.?(?:is.?)?(?:temporarily.?)?unavailable|server.?error|internal.?error|provider.?returned.?(?:an.?)?error|unable to forward upstream|upstream.?request.?failed|upstream_stream_read_error|stream was interrupted|http\/?2 stream failed|network.?error|connection.?error|connection.?refused|connection.?lost|other side closed|fetch failed|getaddrinfo|ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|upstream.?connect|reset before headers|socket hang up|socket connection was closed|terminated|premature close|ended without|stream ended before|stream disconnected before completion|cut short after the reply had begun|pending stream has been canceled|retry delay|ResourceExhausted|temporarily unavailable)/i;

export function errorTextOf(error: unknown): string {
  if (error instanceof Error) {
    const cause =
      'cause' in error && error.cause
        ? ` ${error.cause instanceof Error ? error.cause.message : String(error.cause)}`
        : '';
    return `${error.name}: ${error.message}${cause}`.trim();
  }
  return String(error ?? '');
}

export function isTransientError(error: unknown): boolean {
  const text = errorTextOf(error);
  if (!text) return false;
  if (NON_RETRYABLE_PATTERN.test(text)) return false;
  return TRANSIENT_ERROR_PATTERN.test(text);
}

export function classifyRetryReason(rawError: string): string {
  const text = rawError || '';
  if (/(timed? out|timeout|ETIMEDOUT|\b408\b|\b504\b|\b524\b)/i.test(text)) {
    return '服务响应超时';
  }
  if (/(\b429\b|rate.?limit|too many requests|ResourceExhausted)/i.test(text)) {
    return '上游触发限流 (429)';
  }
  if (/(\b529\b|overloaded|server_busy|high demand|at capacity)/i.test(text)) {
    return '上游服务过载繁忙';
  }
  if (/(\b500\b|\b502\b|\b503\b|\b520\b|service.?unavailable|upstream|server.?error|internal.?error)/i.test(text)) {
    return '上游服务暂时不可用';
  }
  if (/(ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|socket|fetch failed|stream|closed|terminated|network|connection)/i.test(text)) {
    return '网络连接或流式传输中断';
  }
  return '上游服务临时异常';
}

export function retryBackoffMs(attempt: number, baseDelayMs = 2000, maxDelayMs = 30_000): number {
  const raw = Math.min(baseDelayMs * 2 ** Math.max(0, attempt - 1), maxDelayMs);
  return Math.round(raw * (0.85 + Math.random() * 0.3));
}
