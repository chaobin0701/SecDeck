# SentinelForge 业务接口索引

由 `pnpm api:export` 从运行中的 API 生成。请求参数见 OpenAPI 和 `api-contracts.json`，认证与完整示例见 `API-INTEGRATION.md`。

| 方法 | 完整路径 | 模块 |
| --- | --- | --- |
| GET | `/api/openapi.json` |  |
| GET | `/api/v1/agent-run-preview` | Agents |
| GET | `/api/v1/agents/main` | Agents |
| PUT | `/api/v1/agents/main` | Agents |
| GET | `/api/v1/approvals` | Approvals |
| POST | `/api/v1/approvals/{id}/decision` | Approvals |
| GET | `/api/v1/artifacts/{id}/download` | Artifacts |
| GET | `/api/v1/artifacts/{id}/preview` | Artifacts |
| GET | `/api/v1/audit-logs` | Audit |
| GET | `/api/v1/audit-logs/export` | Audit |
| GET | `/api/v1/knowledge` | Knowledge |
| POST | `/api/v1/mcp/{id}/connect` | MCP |
| GET | `/api/v1/me` | Account |
| GET | `/api/v1/members` | Members |
| POST | `/api/v1/members` | Members |
| PATCH | `/api/v1/members/{id}` | Members |
| POST | `/api/v1/members/{id}/reset-password` | Members |
| POST | `/api/v1/members/{id}/revoke-sessions` | Members |
| GET | `/api/v1/observability` | Platform |
| GET | `/api/v1/platform` | Runtime settings |
| PUT | `/api/v1/platform` | Runtime settings |
| GET | `/api/v1/platform/health` | Platform |
| GET | `/api/v1/projects` | Projects |
| POST | `/api/v1/projects` | Projects |
| GET | `/api/v1/projects/{id}` | Projects |
| PATCH | `/api/v1/projects/{id}` | Projects |
| POST | `/api/v1/projects/{id}/knowledge` | Knowledge |
| GET | `/api/v1/projects/{id}/report` | Reports |
| POST | `/api/v1/projects/batch-archive` | Projects |
| GET | `/api/v1/providers` | Providers |
| POST | `/api/v1/providers` | Providers |
| PUT | `/api/v1/providers/{id}` | Providers |
| DELETE | `/api/v1/providers/{id}` | Providers |
| POST | `/api/v1/providers/{id}/discover-models` | Providers |
| POST | `/api/v1/providers/{id}/test` | Providers |
| GET | `/api/v1/resources/{kind}` | Resources |
| POST | `/api/v1/resources/{kind}` | Resources |
| PUT | `/api/v1/resources/{kind}/{id}` | Resources |
| DELETE | `/api/v1/resources/{kind}/{id}` | Resources |
| GET | `/api/v1/roles` | Members |
| POST | `/api/v1/roles` | Members |
| PUT | `/api/v1/roles/{id}` | Members |
| GET | `/api/v1/runs/{id}` | Runs |
| POST | `/api/v1/runs/{id}/control` | Runs |
| POST | `/api/v1/runs/{id}/retry` | Runs |
| GET | `/api/v1/runs/{id}/tools` | Tools |
| GET | `/api/v1/runtime-settings` | Runtime settings |
| PUT | `/api/v1/runtime-settings` | Runtime settings |
| GET | `/api/v1/runtime/capabilities` | Runtime |
| GET | `/api/v1/sessions` | Sessions |
| POST | `/api/v1/sessions` | Sessions |
| GET | `/api/v1/sessions/{id}` | Sessions |
| PATCH | `/api/v1/sessions/{id}` | Sessions |
| POST | `/api/v1/sessions/{id}/attachments` | Artifacts |
| GET | `/api/v1/sessions/{id}/attachments` | Artifacts |
| GET | `/api/v1/sessions/{id}/events` | Events |
| GET | `/api/v1/sessions/{id}/messages` | Sessions |
| GET | `/api/v1/sessions/{id}/runs` | Runs |
| POST | `/api/v1/sessions/{id}/runs` | Runs |
| GET | `/api/v1/sessions/{id}/snapshot` | Sessions |
| GET | `/api/v1/setup` | Setup |
| POST | `/api/v1/setup` | Setup |
| GET | `/api/v1/stats` | Usage |
| GET | `/api/v1/storage` | Storage |
| POST | `/api/v1/storage/cleanup` | Storage |
| POST | `/api/v1/tool-tests/{id}/poll` | Tools |
| POST | `/api/v1/tools/{id}/test` | Tools |
| GET | `/api/v1/usage` | Usage |
| GET | `/health/live` |  |
| GET | `/health/ready` |  |
