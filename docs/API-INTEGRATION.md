# SentinelForge PRO 本地 API 接入

前端和后端在同一仓库中开发，通过 HTTP API 和 SSE 交换业务数据与运行事件。

## 1. 本地地址

| 用途 | 地址 |
| --- | --- |
| 开发前端 | `http://localhost:5173` |
| API 与生产构建前端 | `http://localhost:3000` |
| 业务 API | `/api/v1` |
| 认证 API | `/api/auth` |
| Swagger UI | `http://localhost:3000/api/docs` |
| 业务 OpenAPI | `/api/openapi.json` |
| 认证 OpenAPI | `/api/auth/open-api/generate-schema` |
| 健康检查 | `/health/live`、`/health/ready` |

在根目录执行 `pnpm dev` 启动 Web、API、Runtime。运行 `pnpm api:export` 更新业务接口、认证接口和输入 Schema。

## 2. 前端连接

前端客户端位于 `src/lib/api-client.ts`。默认使用相对 API 路径和 Cookie 认证，Vite 将 `/api`、`/health` 转发到本地 API。生产构建由 API 提供静态页面。

```dotenv
APP_URL=http://localhost:5173
TRUSTED_ORIGINS=http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000,http://127.0.0.1:3000
SERVE_WEB=true
# VITE_API_BASE_URL 默认留空。
# API_PROXY_TARGET=http://127.0.0.1:3000
```

后端继续校验登录、角色与项目权限。模型 API Key 通过登录后的服务商设置页面提交给后端，加密保存在数据库中。

## 3. 认证

本地页面默认使用 `credentials: 'include'`，会话由服务端 Cookie 维护。登录返回 `twoFactorRedirect: true` 时，通过同一个客户端提交验证码或备用码。刷新页面后通过 `GET /api/v1/me` 恢复身份，退出调用 `POST /api/auth/sign-out`。

```ts
import { apiClient } from './lib/api-client';

await apiClient.login(email, password);
const identity = await apiClient.get('/api/v1/me');
```

脚本和其他服务可使用 `x-api-key` 或签名 Bearer 会话令牌。Bearer 登录读取响应头 `set-auth-token`。Cookie 模式支持完整的 MFA 挑战。

| 方法 | 路径 | 请求体或用途 |
| --- | --- | --- |
| POST | `/api/auth/sign-in/email` | `{email,password}`，返回 `twoFactorRedirect: true` 时进入验证码页 |
| POST | `/api/auth/two-factor/verify-totp` | `{code,trustDevice:false}`，6 位验证码，携带挑战 Cookie |
| POST | `/api/auth/two-factor/verify-backup-code` | `{code}`，携带挑战 Cookie |
| POST | `/api/auth/two-factor/enable` | `{password}`，返回 `totpURI`、`backupCodes` |
| POST | `/api/auth/two-factor/disable` | `{password}` |
| GET | `/api/auth/get-session` | Better Auth 原始身份与会话 |
| POST | `/api/auth/change-password` | `{currentPassword,newPassword,revokeOtherSessions:true}` |
| GET | `/api/auth/list-sessions` | 会话数组 |
| POST | `/api/auth/revoke-session` | `{token}`，使用所选会话记录中的 token |
| POST | `/api/auth/sign-out` | `{}` |

首次初始化先读取 `GET /api/v1/setup`。返回 `{initialized:false}` 时才能调用 `POST /api/v1/setup`，请求体 `{name,email,password,workspaceName}`，密码 12 至 128 位。当前工作空间已经初始化，前端应显示登录。密码找回使用管理员的成员重置密码接口，目前没有配置邮件找回通道。

### 3.3 API Key

脚本或服务集成可使用 `x-api-key`。当前用户通过 `/api/auth/api-key/create` 创建密钥，常用请求体为 `{name,expiresIn:86400}`，`expiresIn` 单位为秒。`GET /api/auth/api-key/list` 返回 `{apiKeys:[...]}`，`POST /api/auth/api-key/delete` 请求体为 `{keyId}`。完整选项见认证 OpenAPI。

每个密钥绑定用户及其角色权限，可进一步限制权限。完整密钥创建时展示并由用户保存。浏览器以用户会话登录，前端构建配置中只需要 API 地址。

## 4. 通用约定

