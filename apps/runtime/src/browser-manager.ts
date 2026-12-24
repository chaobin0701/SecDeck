import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export interface CapturedNetworkEntry {
  id: number;
  timestamp: string;
  method: string;
  url: string;
  resourceType: string;
  requestHeaders: Record<string, string>;
  postData?: string;
  status?: number;
  responseHeaders?: Record<string, string>;
  responsePreview?: string;
}

export interface CapturedConsoleEntry {
  timestamp: string;
  type: string;
  text: string;
}

interface PlaywrightBrowserLike {
  newContext(options?: Record<string, unknown>): Promise<PlaywrightContextLike>;
  close(): Promise<void>;
  isConnected?: () => boolean;
}

interface PlaywrightContextLike {
  newPage(): Promise<PlaywrightPageLike>;
  cookies(urls?: string | string[]): Promise<Array<Record<string, unknown>>>;
  addCookies(cookies: Array<Record<string, unknown>>): Promise<void>;
  close(): Promise<void>;
}

interface PlaywrightPageLike {
  goto(url: string, options?: Record<string, unknown>): Promise<{ status(): number } | null>;
  url(): string;
  title(): Promise<string>;
  evaluate<T = unknown>(fn: unknown, arg?: unknown): Promise<T>;
  locator(selector: string): {
    first(): {
      click(options?: Record<string, unknown>): Promise<void>;
      fill(value: string, options?: Record<string, unknown>): Promise<void>;
      selectOption(value: string, options?: Record<string, unknown>): Promise<unknown>;
      hover(options?: Record<string, unknown>): Promise<void>;
      screenshot(options?: Record<string, unknown>): Promise<Buffer>;
    };
  };
  keyboard: { press(key: string): Promise<void> };
  mouse: { wheel(dx: number, dy: number): Promise<void> };
  waitForTimeout(ms: number): Promise<void>;
  screenshot(options?: Record<string, unknown>): Promise<Buffer>;
  on(event: string, listener: (...args: any[]) => void): void;
  isClosed(): boolean;
}

interface ManagedContext {
  key: string;
  sessionId: string;
  contextName: string;
  context: PlaywrightContextLike;
  page: PlaywrightPageLike;
  network: CapturedNetworkEntry[];
  consoleLogs: CapturedConsoleEntry[];
  nextRequestId: number;
  lastUsedAt: number;
}

const MAX_NETWORK_ENTRIES = 200;
const MAX_CONSOLE_ENTRIES = 100;
const MAX_BODY_CHARS = 4000;
const IDLE_TTL_MS = 10 * 60 * 1000;

function loadPlaywrightModule(): { chromium: { launch(options?: Record<string, unknown>): Promise<PlaywrightBrowserLike> } } {
  const req = createRequire(import.meta.url);
  const candidates = [
    'playwright',
    'playwright-core',
    '@playwright/test',
    ...(process.env.NODE_PATH
      ? process.env.NODE_PATH.split(path.delimiter)
          .filter(Boolean)
          .map((dir) => path.join(dir, 'playwright'))
      : []),
    '/opt/sentinelforge/npm-global/lib/node_modules/playwright',
  ];
  for (const candidate of candidates) {
    try {
      const mod = req(candidate);
      if (mod?.chromium?.launch) return mod;
    } catch {
      // Try next candidate
    }
  }
  throw new Error(
    '宿主机未检测到 playwright 模块。请确认已安装 playwright 与 Chromium，并正确配置 NODE_PATH / PLAYWRIGHT_BROWSERS_PATH。',
  );
}

function maskSecretHeader(name: string, value: string): string {
  if (/^(authorization|cookie|set-cookie|x-api-key|x-auth-token)$/i.test(name)) {
    if (value.length <= 16) return '***';
    return `${value.slice(0, 10)}...${value.slice(-4)}`;
  }
  return value;
}

