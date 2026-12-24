---
name: "api-contract-security-review"
description: "用于审查 OpenAPI、GraphQL 和服务接口定义，从角色、动作、对象、字段和租户维度分析认证、授权、输入约束及数据边界。"
---
审查授权 OpenAPI、GraphQL 与服务 API 的认证、授权、输入、对象访问和敏感数据边界。 / Review authorized API contracts for authentication, authorization, validation, object-access and sensitive-data risks.

# API 合约安全审计 / API Contract Security Review

> **中文导览：** 从“角色—动作—对象—字段—租户”矩阵审查 API。默认只读；运行时验证只允许对已授权目标使用最小无害请求，不能创建用户、修改记录或导出真实数据。

## Scope gate

Confirm the exact API specification, permitted base URL, test identities, allowed methods and rate limits. Contract review is read-only by default. Runtime requests are allowed only for the named authorized test target; never follow discovered hosts, callbacks or redirects outside scope.

## Workflow

1. Inventory OpenAPI/Swagger, GraphQL schemas, protobufs, route declarations and authentication middleware using `code_audit_files` or the configured schema analyzer.
2. Build an actor-action-object-field-tenant matrix. Check every write/read endpoint for server-side object ownership, role enforcement, mass assignment, field filtering, pagination/exports, batch endpoints and async/internal routes.
3. Review token issuance, expiry, refresh, audience, revocation, cookie settings, CORS, error bodies, rate limits, idempotency and version compatibility.
4. Use `sf_catalog` category `pentest` only for a focused, read-only reference. If runtime validation is authorized, start with the smallest harmless request and use synthetic data. Do not create users, alter records, export real data or use destructive methods.
5. Cross-check a contract defect against server-side implementation before calling it confirmed.

## Output

For each issue include endpoint and method, actor/object model, required preconditions, code or contract evidence, minimal safe validation, impact boundary, fix location and regression test. Distinguish missing contract information from a demonstrated vulnerability.