- 请求与响应使用 UTF-8 JSON，上传使用 multipart，报告和产物使用文件响应，实时事件使用 SSE。
- 创建项目、会话、服务商、成员等通常返回 201 与创建后的对象。创建 Run 返回 202 与 Run 对象。删除资源成功返回 204。
- 项目、会话、审计列表支持 `page`、`pageSize`、`q`，页码从 1 开始，`pageSize` 最大 100。项目和会话还支持 `archived=true|false`。未传 archived 时包括两种状态。
- 分页响应为 `{data,total,page,pageSize}`。其他集合接口通常为 `{data:[...]}`。消息列表使用分页结构，知识接口使用 `{facts,edges,findings}`。
- 返回时间为 ISO 8601 字符串。事实、关系、漏洞字段沿用下划线命名，其他业务对象使用驼峰，按实际契约读取。
- 普通 JSON 请求体上限为 1 MiB，附件单独支持 10 MiB。
- 普通业务错误为 `{error:{code,message,requestId}}`。认证错误通常为 `{code,message}`。客户端兼容这两种形状。
- 401 表示登录失效或凭证无效，403 表示权限或来源未获授权，404 包括资源不存在或不可访问，409 表示冲突，429 表示限流。HTTP 5xx 显示可重试错误，保持用户尚未提交成功的输入。

默认 API 限流为每分钟 300 次，认证还有独立限流。SDK 应集中处理错误。Run 创建重试复用同一个 `requestId`，其他写入根据返回结果刷新确认。

## 5. 页面与接口对应

完整方法与路径见 `API-ENDPOINTS.md`。下表说明页面所需的组合。

| 页面或功能 | 主要接口 |
| --- | --- |
| 仪表盘 | `GET /stats`、`GET /platform/health` |
| 项目列表与编辑 | `GET/POST /projects`、`GET/PATCH /projects/:id`、`POST /projects/batch-archive` |
| 项目成员授权 | `GET/PUT /projects/:id/members` |
| 对话列表 | `GET/POST /sessions`、`GET/PATCH /sessions/:id` |
| 对话详情 | `GET /sessions/:id/messages`、`GET /sessions/:id/runs`、`GET /sessions/:id/snapshot` |
| 发送消息与执行 | `POST /sessions/:id/runs`、`GET /runs/:id`、`POST /runs/:id/control`、`POST /runs/:id/retry` |
| 实时进度 | `GET /sessions/:id/events` |
| 附件与证据 | `GET/POST /sessions/:id/attachments`、`GET /artifacts/:id/download` |
| 模型服务商 | `GET/POST /providers`、`PUT/DELETE /providers/:id`、`POST /providers/:id/test`、`POST /providers/:id/discover-models` |
| 工具、MCP、Skills、Agent 配置 | `GET/POST /resources/:kind`、`PUT/DELETE /resources/:kind/:id` |
| MCP 连接和发现 | `POST /mcp/:id/connect` |
| 工具测试与调用记录 | `POST /tools/:id/test`、`POST /tool-tests/:id/poll`、`GET /runs/:id/tools` |
| 审批 | `GET /approvals`、`POST /approvals/:id/decision` |
| 图谱、事实和漏洞 | `GET /knowledge`、`POST /projects/:id/knowledge` |
| 报告和证据包 | `GET /projects/:id/report?format=markdown|json|archive` |
| 成员和角色 | `GET/POST /members`、`PATCH /members/:id`、`POST /members/:id/reset-password`、`POST /members/:id/revoke-sessions`、`GET/POST /roles`、`PUT /roles/:id` |
| 模型用量和费用 | `GET /usage?from=<ISO>&to=<ISO>` |
| 运行参数与可观测性 | `GET/PUT /runtime-settings`、`GET /platform/health`、`GET /observability` |
| 存储 | `GET /storage`、`POST /storage/cleanup` |
| 审计 | `GET /audit-logs`、`GET /audit-logs/export` |

表中业务路径统一加 `/api/v1`。资源 `kind` 为 `tools`、`mcp`、`skills`、`agents`。创建资源使用 `{name,enabled,config}`，对应 config 的字段见补充 JSON Schema 中 `toolConfigSchema`、`mcpConfigSchema`、`skillConfigSchema` 和 `agentConfigSchema`。

### 系统审计日志

