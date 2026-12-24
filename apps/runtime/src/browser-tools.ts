import { defineTool, type ToolRegistration } from '@earendil-works/pi-durable';
import type { BrowserSessionManager } from './browser-manager.js';

export function createBrowserTools(
  manager: BrowserSessionManager,
  sessionId: string,
  cwd: string,
): ToolRegistration[] {
  return [
    defineTool({
      name: 'browser_navigate',
      description:
        '在长驻无头浏览器中打开目标 URL（保持 Cookie/登录态），返回页面标题、最终地址、带 [ref=eN] 编号的交互元素快照与控制台错误。支持通过 context 切换多账号隔离上下文。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '要访问的完整 http(s) URL。' },
          context: {
            type: 'string',
            description: '可选上下文名称（如 default、admin、userA），用于多账号越权测试隔离。',
          },
          waitUntil: {
            type: 'string',
            enum: ['load', 'domcontentloaded', 'networkidle'],
            description: '页面等待策略，默认 domcontentloaded。',
          },
          timeoutMs: { type: 'number', description: '导航超时毫秒数（1000-60000）。' },
        },
        required: ['url'],
        additionalProperties: false,
      },
      replay: 'unsafe',
      execute: async (rawArgs) => {
        const args = rawArgs as {
          url: string;
          context?: string;
          waitUntil?: 'load' | 'domcontentloaded' | 'networkidle';
          timeoutMs?: number;
        };
        const res = await manager.navigate(sessionId, args);
        return {
          output: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          isError: false,
        };
      },
    }),
    defineTool({
      name: 'browser_interact',
      description:
        '在浏览器页面中执行交互（click/fill/select/press/scroll/hover/wait/eval），优先使用快照返回的 ref（如 e1），返回操作后的最新页面快照。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['click', 'fill', 'select', 'press', 'scroll', 'hover', 'wait', 'eval'],
          },
          context: { type: 'string', description: '可选上下文名称，默认 default。' },
          ref: { type: 'string', description: '来自快照的元素编号（如 e3）。' },
          selector: { type: 'string', description: '备用 CSS 选择器。' },
          value: { type: 'string', description: 'fill/select/press 的值，或 scroll 像素/wait 毫秒数。' },
          script: { type: 'string', description: 'action=eval 时在页面上下文执行的 JS 表达式。' },
          timeoutMs: { type: 'number', description: '操作超时毫秒数（1000-45000）。' },
        },
        required: ['action'],
        additionalProperties: false,
      },
      replay: 'unsafe',
      execute: async (rawArgs) => {
        const args = rawArgs as {
          action: 'click' | 'fill' | 'select' | 'press' | 'scroll' | 'hover' | 'wait' | 'eval';
          context?: string;
          ref?: string;
          selector?: string;
          value?: string;
          script?: string;
          timeoutMs?: number;
        };
        const res = await manager.interact(sessionId, args);
        return {
          output: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          isError: false,
        };
      },
    }),
    defineTool({
      name: 'browser_network',
      description:
        '查询当前浏览器上下文捕获的 XHR/Fetch/Document 网络请求与响应，支持按 URL、Method、资源类型过滤，并可导出到 output/ 或 .tmp/ 文件供后续分析。',
      parameters: {
        type: 'object',
        properties: {
          context: { type: 'string', description: '可选上下文名称，默认 default。' },
          urlContains: { type: 'string', description: '按 URL 子串过滤。' },
          method: { type: 'string', description: '按 HTTP 方法过滤（GET/POST 等）。' },
          resourceType: { type: 'string', description: '按资源类型过滤（xhr/fetch/document 等）。' },
          includeBody: { type: 'boolean', description: '是否包含请求体与响应预览，默认 false。' },
          limit: { type: 'number', description: '最多返回条数（1-200），默认 40。' },
          clear: { type: 'boolean', description: '查询后是否清空当前捕获缓冲区。' },
          exportPath: {
            type: 'string',
            description: '可选，将匹配请求保存为 JSON 文件（需位于 output/ 或 .tmp/ 下）。',
          },
        },
        additionalProperties: false,
      },
      replay: 'safe',
      execute: async (rawArgs) => {
        const args = rawArgs as {
          context?: string;
          urlContains?: string;
          method?: string;
          resourceType?: string;
          includeBody?: boolean;
          limit?: number;
          clear?: boolean;
          exportPath?: string;
        };
        const res = await manager.getNetwork(sessionId, cwd, args);
        return {
          output: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          isError: false,
        };
      },
    }),
    defineTool({
      name: 'browser_auth_state',
      description:
        '导出或注入浏览器认证态（Cookie / localStorage / 捕获的 Authorization Header）。导出时完整凭据写入工作区 .tmp/ 文件供 curl/httpx/python3 复用，对话回执自动脱敏。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['export', 'inject'] },
          context: { type: 'string', description: '可选上下文名称，默认 default。' },
          savePath: {
            type: 'string',
            description: 'export 时的保存路径（默认 .tmp/browser-auth-<context>.json）。',
          },
          cookies: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                name: { type: 'string' },
                value: { type: 'string' },
                domain: { type: 'string' },
                path: { type: 'string' },
                url: { type: 'string' },
                httpOnly: { type: 'boolean' },
                secure: { type: 'boolean' },
              },
              required: ['name', 'value'],
              additionalProperties: false,
            },
          },
          localStorage: {
            type: 'object',
            additionalProperties: { type: 'string' },
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
      replay: 'unsafe',
      execute: async (rawArgs) => {
        const args = rawArgs as {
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
        };
        const res = await manager.authState(sessionId, cwd, args);
        return {
          output: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          isError: false,
        };
      },
    }),
    defineTool({
      name: 'browser_screenshot',
      description:
        '对当前浏览器页面或指定元素截图，自动保存到 output/（进入产物归档）并返回图像供视觉检查。',
      parameters: {
        type: 'object',
        properties: {
          context: { type: 'string', description: '可选上下文名称，默认 default。' },
          fullPage: { type: 'boolean', description: '是否截取完整长页，默认 false。' },
          ref: { type: 'string', description: '可选，截取指定 ref 元素。' },
          selector: { type: 'string', description: '可选，截取指定 CSS 选择器元素。' },
          filename: { type: 'string', description: '可选，输出文件名（自动写入 output/）。' },
        },
        additionalProperties: false,
      },
      replay: 'safe',
      execute: async (rawArgs) => {
        const args = rawArgs as {
          context?: string;
          fullPage?: boolean;
          ref?: string;
          selector?: string;
          filename?: string;
        };
        const res = await manager.screenshot(sessionId, cwd, args);
        return {
          output: [
            {
              type: 'text',
              text: JSON.stringify(
                { context: res.context, url: res.url, path: res.path, bytes: res.bytes },
                null,
                2,
              ),
            },
            {
              type: 'image',
              data: res.base64,
              mimeType: 'image/png',
            },
          ],
          isError: false,
        };
      },
    }),
    defineTool({
      name: 'browser_close',
      description: '关闭当前会话指定的浏览器上下文（或全部上下文）以释放内存或重置登录状态。',
      parameters: {
        type: 'object',
        properties: {
          context: { type: 'string', description: '可选上下文名称；不传则关闭当前会话全部上下文。' },
        },
        additionalProperties: false,
      },
      replay: 'safe',
      execute: async (rawArgs) => {
        const args = rawArgs as { context?: string };
        const res = await manager.closeContext(sessionId, args.context);
        return {
          output: [{ type: 'text', text: JSON.stringify(res, null, 2) }],
          isError: false,
        };
      },
    }),
  ];
}
