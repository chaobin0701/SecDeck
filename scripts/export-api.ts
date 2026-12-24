import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as contracts from '../packages/contracts/src/index.js';
import { rootDirectory } from '../packages/shared/src/config.js';

const origin = process.env.API_DOCS_ORIGIN || 'http://127.0.0.1:3000';
async function documentAt(endpoint: string) {
  const response = await fetch(new URL(endpoint, origin), {
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw new Error(`Cannot export ${endpoint}, HTTP ${response.status}`);
  return response.json();
}
const [business, authentication] = await Promise.all([
  documentAt('/api/openapi.json'),
  documentAt('/api/auth/open-api/generate-schema'),
]);
// Better Auth's admin routes are intentionally blocked by the application's auth handler.
for (const endpoint of Object.keys(authentication.paths)) {
  if (endpoint.startsWith('/admin/')) delete authentication.paths[endpoint];
}
const schemas: Record<string, unknown> = {};
for (const [name, value] of Object.entries(contracts)) {
  if (typeof value === 'object' && value !== null && 'toJSONSchema' in value && typeof value.toJSONSchema === 'function') {
    schemas[name] = value.toJSONSchema({ io: 'input' });
  }
}
const directory = path.join(rootDirectory, 'docs');
await mkdir(directory, { recursive: true });
for (const [filename, value] of Object.entries({
  'openapi.json': business,
  'auth-openapi.json': authentication,
  'api-contracts.json': { generatedAt: new Date().toISOString(), schemas },
})) {
  await writeFile(path.join(directory, filename), JSON.stringify(value, null, 2) + '\n');
}
const rows = ['# SentinelForge 业务接口索引', '',
  '由 `pnpm api:export` 从运行中的 API 生成。请求参数见 OpenAPI 和 `api-contracts.json`，认证与完整示例见 `API-INTEGRATION.md`。', '',
  '| 方法 | 完整路径 | 模块 |', '| --- | --- | --- |'];
let count = 0;
for (const [endpoint, operations] of Object.entries(business.paths).sort(([a], [b]) => a.localeCompare(b))) {
  for (const [method, operation] of Object.entries(operations as Record<string, { tags?: string[] }>)) {
    if (!['get', 'post', 'put', 'patch', 'delete', 'head'].includes(method)) continue;
    rows.push(`| ${method.toUpperCase()} | \`${endpoint}\` | ${operation.tags?.join('、') ?? ''} |`);
    count++;
  }
}
await writeFile(path.join(directory, 'API-ENDPOINTS.md'), rows.join('\n') + '\n');
console.log(`Exported ${count} business operations, authentication OpenAPI and ${Object.keys(schemas).length} input schemas to docs/`);