独立页面路径为 `/settings/audit`，搜索条件使用 `q`，页码使用 `page`。旧链接 `/settings/platform?tab=audit` 自动跳转，并保留 `auditQ` 和 `auditPage` 对应的筛选与页码。

列表与导出均要求 `audit:read` 权限。`GET /api/v1/audit-logs?page=1&pageSize=20&q=...` 返回 `{data,total,page,pageSize}`，`q` 匹配操作人名称、邮箱、ID、动作、资源 ID 和源 IP。`GET /api/v1/audit-logs/export?q=...` 导出相同筛选范围的 JSONL。

记录包含 `actorId`、`actorName`、`actorEmail`、`action`、`resourceId`、`sourceIp` 和 `createdAt`。新记录在 `metadata` 中保存操作人快照，历史记录通过关联账号补齐名称。历史记录若已失去账号关联且没有快照，则显示“系统 / 未记录主体”。`createdAt` 使用 ISO 时间，页面按浏览器时区显示 `YYYY-MM-DD HH:mm`。

审计记录固定保留 90 天。API 启动时以及之后每天清理过期记录，列表和导出始终限制在最近 90 天。运行参数接口只接受执行参数和 API 日志级别，提交 `logRetentionDays` 返回 `400`。

### Skill 目录与字段

技能列表使用 `GET /api/v1/resources/skills`，创建使用 `POST /api/v1/resources/skills`，更新使用 `PUT /api/v1/resources/skills/:id`，删除使用 `DELETE /api/v1/resources/skills/:id`。

每个 Skill 对应 `DATA_DIR/skills/<directory>/`。根目录必须包含 `SKILL.md`，也可以包含 `references/`、`scripts/` 和 `assets/`。磁盘目录是正文和支持文件的权威内容，数据库保存资源身份、启停状态、目录名、来源和文件摘要。

创建和更新使用相同请求结构。

```json
{
  "name": "OpenAPI 审核",
  "enabled": true,
  "config": {
    "description": "审核 OpenAPI 文档中的认证、权限边界和输入约束。",
    "instructions": "# 审核步骤\n\n分析文档并引用具体路径与 operationId。"
  }
}
```

`description` 最多 1024 字符。`instructions` 对应 `SKILL.md` 正文，沿用 50000 字符上限。名称必填，最多 100 字符。省略 `enabled` 时默认启用。响应包含平台生成的 `id`、`kind`、`createdAt` 和 `updatedAt`，以及 `schemaVersion: 2`、`directory`、`entrypoint`、`digest` 和可选的来源信息。

