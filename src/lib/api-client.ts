// Browser client for the SentinelForge API using first-party cookie authentication.
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public requestId?: string
  ) {
    super(message);
    this.name = 'ApiError';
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

const LEGACY_STORAGE_KEYS = [
  'sentinelforge_api_origin_v2',
  'sentinelforge_auth_mode_v2',
  'sentinelforge_bearer_token_v1',
] as const;

function clearLegacyConnectionStorage() {
  try {
    for (const key of LEGACY_STORAGE_KEYS) {
      localStorage.removeItem(key);
    }
  } catch {
    // Storage can be unavailable in privacy-restricted browser contexts.
  }
}

export class SentinelForgeClient {
  private unauthorizedListeners = new Set<() => void>();

  constructor() {
    clearLegacyConnectionStorage();
  }

  onUnauthorized(listener: () => void): () => void {
    this.unauthorizedListeners.add(listener);
    return () => {
      this.unauthorizedListeners.delete(listener);
    };
  }

  private notifyUnauthorized() {
    this.unauthorizedListeners.forEach((fn) => {
      try {
        fn();
      } catch {
        // ignore listener errors
      }
    });
  }

  private buildUrl(path: string): string {
    return path.startsWith('/') ? path : `/${path}`;
  }

  async request(
    path: string,
    options: RequestInit & { skipUnauthorizedCallback?: boolean } = {}
  ): Promise<Response> {
    const { skipUnauthorizedCallback, ...fetchOptions } = options;
    let response: Response;
    try {
      response = await fetch(this.buildUrl(path), {
        ...fetchOptions,
        credentials: 'include',
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : '网络连接失败，请检查本地服务状态';
      throw new ApiError(0, 'NETWORK_ERROR', msg);
    }

    if (!response.ok) {
      const body = await response.json().catch(() => null);
      if (response.status === 401) {
        if (!skipUnauthorizedCallback) {
          this.notifyUnauthorized();
        }
      }
      const extractedMessage =
        (typeof body?.error === 'string' ? body.error : body?.error?.message) ??
        body?.message ??
        body?.reason ??
        body?.detail ??
        `HTTP ${response.status}`;
      throw new ApiError(
        response.status,
        (typeof body?.error === 'object' ? body?.error?.code : undefined) ??
          body?.code ??
          'REQUEST_FAILED',
        extractedMessage,
        typeof body?.error === 'object' ? body?.error?.requestId : undefined
      );
    }
    return response;
  }

  async json<T>(
    path: string,
    options: RequestInit & { skipUnauthorizedCallback?: boolean } = {}
  ): Promise<T> {
    const response = await this.request(path, options);
    if (response.status === 204) return undefined as T;
    const text = await response.text();
    if (!text) return undefined as T;
    return JSON.parse(text) as T;
  }

  get<T>(path: string, skipUnauthorizedCallback = false) {
    return this.json<T>(path, { method: 'GET', skipUnauthorizedCallback });
  }

  post<T>(path: string, body?: unknown, skipUnauthorizedCallback = false) {
    return this.json<T>(path, {
      method: 'POST',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      skipUnauthorizedCallback,
    });
  }

  put<T>(path: string, body?: unknown) {
    return this.json<T>(path, {
      method: 'PUT',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  patch<T>(path: string, body?: unknown) {
    return this.json<T>(path, {
      method: 'PATCH',
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  delete<T = void>(path: string) {
    return this.json<T>(path, { method: 'DELETE' });
  }

  async login(identifier: string, password: string) {
    return this.post<{ twoFactorRedirect?: boolean; user?: unknown }>(
      '/api/auth/sign-in/identifier',
      { identifier, password },
      true
    );
  }

  async verifyTotp(code: string, trustDevice = false) {
    return this.post<{ token?: string }>(
      '/api/auth/two-factor/verify-totp',
      { code, trustDevice },
      true
    );
  }

  async verifyBackupCode(code: string) {
    return this.post<{ token?: string }>(
      '/api/auth/two-factor/verify-backup-code',
      { code },
      true
    );
  }

  async logout() {
    await this.post('/api/auth/sign-out', {}, true);
  }

  async upload<T = {
    id: string;
    conversationId: string;
    filename: string;
    contentType: string;
    size: number;
    sha256?: string;
    createdBy: string;
    createdAt: string;
    runId: string | null;
    toolCallId: string | null;
  }>(sessionId: string, file: File): Promise<T> {
    const body = new FormData();
    body.append('file', file);
    return this.json<T>(`/api/v1/sessions/${encodeURIComponent(sessionId)}/attachments`, {
      method: 'POST',
      body,
    });
  }

  async uploadProjectFile<T = {
    id: string;
    projectId: string;
    filename: string;
    contentType: string;
    size: number;
    sha256?: string;
    note?: string;
    createdBy: string;
    createdAt: string;
  }>(projectId: string, file: File, note?: string): Promise<T> {
    const body = new FormData();
    if (note && note.trim()) {
      body.append('note', note.trim());
    }
    body.append('file', file);
    return this.json<T>(`/api/v1/projects/${encodeURIComponent(projectId)}/files`, {
      method: 'POST',
      body,
    });
  }

  async uploadReportTemplate<T = unknown>(
    file: File,
    title: string,
    description: string,
    optimize = false,
    modelSelection?: { providerId?: string; modelId?: string }
  ): Promise<T> {
    const body = new FormData();
    if (title.trim()) body.append('title', title.trim());
    if (description.trim()) body.append('description', description.trim());
    if (optimize) body.append('optimize', 'true');
    if (modelSelection?.providerId) body.append('providerId', modelSelection.providerId);
    if (modelSelection?.modelId) body.append('modelId', modelSelection.modelId);
    body.append('file', file);
    return this.json<T>('/api/v1/report-templates', {
      method: 'POST',
      body,
    });
  }

  async download(path: string, fallbackFilename: string, init?: RequestInit) {
    const response = await this.request(path, init);
    const disposition = response.headers.get('Content-Disposition') || '';
    let filename = fallbackFilename;
    const utfMatch = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    const asciiMatch = disposition.match(/filename="?([^";]+)"?/i);
    if (utfMatch?.[1]) {
      try {
        filename = decodeURIComponent(utfMatch[1]);
      } catch {
        filename = utfMatch[1];
      }
    } else if (asciiMatch?.[1]) {
      filename = asciiMatch[1];
    }
    const blob = await response.blob();
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async downloadPost(path: string, body: unknown, fallbackFilename: string) {
    return this.download(path, fallbackFilename, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  }

  // Save event.id only after handling the event. Reconnect from the last saved ID.
  async *events(sessionId: string, after: number, signal: AbortSignal): AsyncGenerator<SessionEvent> {
    const path = `/api/v1/sessions/${encodeURIComponent(sessionId)}/events?after=${after}`;
    const response = await this.request(path, {
      headers: {
        Accept: 'text/event-stream',
        'Last-Event-ID': String(after),
      },
      signal,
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
          const data = block
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).replace(/^ /, ''))
            .join('\n');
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

export const apiClient = new SentinelForgeClient();
