ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "goal" text NOT NULL DEFAULT '';
ALTER TABLE "projects" ADD COLUMN IF NOT EXISTS "constraints" text NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS "project_templates" (
  "id" text PRIMARY KEY NOT NULL,
  "name" text NOT NULL,
  "description" text NOT NULL DEFAULT '',
  "default_project_name" text NOT NULL DEFAULT '',
  "goal" text NOT NULL DEFAULT '',
  "constraints" text NOT NULL DEFAULT '',
  "remark" text NOT NULL DEFAULT '',
  "created_by" text REFERENCES "user"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

INSERT INTO "project_templates" ("id", "name", "description", "default_project_name", "goal", "constraints", "remark")
VALUES
  (
    'tpl-web-api-standard',
    'Web / API 常规渗透评估',
    '覆盖鉴权越权、注入、SSRF 与敏感信息暴露的完整基准评估',
    'Web / API 安全评估项目',
    E'1. 核验核心业务接口是否存在水平/垂直越权（IDOR / BAC）。\n2. 排查登录、令牌签发与会话管理是否存在绕过或弱校验缺陷。\n3. 检测关键查询、导出、回调接口是否存在 SQL 注入、SSRF 或命令注入。\n4. 检查前端静态资源与接口响应是否泄露敏感凭据或内部接口。',
    E'- 禁止对目标业务数据库执行写入、篡改或删除类破坏性操作。\n- 禁止发起高频口令爆破、大流量扫描或可能导致拒绝服务的请求。\n- 严格限定在项目授权靶标范围内测试，不探测范围外域名与端口。',
    '常规 Web / API 黑盒与灰盒安全评估模板'
  ),
  (
    'tpl-auth-bac-focus',
    '鉴权与多角色越权专项',
    '聚焦多租户隔离、管理员后台权限边界与 JWT/OAuth 安全',
    '鉴权与越权专项评估',
    E'1. 验证普通用户能否通过参数篡改访问或修改其他租户/用户资源。\n2. 核验管理后台高危接口是否缺失服务端角色鉴权校验。\n3. 检测 JWT 签名校验、过期失效、密钥强度及 OAuth 回调重定向安全。',
    E'- 仅使用测试账号进行多角色对比验证，不得修改或影响真实业务账号数据。\n- 禁止触发账号批量锁定或短信/邮件接口轰炸。',
    '多角色越权与认证体系专项测试模板'
  ),
  (
    'tpl-code-audit-focus',
    '源码安全审计专项',
    '针对项目资料库中的源码包开展危险 Sink 与鉴权数据流审计',
    '源码安全审计项目',
    E'1. 梳理全局路由与拦截器，定位未鉴权或鉴权绕过的高危接口。\n2. 追踪外部输入到 SQL、命令执行、反序列化、文件读写的危险数据流。\n3. 扫描仓库硬编码密钥、测试后门与高危第三方依赖组件。',
    E'- 仅在只读模式下分析 project-assets/ 中的源码与配置文件，不修改原始归档。\n- 所有漏洞结论必须附带精确文件路径、行号与可复现数据流证据。',
    '白盒源码审计模板（建议配合资料库上传源码包使用）'
  ),
  (
    'tpl-pre-release-check',
    '上线前安全基线核查',
    '轻量无害检查，适合生产发布前快速排雷',
    '上线前安全基线核查',
    E'1. 确认生产/预发环境未暴露调试接口、Swagger/Actuator 或默认口令。\n2. 核验核心交易/审批流程是否存在并发竞争或参数篡改风险。\n3. 检查 HTTP 安全响应头、Cookie 属性（HttpOnly/Secure/SameSite）与 CORS 策略。',
    E'- 仅允许执行只读侦察、被动抓包及无害化 PoC 验证。\n- 禁止执行任何破坏性写操作、删库测试或高并发压测。',
    '发布前快速安全核查基线模板'
  )
ON CONFLICT ("id") DO NOTHING;