通用资源接口保留单正文兼容。目录编辑器使用以下接口。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/v1/skills/:id/tree` | 文件树、目录配置和摘要 |
| GET | `/api/v1/skills/:id/file?path=...` | 读取文本或 Base64 文件 |
| PUT | `/api/v1/skills/:id/file` | 创建或保存文件，支持 `baseDigest` 冲突检测 |
| POST | `/api/v1/skills/:id/directory` | 创建目录 |
| DELETE | `/api/v1/skills/:id/file?path=...` | 删除非入口文件或目录 |
| GET | `/api/v1/skills/:id/export` | 导出完整 ZIP |
| POST | `/api/v1/skills/import` | 导入文件列表或 ZIP |
| POST | `/api/v1/skills/git/preview` | 扫描 HTTPS Git 仓库中的 Skill |
| POST | `/api/v1/skills/git/import` | 导入指定仓库目录 |

相对文件路径不能包含 `..`、空段或绝对路径。在线编辑单文件上限为 2 MiB，Skill 目录上限为 500 个节点和 50 MiB。ZIP、目录和 Git 导入最终都写入固定目录，不保存 Revision 历史。Git 导入只接受 HTTPS 地址，不接收地址内的用户名或密码，并跳过仓库中的符号链接。

Agent 在技能目录中读取名称与短描述，通过 `load_skill({skillId})` 加载 `SKILL.md`。加载结果同时返回本次 Run 的只读目录副本 `rootPath` 和文件清单，Agent 可以使用原生 `read` 按需读取 `references/`、`scripts/` 和 `assets/`。

### 唯一主 Agent 接口（已实现）

所有普通 Run 由工作空间唯一主 Agent 执行。启动和刷新对话页时读取下列 GET 接口，显示 agent.name。Agent 管理页通过 PUT 指定主 Agent，子 Agent 继续使用资源接口管理配置。

| 方法 | 路径 | 权限 |
| --- | --- | --- |
| GET | `/api/v1/agents/main` | `projects:read` |
| PUT | `/api/v1/agents/main` | `platform:manage` |

PUT 请求体为 `{"agentId":"agent-coordinator"}`。两个接口成功均返回 200 和相同的响应结构。

随附 TypeScript 客户端提供 `getMainAgent()` 和 `setMainAgent(agentId)` 方法，可复用已有登录态与错误处理。

```json
{
  "agent": {
    "id":"agent-coordinator",
    "kind":"agents",
    "name":"核心 Agent",
    "enabled":true,
    "config":{"instructions":"...","maxSteps":20,"tools":[]},
    "createdAt":"2026-11-17T00:00:00.000Z",
    "updatedAt":"2026-11-17T00:00:00.000Z"
  },
  "capabilities":{
    "toolAccess":"all_enabled",
    "skillAccess":"all_enabled",
    "subAgentInvocationEnabled":false
  }
}
```

错误响应遵循通用业务错误格式。

| HTTP | error.code | 处理方式 |
| --- | --- | --- |
| 401 | UNAUTHENTICATED | 登录后重试 |
| 403 | FORBIDDEN | 当前角色缺少对应权限 |
| 404 | AGENT_NOT_FOUND | 选择有效的 Agent 资源 |
| 409 | AGENT_DISABLED | 启用目标 Agent 后再设为主 Agent |
| 409 | MAIN_AGENT_PROTECTED | 先切换主 Agent，再停用或删除原主 Agent |
| 409 | MAIN_AGENT_CHANGED | 创建 Run 期间主 Agent 被修改，重新提交 |
| 422 | MAIN_AGENT_REQUIRED | 当前主 Agent 配置缺失或无效，管理者重新指定 |
| 422 | INVALID_AGENT_CONFIG | 修正 Agent 配置后重试 |

前端创建 Run 时省略 agentId，由后端确定实际执行者。旧客户端仍可传当前主 Agent 的 ID，指定其他 Agent 会返回 400 MAIN_AGENT_ONLY。Run 返回实际 agentId，配置快照用于历史追溯。切换主 Agent 在并发更新、停用和删除之间通过事务串行生效。重试任务使用当前主 Agent。

主 Agent 默认获得全部启用工具和启用 MCP 服务已注册的工具，工具执行仍校验用户权限、项目 Scope、工具启停、参数 Schema 和审批策略。全部启用 Skills 进入技能目录，主 Agent 可调用 load_skill 读取指定 skillId 的完整指令。skillIds 可指定优先装载的技能，空列表也具备全部启用技能的按需读取能力。Run 保存 Agent、技能和工具配置快照。

工作流资源和运行字段已删除。提交 workflowId 返回 400 参数错误。前端删除工作流入口、选择器、模板和步骤展示，删除任意 Agent 选择器。Agent 页面展示主 Agent 与“子 Agent · 仅配置”，主 Agent 的停用和删除按钮禁用，其他启用 Agent 提供“设为主 Agent”。子 Agent 运行时委派已关闭。

## 6. 项目到 Agent 的完整调用

### 6.1 创建项目与会话

```http
POST /api/v1/projects
Content-Type: application/json

{"name":"API 审核","endpoint":"https://target.example.invalid","remark":"已获授权的测试范围"}
```

返回项目对象，包含 `id`、上述字段、`createdBy`、`archived`、`createdAt`、`updatedAt`。`allowedTargets` 提供工具执行 Scope，空列表回退到 `endpoint`。

```http
POST /api/v1/sessions
Content-Type: application/json