export class BrowserSessionManager {
  private browser: PlaywrightBrowserLike | null = null;
  private launching: Promise<PlaywrightBrowserLike> | null = null;
  private readonly contexts = new Map<string, ManagedContext>();
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.cleanupTimer = setInterval(() => {
      void this.reapIdleContexts();
    }, 60_000);
    this.cleanupTimer.unref();
  }

  private async ensureBrowser(): Promise<PlaywrightBrowserLike> {
    if (this.browser && (this.browser.isConnected?.() ?? true)) {
      return this.browser;
    }
    if (!this.launching) {
      this.launching = (async () => {
        const pw = loadPlaywrightModule();
        const baseOptions = {
          headless: true,
          args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
        };
        const launchAttempts: Array<Record<string, unknown>> = [
          ...(process.env.CHROME_PATH
            ? [{ ...baseOptions, executablePath: process.env.CHROME_PATH }]
            : []),
          baseOptions,
          { ...baseOptions, channel: 'chrome' },
          { ...baseOptions, channel: 'msedge' },
        ];
        let browser: PlaywrightBrowserLike | null = null;
        let lastErr: unknown = null;
        for (const opts of launchAttempts) {
          try {
            browser = await pw.chromium.launch(opts);
            break;
          } catch (err) {
            lastErr = err;
          }
        }
        if (!browser) {
          throw new Error(
            `无法启动无头浏览器（已尝试 Playwright Chromium 与本机 Chrome/Edge）。请运行 pnpm exec playwright install chromium 或安装 Chrome。原始错误：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`,
          );
        }
        this.browser = browser;
        return browser;
      })().finally(() => {
        this.launching = null;
      });
    }
    return this.launching;
  }

  private contextKey(sessionId: string, contextName = 'default') {
    const safeName = contextName.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40) || 'default';
    return { key: `${sessionId}:${safeName}`, contextName: safeName };
  }

  async getOrCreate(sessionId: string, rawContextName = 'default'): Promise<ManagedContext> {
    const { key, contextName } = this.contextKey(sessionId, rawContextName);
    const existing = this.contexts.get(key);
    if (existing && !existing.page.isClosed()) {
      existing.lastUsedAt = Date.now();
      return existing;
    }
    if (existing) {
      this.contexts.delete(key);
      await existing.context.close().catch(() => undefined);
    }

    const browser = await this.ensureBrowser();
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      viewport: { width: 1366, height: 860 },
    });
    const page = await context.newPage();

    const managed: ManagedContext = {
      key,
      sessionId,
      contextName,
      context,
      page,
      network: [],
      consoleLogs: [],
      nextRequestId: 1,
      lastUsedAt: Date.now(),
    };

    const requestMap = new WeakMap<object, CapturedNetworkEntry>();

    page.on('request', (req: any) => {
      try {
        const entry: CapturedNetworkEntry = {
          id: managed.nextRequestId++,
          timestamp: new Date().toISOString(),
          method: String(req.method?.() ?? 'GET'),
          url: String(req.url?.() ?? ''),
          resourceType: String(req.resourceType?.() ?? 'other'),
          requestHeaders: (req.headers?.() ?? {}) as Record<string, string>,
          ...(req.postData?.()
            ? { postData: String(req.postData()).slice(0, MAX_BODY_CHARS) }
            : {}),
        };
        requestMap.set(req, entry);
        managed.network.push(entry);
        if (managed.network.length > MAX_NETWORK_ENTRIES) {
          managed.network.splice(0, managed.network.length - MAX_NETWORK_ENTRIES);
        }
      } catch {
        // Ignore capture errors
      }
    });

    page.on('response', async (res: any) => {
      try {
        const req = res.request?.();
        const entry = req ? requestMap.get(req) : undefined;
        if (!entry) return;
        entry.status = Number(res.status?.() ?? 0);
        entry.responseHeaders = (res.headers?.() ?? {}) as Record<string, string>;
        const contentType = String(entry.responseHeaders['content-type'] ?? '');
        if (/json|text|javascript|xml|html|urlencoded/i.test(contentType)) {
          const text = await res.text?.().catch(() => '');
          if (text) entry.responsePreview = String(text).slice(0, MAX_BODY_CHARS);
        }
      } catch {
        // Ignore response body errors (e.g. redirects, aborted requests)
      }
    });

    page.on('console', (msg: any) => {
      managed.consoleLogs.push({
        timestamp: new Date().toISOString(),
        type: String(msg.type?.() ?? 'log'),
        text: String(msg.text?.() ?? '').slice(0, 1000),
      });
      if (managed.consoleLogs.length > MAX_CONSOLE_ENTRIES) {
        managed.consoleLogs.splice(0, managed.consoleLogs.length - MAX_CONSOLE_ENTRIES);
      }
    });

    page.on('pageerror', (err: any) => {
      managed.consoleLogs.push({
        timestamp: new Date().toISOString(),
        type: 'pageerror',
        text: String(err?.message ?? err).slice(0, 1000),
      });
    });

    this.contexts.set(key, managed);
    return managed;
  }

  async captureSnapshot(managed: ManagedContext) {
    managed.lastUsedAt = Date.now();
    const title = await managed.page.title().catch(() => '');
    const url = managed.page.url();
    const snapshot = await managed.page
      .evaluate<{
        headings: string[];
        elements: Array<{
          ref: string;
          tag: string;
          type?: string;
          name?: string;
          text: string;
          href?: string;
          placeholder?: string;
          value?: string;
        }>;
        textExcerpt: string;
      }>(() => {
        const selector =
          'a[href], button, input, textarea, select, [role="button"], [role="link"], [role="textbox"], [role="menuitem"], [role="tab"], [onclick]';
        const nodes = Array.from(document.querySelectorAll(selector));
        const elements: Array<{
          ref: string;
          tag: string;
          type?: string;
          name?: string;
          text: string;
          href?: string;
          placeholder?: string;
          value?: string;
        }> = [];
        let idx = 1;
        for (const el of nodes) {
          if (idx > 80) break;
          const htmlEl = el as HTMLElement;
          const rect = htmlEl.getBoundingClientRect();
          const style = window.getComputedStyle(htmlEl);
          if (
            style.display === 'none' ||
            style.visibility === 'hidden' ||
            (rect.width === 0 && rect.height === 0)
          ) {
            continue;
          }
          const ref = `e${idx++}`;
          htmlEl.setAttribute('data-sf-ref', ref);
          const tag = htmlEl.tagName.toLowerCase();
          const inputEl = htmlEl as HTMLInputElement;
          const text = (htmlEl.innerText || htmlEl.getAttribute('aria-label') || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 120);
          elements.push({
            ref,
            tag,
            ...(inputEl.type ? { type: inputEl.type } : {}),
            ...(inputEl.name ? { name: inputEl.name } : {}),
            text,
            ...(tag === 'a' && htmlEl.getAttribute('href')
              ? { href: htmlEl.getAttribute('href')!.slice(0, 200) }
              : {}),
            ...(inputEl.placeholder ? { placeholder: inputEl.placeholder.slice(0, 80) } : {}),
            ...(tag === 'input' && inputEl.type !== 'password' && inputEl.value
              ? { value: String(inputEl.value).slice(0, 80) }
              : {}),
          });
        }
        const headings = Array.from(document.querySelectorAll('h1, h2, h3'))
          .map((h) => (h.textContent || '').replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .slice(0, 15);
        const textExcerpt = (document.body?.innerText || '')
          .replace(/\n{3,}/g, '\n\n')
          .trim()
          .slice(0, 2500);
        return { headings, elements, textExcerpt };
      })
      .catch(() => ({ headings: [], elements: [], textExcerpt: '' }));

    const recentErrors = managed.consoleLogs
      .filter((entry) => entry.type === 'error' || entry.type === 'pageerror')
      .slice(-8);

    return {
      context: managed.contextName,
      url,
      title,
      headings: snapshot.headings,
      interactiveElements: snapshot.elements,
      textExcerpt: snapshot.textExcerpt,
      recentErrors,
      capturedNetworkCount: managed.network.length,
    };
  }

  async navigate(
    sessionId: string,
    args: {
      url: string;
      context?: string;
      waitUntil?: 'load' | 'domcontentloaded' | 'networkidle';
      timeoutMs?: number;
    },
  ) {
    const managed = await this.getOrCreate(sessionId, args.context);
    const response = await managed.page.goto(args.url, {
      waitUntil: args.waitUntil ?? 'domcontentloaded',
      timeout: Math.min(Math.max(args.timeoutMs ?? 25000, 1000), 60000),
    });
    const snapshot = await this.captureSnapshot(managed);
    return {
      status: response?.status() ?? null,
      ...snapshot,
    };
  }

  async interact(
    sessionId: string,
    args: {
      action: 'click' | 'fill' | 'select' | 'press' | 'scroll' | 'hover' | 'wait' | 'eval';
      context?: string;
      ref?: string;
      selector?: string;
      value?: string;
      script?: string;
      timeoutMs?: number;
    },
  ) {
    const managed = await this.getOrCreate(sessionId, args.context);
    const timeout = Math.min(Math.max(args.timeoutMs ?? 15000, 1000), 45000);
    const targetSelector = args.ref ? `[data-sf-ref="${args.ref}"]` : args.selector;

    let evalResult: unknown;
    switch (args.action) {
      case 'click': {
        if (!targetSelector) throw new Error('click 操作需要提供 ref 或 selector');
        await managed.page.locator(targetSelector).first().click({ timeout });
        break;
      }
      case 'fill': {
        if (!targetSelector) throw new Error('fill 操作需要提供 ref 或 selector');
        await managed.page.locator(targetSelector).first().fill(args.value ?? '', { timeout });
        break;
      }
      case 'select': {
        if (!targetSelector) throw new Error('select 操作需要提供 ref 或 selector');
        await managed.page.locator(targetSelector).first().selectOption(args.value ?? '', { timeout });
        break;
      }
      case 'hover': {
        if (!targetSelector) throw new Error('hover 操作需要提供 ref 或 selector');
        await managed.page.locator(targetSelector).first().hover({ timeout });
        break;
      }
      case 'press': {
        await managed.page.keyboard.press(args.value || 'Enter');
        break;
      }
      case 'scroll': {
        const delta = Number(args.value ?? 600);
        await managed.page.mouse.wheel(0, Number.isFinite(delta) ? delta : 600);
        break;
      }
      case 'wait': {
        const ms = Math.min(Math.max(Number(args.value ?? 1000), 100), 10000);
        await managed.page.waitForTimeout(ms);
        break;
      }
      case 'eval': {
        if (!args.script) throw new Error('eval 操作需要提供 script');
        evalResult = await managed.page.evaluate(
          (code: string) => {
            // eslint-disable-next-line no-new-func
            const fn = new Function(`return (${code})`);
            return fn();
          },
          args.script,
        );
        break;
      }
    }

    await managed.page.waitForTimeout(300);
    const snapshot = await this.captureSnapshot(managed);
    return {
      action: args.action,
      ...(evalResult !== undefined ? { evalResult } : {}),
      ...snapshot,
    };
  }

  async getNetwork(
    sessionId: string,
    cwd: string,
    args: {
      context?: string;
      urlContains?: string;
      method?: string;
      resourceType?: string;
      includeBody?: boolean;
      limit?: number;
      clear?: boolean;
      exportPath?: string;
    },
  ) {
    const managed = await this.getOrCreate(sessionId, args.context);
    managed.lastUsedAt = Date.now();
    let entries = [...managed.network];
    if (args.urlContains) {
      const needle = args.urlContains.toLowerCase();
      entries = entries.filter((item) => item.url.toLowerCase().includes(needle));
    }
    if (args.method) {
      const method = args.method.toUpperCase();
      entries = entries.filter((item) => item.method.toUpperCase() === method);
    }
    if (args.resourceType) {
      const rt = args.resourceType.toLowerCase();
      entries = entries.filter((item) => item.resourceType.toLowerCase() === rt);
    }
    const limit = Math.min(Math.max(args.limit ?? 40, 1), 200);
    const sliced = entries.slice(-limit);

    let exportedFile: string | undefined;
    if (args.exportPath) {
      const normalized = args.exportPath.replace(/^\/+/, '');
      if (!/^(output|\.tmp)\//.test(normalized) || normalized.includes('..')) {
        throw new Error('exportPath 必须位于 output/ 或 .tmp/ 目录下');
      }
      const absPath = path.resolve(cwd, normalized);
      await mkdir(path.dirname(absPath), { recursive: true });
      await writeFile(absPath, JSON.stringify(sliced, null, 2), 'utf8');
      exportedFile = normalized;
    }

    if (args.clear) {
      managed.network.length = 0;
    }

    return {
      context: managed.contextName,
      totalMatched: entries.length,
      returned: sliced.length,
      ...(exportedFile ? { exportedFile } : {}),
      requests: sliced.map((item) => ({
        id: item.id,
        timestamp: item.timestamp,
        method: item.method,
        url: item.url,
        resourceType: item.resourceType,
        status: item.status ?? null,
        requestHeaders: Object.fromEntries(
          Object.entries(item.requestHeaders).map(([k, v]) => [k, maskSecretHeader(k, v)]),
        ),
        ...(args.includeBody
          ? {
              postData: item.postData ?? null,
              responsePreview: item.responsePreview ?? null,
            }
          : {}),
      })),
    };
  }

  async authState(
    sessionId: string,
    cwd: string,
    args: {
      action: 'export' | 'inject';
      context?: string;
      savePath?: string;
      cookies?: Array<{
        name: string;
        value: string;
        domain?: string;
        path?: string;
        url?: string;
        httpOnly?: boolean;
        secure?: boolean;
      }>;
      localStorage?: Record<string, string>;
    },
  ) {
    const managed = await this.getOrCreate(sessionId, args.context);
    managed.lastUsedAt = Date.now();

    if (args.action === 'inject') {
      if (args.cookies && args.cookies.length > 0) {
        const currentUrl = managed.page.url();
        await managed.context.addCookies(
          args.cookies.map((cookie) => ({
            ...cookie,
            ...(!cookie.domain && !cookie.url && /^https?:\/\//.test(currentUrl)
              ? { url: currentUrl }
              : {}),
          })),
        );
      }
      if (args.localStorage && Object.keys(args.localStorage).length > 0) {
        await managed.page.evaluate((items: Record<string, string>) => {
          for (const [k, v] of Object.entries(items)) {
            window.localStorage.setItem(k, v);
          }
        }, args.localStorage);
      }
      return {
        context: managed.contextName,
        injectedCookies: args.cookies?.length ?? 0,
        injectedLocalStorageKeys: Object.keys(args.localStorage ?? {}),
      };
    }

    const cookies = await managed.context.cookies();
    const storage = await managed.page
      .evaluate<{
        localStorage: Record<string, string>;
        sessionStorage: Record<string, string>;
      }>(() => {
        const ls: Record<string, string> = {};
        const ss: Record<string, string> = {};
        for (let i = 0; i < window.localStorage.length; i++) {
          const k = window.localStorage.key(i);
          if (k) ls[k] = window.localStorage.getItem(k) ?? '';
        }
        for (let i = 0; i < window.sessionStorage.length; i++) {
          const k = window.sessionStorage.key(i);
          if (k) ss[k] = window.sessionStorage.getItem(k) ?? '';
        }
        return { localStorage: ls, sessionStorage: ss };
      })
      .catch(() => ({ localStorage: {}, sessionStorage: {} }));

    const authHeaders = new Map<string, string>();
    for (const req of managed.network) {
      for (const [k, v] of Object.entries(req.requestHeaders)) {
        if (/^(authorization|x-api-key|x-auth-token|x-csrf-token)$/i.test(k) && v) {
          authHeaders.set(k.toLowerCase(), v);
        }
      }
    }

    const relativePath = (args.savePath || `.tmp/browser-auth-${managed.contextName}.json`).replace(
      /^\/+/,
      '',
    );
    if (!/^(output|\.tmp)\//.test(relativePath) || relativePath.includes('..')) {
      throw new Error('savePath 必须位于 .tmp/ 或 output/ 目录下');
    }
    const absPath = path.resolve(cwd, relativePath);
    await mkdir(path.dirname(absPath), { recursive: true });
    const fullState = {
      exportedAt: new Date().toISOString(),
      context: managed.contextName,
      url: managed.page.url(),
      cookieHeader: cookies.map((c) => `${c.name}=${c.value}`).join('; '),
      cookies,
      headers: Object.fromEntries(authHeaders.entries()),
      ...storage,
    };
    await writeFile(absPath, JSON.stringify(fullState, null, 2), 'utf8');

    return {
      context: managed.contextName,
      savedPath: relativePath,
      cookieCount: cookies.length,
      cookieNames: cookies.map((c) => String(c.name)),
      capturedAuthHeaderNames: [...authHeaders.keys()],
      localStorageKeys: Object.keys(storage.localStorage),
      sessionStorageKeys: Object.keys(storage.sessionStorage),
      note: '完整凭据已写入工作区文件（可供 curl/httpx/python3 复用），对话回执已自动脱敏。',
    };
  }

  async screenshot(
    sessionId: string,
    cwd: string,
    args: {
      context?: string;
      fullPage?: boolean;
      ref?: string;
      selector?: string;
      filename?: string;
    },
  ) {
    const managed = await this.getOrCreate(sessionId, args.context);
    managed.lastUsedAt = Date.now();
    const targetSelector = args.ref ? `[data-sf-ref="${args.ref}"]` : args.selector;
    const buffer = targetSelector
      ? await managed.page.locator(targetSelector).first().screenshot({ type: 'png' })
      : await managed.page.screenshot({ type: 'png', fullPage: Boolean(args.fullPage) });

    const safeFile =
      (args.filename || `browser-${managed.contextName}-${Date.now()}.png`)
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .replace(/^\.+/, '') || `browser-${Date.now()}.png`;
    const finalName = safeFile.endsWith('.png') ? safeFile : `${safeFile}.png`;
    const relativePath = `output/${finalName}`;
    const absPath = path.resolve(cwd, relativePath);
    await mkdir(path.dirname(absPath), { recursive: true });
    await writeFile(absPath, buffer);

    return {
      context: managed.contextName,
      url: managed.page.url(),
      path: relativePath,
      bytes: buffer.length,
      base64: buffer.toString('base64'),
    };
  }

  async closeContext(sessionId: string, contextName?: string) {
    const closed: string[] = [];
    for (const [key, managed] of [...this.contexts.entries()]) {
      if (managed.sessionId !== sessionId) continue;
      if (contextName && managed.contextName !== contextName) continue;
      this.contexts.delete(key);
      await managed.context.close().catch(() => undefined);
      closed.push(managed.contextName);
    }
    if (this.contexts.size === 0 && this.browser) {
      await this.browser.close().catch(() => undefined);
      this.browser = null;
    }
    return { closedContexts: closed };
  }

  private async reapIdleContexts() {
    const now = Date.now();
    for (const [key, managed] of [...this.contexts.entries()]) {
      if (now - managed.lastUsedAt > IDLE_TTL_MS) {
        this.contexts.delete(key);
        await managed.context.close().catch(() => undefined);
      }
    }
    if (this.contexts.size === 0 && this.browser) {
      await this.browser.close().catch(() => undefined);
      this.browser = null;
    }
  }

  async closeAll() {
    if (this.cleanupTimer) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
    for (const [key, managed] of [...this.contexts.entries()]) {
      this.contexts.delete(key);
      await managed.context.close().catch(() => undefined);
    }
    if (this.browser) {
      await this.browser.close().catch(() => undefined);
      this.browser = null;
    }
  }
}
