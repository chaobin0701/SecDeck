// Browser client for the SentinelForge API. No runtime dependencies.
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export interface SessionEvent {
  id: number;
  type: string;
  sessionId: string;
  runId: string;
  createdAt: string;
  data: Record<string, unknown>;
}

export interface MainAgentResult {
  agent: {
    id: string;
    kind: 'agents';
    name: string;
    enabled: boolean;
    config: Record<string, unknown>;
    createdAt: string;
    updatedAt: string;
  };
  capabilities: {
    toolAccess: 'all_enabled';
    skillAccess: 'all_enabled';
    subAgentInvocationEnabled: false;
  };
}

export class SentinelForgeClient {
  private token = '';
  private baseUrl: string;

  constructor(baseUrl: string, private mode: 'bearer' | 'cookie' = 'bearer') {
    this.baseUrl = baseUrl.replace(/\/$/, '');
  }

  setToken(token: string) {
    this.token = token;
  }

  private headers(input?: HeadersInit) {
    const headers = new Headers(input);
    if (this.mode === 'bearer' && this.token) headers.set('Authorization', `Bearer ${this.token}`);
    return headers;
  }

  async request(path: string, options: RequestInit = {}) {
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...options,
      credentials: this.mode === 'cookie' ? 'include' : 'omit',
      headers: this.headers(options.headers),
    });
    const token = response.headers.get('set-auth-token');
    if (token && this.mode === 'bearer') this.token = token;
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      if (response.status === 401) this.token = '';
      throw new ApiError(response.status, body?.error?.code ?? body?.code ?? 'REQUEST_FAILED',
        body?.error?.message ?? body?.message ?? `HTTP ${response.status}`);
    }
    return response;
  }

  async json<T>(path: string, options: RequestInit = {}): Promise<T> {
    const response = await this.request(path, options);
    return response.status === 204 ? undefined as T : response.json();
  }

  post<T>(path: string, body: unknown) {
    return this.json<T>(path, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  }

  getMainAgent() {
    return this.json<MainAgentResult>('/api/v1/agents/main');
  }

  setMainAgent(agentId: string) {
    return this.json<MainAgentResult>('/api/v1/agents/main', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ agentId }),
    });
  }

  async login(email: string, password: string) {
    this.token = '';
    const result = await this.post<{ twoFactorRedirect?: boolean }>('/api/auth/sign-in/email', { email, password });
    if (result.twoFactorRedirect && this.mode === 'bearer') {
      throw new ApiError(409, 'MFA_PROXY_REQUIRED', '该账号需要 MFA，请使用同源 API 代理完成登录');
    }
    if (!result.twoFactorRedirect && this.mode === 'bearer' && !this.token) {
      throw new ApiError(502, 'TOKEN_HEADER_MISSING', '登录响应缺少可读取的 set-auth-token，请检查 CORS 或代理响应头');
    }
    return result;
  }

  async logout() {
    try {
      await this.post('/api/auth/sign-out', {});
    } finally {
      this.token = '';
    }
  }

  async upload(sessionId: string, file: File) {
    const body = new FormData();
    body.append('file', file);
    return this.json<{ id: string; filename: string; size: number }>(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/attachments`, { method: 'POST', body },
    );
  }

  async download(path: string, filename: string) {
    const response = await this.request(path);
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // Save event.id only after handling the event. Reconnect from the last saved ID.
  // The caller owns reconnect timing and authentication recovery.
  async *events(sessionId: string, after: number, signal: AbortSignal): AsyncGenerator<SessionEvent> {
    const path = `/api/v1/sessions/${encodeURIComponent(sessionId)}/events?after=${after}`;
    const response = await this.request(path, {
      headers: { Accept: 'text/event-stream', 'Last-Event-ID': String(after) }, signal,
    });
    if (!response.headers.get('Content-Type')?.includes('text/event-stream') || !response.body) {
      throw new ApiError(502, 'INVALID_STREAM', '响应不是 SSE，请检查后端连接或代理配置');
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        let boundary: RegExpMatchArray | null;
        while ((boundary = /\r?\n\r?\n/.exec(buffer))) {
          const block = buffer.slice(0, boundary.index);
          buffer = buffer.slice(boundary.index! + boundary[0].length);
          const data = block.split(/\r?\n/).filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).replace(/^ /, '')).join('\n');
          if (!data) continue;
          yield JSON.parse(data) as SessionEvent;
        }
      }
    } finally {
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }
}