{"title":"OpenAPI 审核","projectId":"<project.id>"}
```

返回会话对象，包含 `id`、`projectId`、`title`、`pinned`、`archived`、`createdBy` 和时间。独立会话传 `projectId:null`。重命名、置顶、归档通过 `PATCH /sessions/:id` 提交部分字段。

### 6.2 上传文档

`POST /sessions/:id/attachments`，FormData 只放一个文件字段，示例字段名为 `file`。前端让浏览器生成 multipart Content-Type 与 boundary。支持 `.json/.yaml/.yml/.txt/.log/.har`，最大 10 MiB。

返回产物对象 `{id,conversationId,filename,contentType,size,sha256,createdBy,createdAt,runId,toolCallId}`，部分来源字段可以为 null。后续 Run 的 `attachmentIds` 使用返回的产物 ID。附件列表同时包含上传附件和工具证据，通过来源字段区分。

### 6.3 创建 Run

```ts
const requestId = crypto.randomUUID();
const run = await client.post<{ id: string; status: string }>(
  `/api/v1/sessions/${sessionId}/runs`,
  {
    requestId,
    content: '审核上传的 OpenAPI，记录可复核的事实和发现。',
    attachmentIds: [attachmentId],
    approvalPolicy: 'smart',
  },
);
```

`runInputSchema` 的字段包括 `requestId`、`content`、可选的 `providerId/modelId`、`skillIds`、`attachmentIds`、`approvalPolicy`。`requestId` 必须为 UUID。相同用户、相同请求 ID 和相同输入重复提交会复用原 Run，输入变化返回 `IDEMPOTENCY_CONFLICT`。网络重试保持请求 ID 不变，用户主动发送下一条消息生成新的请求 ID。

创建 Run 时可传 `handoff`（交接摘要，最多 12000 字符）。本轮开始时，模型上下文从该摘要重新开始，并继续接收当前项目配置和新消息。较早消息仍可在会话历史中查看。交接随 Run 一并排队，重复提交同一 `requestId` 只应用一次。现阶段通过 API 使用。

| approvalPolicy | 行为 |
| --- | --- |
| `smart` | 默认策略。会话目录内文件操作和纯只读记录自动执行，高风险工具按确定性规则进入审批 |
| `confirm` | 所有有副作用操作和显式要求审批的工具逐次确认 |
| `full` | 跳过逐次审批，继续执行身份、权限、项目 Scope、工具启停、Schema、超时和限流检查 |

高风险规则包括 Bash、PowerShell、Python 宿主执行、HTTP、Nmap、Nuclei、外部 MCP、自定义 CLI、绝对路径、目录穿越和显式审批标记。每次判定会保存级别和原因。历史 Run 中的 `auto` 按 `full` 读取，历史 `readonly` 仍可查看，重试时重新选择新策略。

首次成功返回 202 和 Run，已存在的幂等请求可返回 200。常用字段为 `id`、`conversationId`、`status`、`content`、`output`、`error`、`modelId`、`providerId`、`agentId`、`usage`、`costUsd`、`retryOf`、`createdAt`、`updatedAt`。同一会话只允许一个 Run 占用执行槽，多会话按运行参数中的并发限制执行。Run 进入 `paused` 后会保存断点并释放执行槽，此时新消息可以创建新的 Run，旧 Run 可在新 Run 结束后继续。

状态集合为 `queued/running/awaiting_approval/pausing/paused/cancelling/cancelled/failed/success`。暂停请求体为 `{action:"pause"}`，恢复为 `{action:"resume"}`，均提交至 `POST /runs/:id/control`。控制接口返回 `{accepted:true}`，前端继续跟踪实际状态。`cancel` 与 `compact` 暂时保留用于旧客户端和系统内部兼容，当前对话界面只提供暂停和继续。重试接口仅支持 failed 或 cancelled，创建关联原执行的新 Run。

### 6.4 SSE 快照与断线恢复

1. 读取 `GET /sessions/:id/snapshot`，得到 `{messages,runs,cursor}`。新消息包含 `runId`。
2. 按 `runId` 将用户消息、assistant 过程、工具记录、审批和最终回答聚合为一个对话轮次，再以 cursor 订阅 `GET /sessions/:id/events?after=<cursor>`。
3. 请求也支持 `Last-Event-ID`，该请求头优先于 after。两者都使用同一个已处理游标。
4. 每处理完一个事件，保存其数字 ID。重连从最后已处理 ID 继续，按 ID 去重。
5. 页面刷新时重新读取快照并订阅，恢复会话。

Bearer 模式使用 fetch 流携带 Authorization，示例客户端的 `events` 方法提供解析。原生 EventSource 支持同源 Cookie 模式，无法设置 Authorization ，因此直接跨域接入使用 fetch SSE。

```text
id: 123
event: assistant.snapshot
data: {"id":123,"type":"assistant.snapshot","sessionId":"...","runId":"...","createdAt":"2026-11-17T04:00:00.000Z","data":{"content":"当前完整输出","partial":true}}

```

| event.type | 前端行为 |
| --- | --- |
| `run.status` | 按 `data.status` 更新执行状态，awaiting_approval 时刷新审批和工具记录 |
| `assistant.snapshot` | 用 `data.content` 替换当前 Run 的临时输出 |
| `message.committed` | 按 `data.entryId` 保存已提交消息，读取 `role/content/toolName/usage` |
| `tools.progress` | 更新进行中的工具信息，必要时刷新 `/runs/:id/tools` |
| `context.compacting` | 在对应 Run 的执行过程中展示自动上下文整理状态 |
| `context.compacted`、`context.handoff` | 压缩或交接已持久化，`data.entryId` 标识新条目 |
| `run.verification` | 核验结果为 `passed`、`failed` 或 `unavailable`。有结果时附带产物、业务记录数量和问题列表 |
| `run.usage` | 刷新用量和执行快照 |

以收到的 type 为准，客户端忽略未知类型并保留兼容性。`assistant.snapshot` 包含当前完整文本。连接建立标记和约 10 秒一次的 heartbeat 是 `:` 开头的 SSE 注释，解析器跳过。对话界面将一个 Run 的最后一条非空 assistant 消息作为最终回答，更早的 assistant 文本、工具记录和审批放入可折叠的执行过程。隐藏模型推理不通过 API 或 SSE 暴露。工具或审批事件变化后使用业务查询获得最终记录，Run 结束时刷新 snapshot、tools、attachments、knowledge 和 usage。

重连示例，可将暂停按钮的 AbortController 与页面卸载关联。

```ts
const controller = new AbortController();
let cursor = snapshot.cursor;
while (!controller.signal.aborted) {
  try {
    for await (const event of client.events(sessionId, cursor, controller.signal)) {
      if (event.id <= cursor) continue;
      await applyEvent(event);
      cursor = event.id;
    }
  } catch (error) {
    if (controller.signal.aborted) break;
    if (error instanceof ApiError && [400, 401, 403, 404].includes(error.status)) throw error;
    showConnectionStatus('正在重连');
  }
  if (!controller.signal.aborted) await new Promise((resolve) => setTimeout(resolve, 1500));
}
```

### 6.5 审批与工具测试

`GET /approvals` 返回 `{data:[...]}`，条目包含 `id/runId/toolCallId/digest/status/expiresAt/requiredSignatures/toolName/arguments/sessionId/approvalPolicy/riskLevel/riskReasons/decisions`。批准与拒绝使用 `POST /approvals/:id/decision`，提交 `{decision:"approve"|"reject",reason:"..."}`。双签审批可能在第一人批准后继续 pending，前端按返回记录更新。

工具页面提供详情查看。联调脚本使用资源的 ID 调用 `POST /tools/:id/test`，请求体 `{projectId,arguments:{...}}`，返回 202 与 `{runId,sessionId,status,result?,error?}`，status 根据执行情况可能为 awaiting_approval、success 或 failed 等值。审批后通过 `POST /tool-tests/:runId/poll` 继续检查。后续读取 `/runs/:runId`、`/runs/:runId/tools` 获取持久记录。每次执行继续校验角色、项目 Scope 和参数。

`GET /runtime/capabilities` 返回 Pi Durable 原生工具的依赖状态与程序路径。`installed` 反映本机程序状态，`enabled` 反映工具配置，`executable` 由两者共同决定。原生工具已注册到 Runtime，工具页面通过统一工具列表查看详情。`codemode` 不依赖宿主程序，始终安装可用；其模型界面参数为 `{code:string}`，脚本通过 `tools.<name>(args)` 调用当前会话可用工具，嵌套调用继续经过 Tool Gateway。

工具资源的 `management` 字段说明定义维护来源。`source=system` 与 `source=mcp` 时 `definitionEditable=false`、`deletable=false`，调用更新接口可修改 `enabled`，系统原生工具还可调整 `requiresApproval`。修改受维护的名称和执行定义返回 `409 TOOL_DEFINITION_LOCKED`。`source=custom` 的 CLI 工具可编辑和删除。通过业务 API 创建工具时必须使用 CLI 或已关联服务的 MCP 适配器，不能创建新的 builtin executor。

### 6.6 保存事实、漏洞和导出证据

`GET /knowledge?projectId=<id>` 返回当前用户可访问的指定项目 `{facts,edges,findings}`。安全总览通过 `GET /knowledge?view=overview` 获取汇总，省略参数时保留全量查询。写入通过项目内的事务批量接口完成。

```json
{
  "facts": [{"id":"fact-uuid","fact_key":"auth.scheme","category":"auth","summary":"使用 JWT 认证","confidence":"confirmed"}],
  "edges": [],
  "findings": [{"id":"finding-uuid","title":"待复核发现","severity":"medium","status":"open","target":"/example","reproduction_steps":"复现步骤","recommendation":"修复建议"}],
  "deletedFacts": [],
  "deletedEdges": [],
  "deletedFindings": []
}
```

提交至 `POST /projects/:id/knowledge`，成功为 `{saved:true}`。更新以相同记录 ID 提交完整可编辑字段，服务端默认值会补全缺省字段。关系使用 `source_fact_key/target_fact_key/edge_type` 引用同项目事实的 fact_key。事实与漏洞可包含来源会话和 Run 字段，引用必须属于当前项目。

漏洞严重程度为 `critical/high/medium/low/info`，状态为 `open/confirmed/fixed/ignored/false_positive`。事实类别、关系类型和完整字段见 JSON Schema。

报告接口 `GET /projects/:id/report` 的 format 支持 `markdown/json/archive`。archive 为 ZIP 证据包，包含可访问项目报告与产物。下载产物使用 `/artifacts/:id/download`。Bearer 模式通过 authenticated fetch 读取 Blob 后下载，可复用示例客户端的 download 方法。

## 7. 配置与运营页面

服务商保存使用 `{name,protocol,baseUrl,apiKey?,clearKey?,isDefault,enabled,models}`。protocol 为 `openai/anthropic/azure`。读取返回 `hasKey/keyMasked/lastCheckedAt/lastCheckOk/lastCheckMessage/latencyMs`。修改时省略 apiKey 保留原密钥，显式 clearKey 才清除。`models` 包含 `id/alias/tokens/isDefault/desc`。测试与发现基于已保存配置，服务商不支持发现时允许手动维护 models。

`GET /usage` 返回 `requests/input/output/cacheRead/daily/models/details`，提供请求数、Token 用量和调用历史。

运行参数页面为 `/settings/runtime`，在侧边栏“能力编排”下提供入口。`GET /runtime-settings` 返回以下五个字段，`PUT /runtime-settings` 接受其中任意字段的部分更新，原子合并到现有配置。

| 字段 | 约束 | 默认值 |
| --- | --- | --- |
| `maxLoops` | 整数，1–999 | 999 |
| `inferenceTimeout` | 整数，5–600 秒 | 120 |
| `toolTimeout` | 整数，1–600 秒 | 45 |
| `maxConcurrentTasks` | 整数，1–10 | 3 |
| `logLevel` | `debug/info/warn/error` | `info` |

读取与更新均要求 `platform:manage`，更新记录审计事件 `runtime-settings.update`。请求中的未知字段返回 `400`。原 `GET/PUT /platform` 作为已弃用的接口别名保留，使用相同的五字段契约。旧版完整平台配置包含的 `instanceName/storage/logRetentionDays` 等字段会被拒绝。

执行步数、模型超时和并发限制写入新 Run 的配置快照。工具超时在每次调用前读取，与工具自身上限取较小值。`logLevel` 控制 API 日志，保存后立即生效，API 启动时恢复已保存的级别。环境变量 `LOG_LEVEL=silent` 用于禁用 API 日志。

旧 `/settings/platform` 页面链接跳转至 `/settings/runtime`。旧审计页签链接继续跳转至 `/settings/audit` 并保留搜索与分页。

产品名称固定为 `SentinelForge`。附件与证据统一保存在 `DATA_DIR/artifacts`，会话文件保存在 `DATA_DIR/workspaces`，Skill 目录保存在 `DATA_DIR/skills`，Runtime 状态保存在 `DATA_DIR/runtime`。启动时清理旧平台配置中的固定名称、存储和审计保留天数字段，并保留已有运行参数。存储管理页继续提供占用统计与清理。

平台健康接口返回 `api/database/runtime` 和 `executionMode: host` 的实际状态。外部 MCP 连接状态以实际健康检查为准。工具 Nuclei 当前提供基础 HTTP 观察模板。

成员由管理员创建，角色决定能力，项目成员决定可访问范围。`me.user.permissions` 可用于按钮可见性，后端继续执行每次请求的授权。能力值如下。

```text
projects:read projects:write runs:execute findings:write reports:export
approvals:decide members:manage providers:manage platform:manage audit:read
```

常见页面权限对应为项目读取 `projects:read`、项目修改 `projects:write`、发送与控制任务 `runs:execute`、保存知识 `findings:write`、报告 `reports:export`、审批 `approvals:decide`、成员角色 `members:manage`、服务商 `providers:manage`、资源与运行参数 `platform:manage`、审计 `audit:read`。

## 8. 本地验收

启动服务后依次检查健康状态、初始化或登录、当前身份、项目与会话、附件、Run、流式输出、审批、暂停恢复、刷新恢复、事实与漏洞，以及报告下载。`pnpm test` 运行 API 集成测试，`pnpm test:e2e` 验证前端与后端的浏览器流程。

## 宿主机工具与会话文件

`GET /api/v1/runtime/capabilities` 返回 `executionMode: "host"`、`programs`、`versions` 和原生能力 `data`。能力状态为 `available`、`not_installed` 或 `unavailable`，`enabled` 表示管理员开关，`executable` 表示当前可调用。工具列表额外返回 `availability`，含状态、依赖和路径。

官方 `read/write/edit/bash/powershell` 作为 `adapter: "native"` 系统工具管理。参数 Schema 和执行器固定，工具更新允许调整启停和审批。smart 策略对会话目录内的 read/write/edit 自动执行，目录外路径进入审批。Python、HTTP、JWT、Nmap 和 Nuclei 不预置独立系统工具，可通过 Bash 或自定义 CLI 使用宿主机程序。CLI 使用命令 argv 数组，不再配置镜像。

原生工具以 Runtime 用户身份运行。cwd 为服务端确定的会话工作目录，通用 Shell 的文件及网络权限遵循宿主机环境。Bash 和自定义 CLI 不将项目 Scope 当作操作系统访问边界。

上传文件保存为 `input/<artifactId>-<filename>`，同一会话复用目录。任务结束后自动归档 `output/` 的新增/变更普通文件，单文件 10 MiB 上限。附件列表和下载接口提供归档产物，`artifacts.updated` 事件触发刷新，`artifacts.error` 表示归档等待重试。存储统计字段为 `runtimeBytes`、`artifactBytes`、`workspaceBytes`。

工具输出和诊断保留官方格式。命令超时、非零退出、取消和中断均有执行记录，`interrupted` 表示结果需要人工核对。缺失程序显示未安装并跳过对应调用。

## 项目知识与调度诊断

`GET /api/v1/knowledge?projectId=<id>` 返回单个有权访问项目的 `facts`、`edges` 和 `findings`，项目不可访问时返回 404。省略查询参数时保留工作空间全量查询行为。

`GET /api/v1/knowledge?view=overview` 仅统计可访问的活跃项目，返回最多 100 条按严重程度和更新时间排序的待处置漏洞，`facts` 和 `edges` 为空数组。`summary.factCount` 为活跃事实总数，`summary.findingCounts` 按严重程度与状态提供完整计数，`summary.projectCounts` 提供各项目的事实数、漏洞数和待处置高危数。客户端使用汇总计算指标，搜索、筛选与展开完整列表时获取完整数据。

`GET /api/v1/observability` 需要平台管理权限。`dispatcher` 提供进程内的 `lastSuccessfulTickAt`、`lastError`、`consecutiveFailures` 与 `manualInFlight`，以及数据库中的待投递命令统计和最近 10 条中断调用标识。错误日志携带对应的 `runId`、`callId` 或 `commandId`。

运行快照的工具定义可携带 `readOnly`。内部 Worker 工具请求携带 `worker`，其中包含 `batchId`、`workerId` 和 `attempt`，服务端再次校验 Worker 工具权限。旧快照中的内置工具通过注册表恢复只读属性。
