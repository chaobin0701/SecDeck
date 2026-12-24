import {
  AuditLogEntry,
  GuardrailRule,
  LlmProviderConfig,
  MemberRecord,
  ProjectFactEdgeItem,
  ProjectFactItem,
  ProjectRecord,
  ProjectVulnerabilityItem,
  RoleDefinition,
  RuntimeEngineConfig,
  SessionItem,
} from '../types/sentinelforge';

export const INITIAL_SESSIONS: SessionItem[] = [
  {
    id: 's1',
    title: 'ShopCorp API 越权与未授权渗透',
    subtitle: '目标: /api/v2/orders 等待用户签署 sqli 利用操作授权',
    project: 'ShopCorp 线上商城',
    group: 'project',
    status: 'awaiting_approval',
    statusLabel: '待人工审批',
    timeLabel: '14:42',
    pinned: true,
    prompt:
      '请针对目标环境的 /api/v2/orders 订单详情与列表接口进行纵向越权及未授权渗透检测。检查是否存在任意用户订单信息泄露风险，并编写可复现的 POC 验证脚本。',
    attachment: 'swagger_api_spec.json',
    model: 'DeepSeek / deepseek-reasoner',
    agent: 'Web安全专员',
  },
  {
    id: 's2',
    title: '支付回调签名伪造测试',
    subtitle: '正在探测微信支付 XML 解析与密钥旁路漏洞...',
    project: 'ShopCorp 线上商城',
    group: 'project',
    status: 'running',
    statusLabel: '运行中 04:12',
    timeLabel: '14:38',
    prompt:
      '对 /api/v1/payment/notify 回调接口进行 XML 实体注入 (XXE) 与 HMAC-SHA256 签名伪造检测，验证金额篡改防护是否有效。',
    model: 'DeepSeek / deepseek-reasoner',
    agent: '协调主代理',
  },
  {
    id: 's3',
    title: '后台接口暴力探测与弱口令',
    subtitle: '扫描结束，共覆盖 42 个管理网关端点',
    project: 'ShopCorp 线上商城',
    group: 'project',
    status: 'success',
    statusLabel: '已完成',
    timeLabel: '11:20',
    unread: true,
    vulnCount: 3,
    prompt:
      '全面扫描 ShopCorp 管理后台网关端点，排查默认口令、Swagger UI 暴露与未授权 Actuator 监控接口。',
    model: 'DeepSeek / deepseek-chat',
    agent: '信息收集专员',
  },
  {
    id: 's4',
    title: 'SSRF 漏洞验证与元数据探测',
    subtitle: '已触发云服务器 IMDSv1 接口探测暂停...',
    project: 'ShopCorp 线上商城',
    group: 'project',
    status: 'paused',
    statusLabel: '已暂停',
    timeLabel: '昨天',
    prompt:
      '测试图片抓取与 Webhook 回调服务是否存在 SSRF 漏洞，检测云服务器 IMDSv1 元数据接口可访问性。',
    model: 'DeepSeek / deepseek-reasoner',
    agent: 'Web安全专员',
  },
  {
    id: 's6',
    title: '企业门户 GraphQL 深度内省',
    subtitle: '已生成内省 Schema 图谱，识别 2 处滥用点',
    project: '企业统一身份门户',
    group: 'project',
    status: 'success',
    statusLabel: '已完成',
    timeLabel: '03-22',
    prompt:
      '对企业门户 /graphql 端点执行 __schema 内省探测与嵌套查询深度限制测试，识别敏感字段越权读取。',
    model: 'DeepSeek / deepseek-reasoner',
    agent: '协调主代理',
  },
  {
    id: 's5',
    title: '静态资源敏感信息泄露审查',
    subtitle: 'js.map 文件源映射逆向解析中断',
    project: '独立安全与专项',
    group: 'standalone',
    status: 'failed',
    statusLabel: '认证凭证过期 (已失败)',
    timeLabel: '03-24',
    prompt:
      '分析前端生产包 js.map 源映射文件及公开存储桶配置，识别潜在泄露的 AK/SK 与内部接口文档。',
    model: 'OpenAI兼容 / gpt-4.1',
    agent: '信息收集专员',
  },
  {
    id: 's7',
    title: '第三方 SDK 供应链组件巡检',
    subtitle: '跨项目依赖基线核查完成并已归档',
    project: '独立安全与专项',
    group: 'standalone',
    status: 'success',
    statusLabel: '历史归档',
    archived: true,
    timeLabel: '03-19',
    prompt:
      '排查跨项目引入的第三方支付与身份鉴权 SDK 组件 CVE 历史漏洞，并生成基线归档快照。',
    model: 'DeepSeek / deepseek-chat',
    agent: '信息收集专员',
  },
];

export const INITIAL_PROVIDERS: LlmProviderConfig[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek (官方 API)',
    protocol: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    key: 'sk-placeholder-deepseek-example',
    keyMasked: 'sk-plac****mple',
    isDefault: true,
    enabled: true,
    avatarText: 'DS',
    avatarBg: 'bg-blue-600',
    rtt: '138ms',
    models: [
      {
        id: 'deepseek-chat',
        alias: '通用对话与渗透助手',
        tokens: 128000,
        isDefault: true,
        desc: 'DeepSeek-V3 标准对话/代码模型',
      },
      {
        id: 'deepseek-reasoner',
        alias: 'R1 深度思考推理',
        tokens: 128000,
        isDefault: false,
        desc: 'DeepSeek-R1 深度长链逻辑推理',
      },
    ],
  },
  {
    id: 'openai_proxy',
    name: 'OpenAI 兼容中继服务',
    protocol: 'openai',
    baseUrl: 'https://api.openai-proxy.internal/v1',
    key: 'sk-placeholder-openai-example',
    keyMasked: 'sk-plac****mple',
    isDefault: false,
    enabled: true,
    avatarText: 'OA',
    avatarBg: 'bg-emerald-600',
    rtt: '215ms',
    models: [
      {
        id: 'gpt-4.1',
        alias: '高阶规划与审计模型',
        tokens: 128000,
        isDefault: true,
        desc: 'GPT-4.1 兼容 API',
      },
    ],
  },
];

export const INITIAL_RUNTIME_CONFIG: RuntimeEngineConfig = {
  maxLoops: 25,
  inferenceTimeout: 120,
  toolTimeout: 45,
  maxConcurrentTasks: 3,
  logLevel: 'INFO',
};

export const INITIAL_GUARDRAILS: GuardrailRule[] = [
  {
    id: 'g1',
    title: '破坏性危险命令阻断',
    tag: '高危拦截',
    tagTone: 'critical',
    description:
      '当 Agent 编排指令或 SQLMap/Bash 工具输出包含 DROP DATABASE、DELETE FROM 全表、rm -rf / 等破坏性代码时立即截断沙箱会话。',
    enabled: true,
  },
  {
    id: 'g2',
    title: '高危渗透请求执行前人工确认',
    tag: '人工确认',
    tagTone: 'interactive',
    description:
      '涉及未授权内网横向扫描、凭据爆破字典规模超过 5,000 次时，暂停任务并触发审批通知。',
    enabled: true,
  },
  {
    id: 'g3',
    title: '敏感信息与凭证防外泄脱敏',
    tag: '数据脱敏',
    tagTone: 'dlp',
    description:
      '在上报审计或调用外部大模型前，自动识别并掩码 JWT Token、访问密钥、身份证号码及数据库密码明文。',
    enabled: true,
  },
  {
    id: 'g4',
    title: '出网流量白名单与内网网段保护',
    tag: '网络隔离',
    tagTone: 'critical',
    description:
      '限制沙箱容器仅允许访问已授权测试资产域名及指定端口段，默认拦截 169.254.169.254 等云元数据内网地址。',
    enabled: true,
  },
];

export const INITIAL_AUDIT_LOGS: AuditLogEntry[] = [
  {
    id: 'a1',
    timestamp: '2026-03-28 15:42:10',
    actor: '陈天昊 (安全分析专家)',
    action: '更新模型服务商 DeepSeek 模型窗口至 128,000 tokens',
    highlight: 'DeepSeek',
    sourceIp: '10.200.4.12',
    status: '成功',
  },
  {
    id: 'a2',
    timestamp: '2026-03-28 15:18:04',
    actor: '安全守卫引擎',
    action: '自动拦截高危行为：检测到 DROP TABLE 破坏性指令',
    sourceIp: '127.0.0.1 (沙箱节点)',
    status: '已阻断',
  },
  {
    id: 'a3',
    timestamp: '2026-03-28 14:10:00',
    actor: '周若涵 (超级管理员)',
    action: '测试与 OpenAI 兼容中继服务连通性 (RTT 215ms)',
    highlight: 'OpenAI',
    sourceIp: '10.200.5.31',
    status: '成功',
  },

];

export const INITIAL_MEMBERS: MemberRecord[] = [
  {
    id: 'm1',
    account: 'leo.chen',
    name: '陈天昊',
    englishName: 'leo.chen',
    email: 'leo.chen@secdeck.internal',
    password: 'Sf#9042!Analyst',
    memberCode: 'ID: 9042',
    avatarText: '陈',
    avatarBg: 'bg-sky-600',
    statusDot: 'online',
    roleId: 'ROLE_SEC_ANALYST',
    roleLabel: '安全分析专家',
    roleColor: 'sky',
    projectScope: '',
    projectTags: '',
    mfaLabel: '',
    mfaStatus: 'verified',
    lastActive: '2 分钟前',
    lastIp: '10.24.120.18',
  },
  {
    id: 'm2',
    account: 'rachel.zhou',
    name: '周若涵',
    englishName: 'rachel.zhou',
    email: 'rachel.z@secdeck.internal',
    password: 'Sf#Admin2026!',
    memberCode: 'ID: 9088',
    avatarText: '周',
    avatarBg: 'bg-indigo-600',
    statusDot: 'online',
    roleId: 'ROLE_SUPER_ADMIN',
    roleLabel: '系统超级管理员',
    roleColor: 'indigo',
    projectScope: '',
    projectTags: '',
    mfaLabel: '',
    mfaStatus: 'verified',
    lastActive: '1 小时前',
    lastIp: '10.24.120.4',
  },
  {
    id: 'm3',
    account: 'alex.vance',
    name: '陈宇轩',
    englishName: 'alex.vance',
    email: 'alex.v@secdeck.internal',
    password: 'RedTeam@9104',
    memberCode: 'ID: 9104',
    avatarText: '陈',
    avatarBg: 'bg-rose-600',
    statusDot: 'online',
    roleId: 'ROLE_RED_TEAM',
    roleLabel: '红队渗透演练官',
    roleColor: 'rose',
    projectScope: '',
    projectTags: '',
    mfaLabel: '',
    mfaStatus: 'verified',
    lastActive: '3 小时前',
    lastIp: '172.16.8.91',
  },
  {
    id: 'm4',
    account: 'yiming.gu',
    name: '顾一鸣',
    englishName: 'yiming.gu',
    email: 'yiming.gu@secdeck.internal',
    password: 'Audit#2026Pass',
    memberCode: 'ID: 9120',
    avatarText: '顾',
    avatarBg: 'bg-slate-600',
    statusDot: 'online',
    roleId: 'ROLE_AUDITOR',
    roleLabel: '审计观察员',
    roleColor: 'slate',
    projectScope: '',
    projectTags: '',
    mfaLabel: '',
    mfaStatus: 'verified',
    lastActive: '昨天 18:20',
    lastIp: '10.24.120.45',
  },
  {
    id: 'm5',
    account: 'feng.xu',
    name: '徐峰',
    englishName: 'feng.xu',
    email: 'feng.xu@secdeck.internal',
    password: 'SecOps#8821',
    memberCode: 'ID: 9156',
    avatarText: '徐',
    avatarBg: 'bg-sky-700',
    statusDot: 'online',
    roleId: 'ROLE_SEC_ANALYST',
    roleLabel: '安全分析专家',
    roleColor: 'sky',
    projectScope: '',
    projectTags: '',
    mfaLabel: '',
    mfaStatus: 'verified',
    lastActive: '2 天前',
    lastIp: '10.24.122.14',
  },
];

export const ROLE_DEFINITIONS: Record<string, RoleDefinition> = {
  ROLE_SEC_ANALYST: {
    id: 'ROLE_SEC_ANALYST',
    code: 'ROLE_SEC_ANALYST',
    label: '安全分析专家',
    summary:
      '拥有标准渗透评估报告查阅、漏洞状态流转、无害 PoC 验证及漏洞库维护能力，受限于安全守卫拦截规则。',
    requiresDualSign: false,
    capabilities: [
      {
        title: '漏洞资产查看与全量报告导出',
        description: '允许读取漏洞详情、攻击面拓扑及报表导出',
        allowed: true,
      },
      {
        title: 'PoC 无害验证执行权限',
        description: '允许在指定沙箱内调用安全探测规则与扫描任务',
        allowed: true,
      },
      {
        title: '生产集群目标只读探测',
        description: '限制只能发起轻量只读探测包，不可发起破坏性高并发压测',
        allowed: true,
      },
      {
        title: '系统成员与角色权限管理',
        description: '仅管理员可执行成员增删与角色权限修改',
        allowed: false,
      },
    ],
  },
  ROLE_SUPER_ADMIN: {
    id: 'ROLE_SUPER_ADMIN',
    code: 'ROLE_SUPER_ADMIN',
    label: '系统超级管理员',
    summary:
      '负责平台运行参数配置、安全守卫策略、成员账号与角色权限体系管理，以及模型服务商与存储治理。',
    requiresDualSign: false,
    capabilities: [
      {
        title: '系统成员与角色权限管理',
        description: '创建、编辑成员账户与密码，配置各类角色的功能权限矩阵',
        allowed: true,
      },
      {
        title: '模型服务商与运行参数配置',
        description: '管理模型接入渠道、API 密钥与全局沙箱引擎参数',
        allowed: true,
      },
      {
        title: '安全守卫规则与审计日志管理',
        description: '维护拦截规则开关并导出平台操作审计日志',
        allowed: true,
      },
      {
        title: '漏洞资产查看与全量报告导出',
        description: '拥有全部项目资产、事实库及渗透对话的完整管理权限',
        allowed: true,
      },
    ],
  },
  ROLE_RED_TEAM: {
    id: 'ROLE_RED_TEAM',
    code: 'ROLE_RED_TEAM',
    label: '红队渗透演练官',
    summary:
      '授权在隔离演练场与指定测试范围执行深度漏洞利用、链路验证及定制载荷构造。',
    requiresDualSign: false,
    capabilities: [
      {
        title: '全量攻击面测绘与主动探测调度',
        description: '允许针对授权演练目标运行主动注入与越权探测链',
        allowed: true,
      },
      {
        title: '自定义脚本 PoC 生成与回放',
        description: '可在沙箱内编写并执行多步复合漏洞验证脚本',
        allowed: true,
      },
      {
        title: '漏洞资产查看与全量报告导出',
        description: '查看所负责项目的漏洞详情并导出复现报告',
        allowed: true,
      },
      {
        title: '系统成员与角色权限管理',
        description: '无权修改平台系统级成员账号与权限策略',
        allowed: false,
      },
    ],
  },
  ROLE_AUDITOR: {
    id: 'ROLE_AUDITOR',
    code: 'ROLE_AUDITOR',
    label: '审计观察员',
    summary:
      '面向合规与内审团队的只读角色，可追溯所有会话执行链路、漏洞复现记录、模型调用成本与操作审计日志。',
    requiresDualSign: false,
    capabilities: [
      {
        title: '全平台操作日志与审计查阅',
        description: '查看配置修改记录与安全拦截事件详情',
        allowed: true,
      },
      {
        title: '漏洞资产查看与全量报告导出',
        description: '支持导出安全基线评估报告与模型用量成本账单',
        allowed: true,
      },
      {
        title: '发起渗透测试或修改平台配置',
        description: '严格只读模式，不允许执行主动探测或变更系统设置',
        allowed: false,
      },
    ],
  },
};

export const INITIAL_PROJECTS: ProjectRecord[] = [
  {
    id: 'prj-shopcorp',
    name: 'ShopCorp 线上电商核心交易网关（模拟数据）',
    endpoint: 'https://api.shopcorp.com/v2',
    remark: '原型演示主项目：重点覆盖订单 BOLA、JWT 算法回退与支付回调 IP 欺骗链路。',
    updatedText: '10分钟前更新',
    archived: false,
  },
  {
    id: 'prj-paymentpay',
    name: 'PaymentPay 分布式结算中心（模拟数据）',
    endpoint: 'https://open-api.fintech-demo.internal/v1',
    remark: '包含异常关联（缺失目标漏洞）与误报状态示例，用于验证边界状态展示。',
    updatedText: '2小时前更新',
    archived: false,
  },
  {
    id: 'prj-saas',
    name: 'SaaS 客户多租户开放平台（模拟数据）',
    endpoint: 'https://collab.workspace-saas.com',
    remark: '多租户协作与 OAuth2 授权中心隔离核验。',
    updatedText: '昨天 16:30 更新',
    archived: false,
  },
  {
    id: 'prj-iot',
    name: 'IoT 设备远程固件管理平台（模拟数据）',
    endpoint: 'https://ota-gateway.devices.io:8443',
    remark: '固件签名下发网关与 MQTT 设备认证。',
    updatedText: '3天前更新',
    archived: false,
  },
  {
    id: 'prj-portal',
    name: '企业统一门户与 GraphQL 聚合层（模拟数据）',
    endpoint: 'https://portal.corp.internal/graphql',
    remark: '企业内部员工门户与 GraphQL 深度查询约束核验。',
    updatedText: '4天前更新',
    archived: false,
  },
  {
    id: 'prj-empty-demo',
    name: '空项目原型验证沙箱（模拟数据）',
    endpoint: 'https://empty-sandbox.example.test',
    remark: '无事实、无漏洞、无图谱连边，用于快速验证空状态反馈。',
    updatedText: '刚刚创建',
    archived: false,
  },
  {
    id: 'prj-bi-legacy',
    name: '旧版 BI 数据分析报表系统',
    endpoint: 'https://bi-legacy.internal:8080',
    remark: '历史只读报表系统（已完成下线前归档）。',
    updatedText: '2025-01-15 归档',
    archived: true,
  },
  {
    id: 'prj-legacy-erp',
    name: '供应链 ERP 接口适配服务',
    endpoint: 'https://erp-bridge.corp.internal',
    remark: '2024 Q4 供应商 EDI 报文解析项目归档。',
    updatedText: '2025-01-08 归档',
    archived: true,
  },
  {
    id: 'prj-mobile-bff',
    name: '移动端 BFF 聚合网关',
    endpoint: 'https://m-bff.example.test',
    remark: 'v3 Alpha 归档参考样本。',
    updatedText: '2024-12-20 归档',
    archived: true,
  },
];

export const INITIAL_PROJECT_FACTS: ProjectFactItem[] = [
  {
    id: 'fact-target-site',
    project_id: 'prj-shopcorp',
    fact_key: 'target/site',
    category: 'target',
    summary: '电商主站 API 网关入口与 v1/v2 接口暴露面（模拟数据）',
    body: `### 目标概况（模拟数据）
主业务入口位于 \`https://api.shopcorp.com/v2\`，通过同一边缘网关集群承接 Web 端、H5 端及遗留小程序请求。

| 路由前缀 | 所属服务 | 鉴权方式 | 备注 |
| --- | --- | --- | --- |
| \`/api/v2/orders/*\` | order-service | Bearer JWT | 新版订单接口 |
| \`/api/v1/orders/*\` | order-service | 兼容参数透传 | 遗留小程序入口 |
| \`/notify/*\` | payment-callback | IP 白名单放行 | 第三方支付异步通知 |

- 已确认目标环境仅用于安全评估原型演示，非真实线上扫描产物。`,
    confidence: 'confirmed',
    status: 'active',
    pinned: true,
    source_conversation_id: 's1',
    created_at: '2025-02-27 09:20',
    updated_at: '2025-02-28 10:15',
  },
  {
    id: 'fact-infra-waf',
    project_id: 'prj-shopcorp',
    fact_key: 'infra/waf-gateway',
    category: 'infra',
    summary: '边界 WAF 对经典 SQLi/XSS 规则拦截严格，但透传业务逻辑参数与篡改后的 JWT Header',
    body: `### 基础设施观测
边缘 WAF 部署于 TLS 卸载层后方，对 \`UNION SELECT\`、\`SLEEP()\` 等特征直接返回 \`405 Block\`。

\`\`\`yaml
waf_policy_snapshot:
  sqli_xss_signatures: STRICT_BLOCK
  business_logic_idor: PASSTHROUGH
  jwt_header_inspection: DISABLED
  rate_limit: "300 req/min per IP"
\`\`\`

因此针对订单编号遍历或 JWT \`alg=none\` 的验证流量均不会被边界规则阻断。`,
    confidence: 'confirmed',
    status: 'active',
    pinned: false,
    source_conversation_id: 's3',
    created_at: '2025-02-27 11:05',
    updated_at: '2025-02-28 09:10',
  },
  {
    id: 'fact-auth-jwt',
    project_id: 'prj-shopcorp',
    fact_key: 'auth/jwt-session',
    category: 'auth',
    summary: '身份中心签发 RS256 JWT，但订单子服务验签组件未限制 Header alg 白名单',
    body: `### 鉴权机制分析
身份中心通过 \`/.well-known/jwks.json\` 分发公钥，正常用户登录获取 RS256 签名令牌。

1. 在 \`order-service\` 独立校验 SDK 中检测到未强制要求 \`alg === "RS256"\`。
2. 当请求携带 \`{"alg":"none","typ":"JWT"}\` 且保留合法结构的 Payload 时，验签函数返回通过并提取 \`uid\` 字段。

\`\`\`json
{
  "alg": "none",
  "typ": "JWT",
  "kid": "shopcorp-prod-key-01"
}
\`\`\``,
    confidence: 'confirmed',
    status: 'active',
    pinned: true,
    source_conversation_id: 's1',
    created_at: '2025-02-27 14:10',
    updated_at: '2025-02-28 14:05',
  },
  {
    id: 'fact-biz-order-v1',
    project_id: 'prj-shopcorp',
    fact_key: 'business/order-v1-compat',
    category: 'business',
    summary: '订单微服务 v1 与 v2 共用底层表结构，v1 兼容路由缺少租户与归属人隔离校验',
    body: `### 业务兼容路径
网关同时将 \`/api/v1/orders\` 与 \`/api/v2/orders\` 路由至同一上游 \`order-service:8080\`。

- \`v2\` 接口尝试从网关上下文读取 \`uid\`，但受上游 JWT SDK 缺陷影响；
- \`v1\` 接口为兼容旧版小程序，直接允许通过查询参数 \`?user_id=\` 覆盖当前会话身份。`,
    confidence: 'confirmed',
    status: 'active',
    pinned: false,
    source_conversation_id: 's1',
    created_at: '2025-02-27 15:40',
    updated_at: '2025-02-27 17:45',
  },
  {
    id: 'fact-finding-bola',
    project_id: 'prj-shopcorp',
    fact_key: 'finding/order-bola',
    category: 'finding',
    summary:
      '订单检索接口 /api/v2/orders 在结合未签名 JWT 绕过与 order_id 递增参数后可跨账号读取任意历史订单详情（含收件人手机号与地址快照，超长标题截断验证用模拟数据条目）',
    body: `### 发现摘要（模拟数据）
使用普通测试账号令牌将 Header 改为 \`alg: none\` 并替换 \`order_id=8848201\` 后，接口返回 HTTP 200 及其他租户订单敏感字段。

#### 请求与响应对比表
| 测试场景 | 请求头签名状态 | 目标订单 ID | 响应结果 |
| --- | --- | --- | --- |
| 正常本人订单 | RS256 有效签名 | \`8848200\` | 200 OK（本人数据） |
| 跨账号直接访问 | RS256 有效签名 | \`8848201\` | 403 Forbidden |
| alg=none 篡改访问 | 未签名 JWT | \`8848201\` | **200 OK（越权成功）** |

#### 示例请求片段
\`\`\`http
GET /api/v2/orders?order_id=8848201 HTTP/1.1
Host: api.shopcorp.com
Authorization: Bearer eyJhbGciOiJub25lIn0.eyJ1aWQiOjEwMDg4LCJyb2xlIjoidXNlciJ9.
\`\`\``,
    confidence: 'confirmed',
    status: 'active',
    pinned: true,
    related_vulnerability_id: 'VULN-0842',
    source_conversation_id: 's1',
    created_at: '2025-02-28 14:20',
    updated_at: '2025-02-28 14:40',
  },
  {
    id: 'fact-poc-jwt-replay',
    project_id: 'prj-shopcorp',
    fact_key: 'poc/order-jwt-replay',
    category: 'poc',
    summary: '重复重放未签名 JWT 样本成功提取 3 笔非本人测试订单金额与脱敏前手机号字段',
    body: `### 验证过程与证据
在授权测试沙箱中构造 3 组连续 \`order_id\` 进行只读 GET 重放，均完整返回商品明细与收货信息。

\`\`\`bash
curl -i -s -k -X GET 'https://api.shopcorp.com/v2/orders?order_id=8848201' \\
  -H 'Authorization: Bearer eyJhbGciOiJub25lIn0.eyJ1aWQiOjEwMDg4LCJyb2xlIjoidXNlciJ9.'
\`\`\`

结论：该验证事实直接支撑正式漏洞 \`VULN-0842\` 的可复现性。`,
    confidence: 'confirmed',
    status: 'active',
    pinned: false,
    related_vulnerability_id: 'VULN-0842',
    source_conversation_id: 's1',
    created_at: '2025-02-28 14:35',
    updated_at: '2025-02-28 14:42',
  },
  {
    id: 'fact-finding-notify-xff',
    project_id: 'prj-shopcorp',
    fact_key: 'finding/notify-xff',
    category: 'finding',
    summary: '支付回调 /notify/wechat 疑似信任客户端伪造的 X-Forwarded-For 跳过网关鉴权（待二次复核）',
    body: `### 初步发现（待确认）
网关针对 \`/notify/*\` 路由配置了 IP 白名单放行规则，当请求头携带 \`X-Forwarded-For: 116.62.1.20\` 时未返回 401，而是进入 XML 签名解析逻辑。

- 目前尚需结合独立测试商户号验证最终回调状态变更是否仅受 IP 限制或仍校验商户密钥。`,
    confidence: 'tentative',
    status: 'active',
    pinned: false,
    related_vulnerability_id: 'VULN-0105',
    source_conversation_id: 's2',
    created_at: '2025-02-28 11:25',
    updated_at: '2025-02-28 11:35',
  },
  {
    id: 'fact-note-legacy-soap',
    project_id: 'prj-shopcorp',
    fact_key: 'note/legacy-soap-check',
    category: 'note',
    summary: '早期推测存在旧版 SOAP 内部回调端点 /soap/settlement，现已确认下线并废弃',
    body: `### 已废弃历史记录
早期字典枚举曾捕获 \`/soap/settlement\` 的 302 跳转响应，后续人工核查确认该路径为静态维护页重定向，后端实例已完全移除，故标记为已废弃，不纳入当前漏洞链判断。`,
    confidence: 'tentative',
    status: 'deprecated',
    pinned: false,
    source_conversation_id: 's3',
    created_at: '2025-02-26 16:00',
    updated_at: '2025-02-28 08:50',
  },
  {
    id: 'fact-note-cutover',
    project_id: 'prj-shopcorp',
    fact_key: 'note/cutover-window',
    category: 'note',
    summary: '项目评估维护窗口备注：每日 20:00–22:00 交易峰值时段避免高并发自动化发包',
    body: `### 评估协同约定（孤立备忘事实）
本条事实未与其他攻击路径连边，用于记录评估窗口期与测试账号范围：
- 测试账号 UID 范围：\`10080 - 10099\`
- 禁止对生产真实买家订单执行任何写入型状态修改请求。`,
    confidence: 'confirmed',
    status: 'active',
    pinned: false,
    created_at: '2025-02-27 09:00',
    updated_at: '2025-02-27 09:00',
  },
  {
    id: 'fact-pay-target',
    project_id: 'prj-paymentpay',
    fact_key: 'target/settlement-api',
    category: 'target',
    summary: 'PaymentPay 预发布跨境结算网关入口（模拟数据）',
    body: `预发布网关基础路径 \`https://open-api.fintech-demo.internal/v1\`，对外提供商户签名代付与清分对账接口。`,
    confidence: 'confirmed',
    status: 'active',
    pinned: true,
    created_at: '2025-02-28 09:30',
    updated_at: '2025-02-28 09:30',
  },
  {
    id: 'fact-pay-broken-link',
    project_id: 'prj-paymentpay',
    fact_key: 'finding/callback-replay-check',
    category: 'finding',
    summary: '回调幂等键重放测试记录（演示“关联漏洞已删除/不存在”边界保护）',
    body: `此条模拟事实刻意保留一个已失效的漏洞引用 ID，用于验证详情弹窗和图谱在目标漏洞缺失时的安全降级展示。`,
    confidence: 'tentative',
    status: 'active',
    pinned: false,
    related_vulnerability_id: 'VULN-DELETED-404',
    created_at: '2025-02-28 10:00',
    updated_at: '2025-02-28 10:10',
  },
];

export const INITIAL_FACT_EDGES: ProjectFactEdgeItem[] = [
  {
    id: 'edge-01',
    project_id: 'prj-shopcorp',
    source_fact_key: 'infra/waf-gateway',
    target_fact_key: 'target/site',
    edge_type: 'discovered_on',
    description: '在主站网关边界观测到 WAF 拦截与放行策略特征',
    created_at: '2025-02-27 11:10',
  },
  {
    id: 'edge-02',
    project_id: 'prj-shopcorp',
    source_fact_key: 'auth/jwt-session',
    target_fact_key: 'target/site',
    edge_type: 'discovered_on',
    description: '在主站接口层识别到 JWT RS256 会话验签体系',
    created_at: '2025-02-27 14:15',
  },
  {
    id: 'edge-03',
    project_id: 'prj-shopcorp',
    source_fact_key: 'business/order-v1-compat',
    target_fact_key: 'target/site',
    edge_type: 'discovered_on',
    description: '在同一网关上发现 v1 与 v2 共存路由',
    created_at: '2025-02-27 15:45',
  },
  {
    id: 'edge-04',
    project_id: 'prj-shopcorp',
    source_fact_key: 'finding/order-bola',
    target_fact_key: 'auth/jwt-session',
    edge_type: 'depends_on',
    description: '未签名 JWT 绕过依赖 order-service 的 alg 白名单缺失',
    created_at: '2025-02-28 14:22',
  },
  {
    id: 'edge-05',
    project_id: 'prj-shopcorp',
    source_fact_key: 'business/order-v1-compat',
    target_fact_key: 'finding/order-bola',
    edge_type: 'leads_to',
    description: 'v1 兼容参数模型提示排查同源订单服务越权缺陷',
    created_at: '2025-02-28 14:25',
  },
  {
    id: 'edge-06',
    project_id: 'prj-shopcorp',
    source_fact_key: 'poc/order-jwt-replay',
    target_fact_key: 'finding/order-bola',
    edge_type: 'verifies',
    description: '多组只读重放样本证实水平越权可稳定复现',
    created_at: '2025-02-28 14:38',
  },
  {
    id: 'edge-07',
    project_id: 'prj-shopcorp',
    source_fact_key: 'infra/waf-gateway',
    target_fact_key: 'poc/order-jwt-replay',
    edge_type: 'supports',
    description: 'WAF 放行合法 JSON 与未签名 JWT 头部，支持 POC 成功执行',
    created_at: '2025-02-28 14:39',
  },
  {
    id: 'edge-08',
    project_id: 'prj-shopcorp',
    source_fact_key: 'finding/notify-xff',
    target_fact_key: 'target/site',
    edge_type: 'discovered_on',
    description: '在支付回调接口面发现可疑 IP 白名单透传行为',
    created_at: '2025-02-28 11:28',
  },
  {
    id: 'edge-09',
    project_id: 'prj-shopcorp',
    source_fact_key: 'note/legacy-soap-check',
    target_fact_key: 'infra/waf-gateway',
    edge_type: 'contradicts',
    description: '实测网关拓扑不存在 SOAP 直连转发路径，原假设不成立',
    created_at: '2025-02-28 08:50',
  },
  {
    id: 'edge-pay-01',
    project_id: 'prj-paymentpay',
    source_fact_key: 'finding/callback-replay-check',
    target_fact_key: 'target/settlement-api',
    edge_type: 'discovered_on',
    description: '回调重放测试指向预发布结算网关',
    created_at: '2025-02-28 10:02',
  },
];

export const INITIAL_PROJECT_VULNS: ProjectVulnerabilityItem[] = [
  {
    id: 'VULN-0842',
    project_id: 'prj-shopcorp',
    conversation_id: 's1',
    title: '/api/v2/orders 订单检索存在水平越权 (BOLA) 与未签名 JWT 绕过（模拟数据）',
    description: `在 ShopCorp 订单检索接口 \`GET /api/v2/orders\` 中，上游服务验证 JWT 时未限定必须使用非对称签名算法 \`RS256\`，当攻击者将令牌 Header 篡改为 \`{"alg":"none"}\` 并移除签名段后，服务仍信任 Payload 中的用户声明；结合路径参数 \`order_id\` 缺乏资源归属校验，可跨账号查询任意订单详情。`,
    severity: 'high',
    status: 'confirmed',
    type: '水平越权 (BOLA) / 认证绕过',
    target: 'GET /api/v2/orders?order_id=8848201',
    preconditions: `- 攻击者只需掌握任意普通注册账号的基础令牌结构或伪造合法结构 Payload；\n- 目标 \`order_id\` 为可猜测的自增编号。`,
    reproduction_steps: `1. 获取普通测试账号的 Bearer JWT，将 Header Base64Url 解码后修改为 \`{"alg":"none","typ":"JWT"}\`；\n2. 去除第三段签名并保留末尾 \`.\`；\n3. 替换查询参数 \`order_id=8848201\` 发送 GET 请求并观察响应体。`,
    evidence: `\`\`\`http
GET /api/v2/orders?order_id=8848201 HTTP/1.1
Host: api.shopcorp.com
Authorization: Bearer eyJhbGciOiJub25lIn0.eyJ1aWQiOjEwMDg4LCJyb2xlIjoidXNlciJ9.
\`\`\`

\`\`\`json
{
  "code": 0,
  "order_id": 8848201,
  "buyer_uid": 10042,
  "amount_cents": 29800,
  "note": "模拟响应数据，仅用于原型展示"
}
\`\`\``,
    impact: `未授权或低权限攻击者可批量遍历订单信息，造成客户姓名、联系电话、收货地址及历史消费记录大规模泄露。`,
    recommendation: `1. 在网关与 \`order-service\` JWT SDK 中显式强制算法白名单 \`["RS256"]\`，拒绝 \`none\` 及未知 \`kid\`；\n2. 查询订单详情时增加 \`order.buyer_uid === current_uid\` 强制归属校验，避免单凭 \`order_id\` 检索。`,
    conversation_tag: 'S1 · ShopCorp 越权渗透',
    task_tag: 'TASK-0842',
    created_at: '2025-02-28 14:30',
    updated_at: '2025-02-28 14:42',
  },
  {
    id: 'VULN-0105',
    project_id: 'prj-shopcorp',
    conversation_id: 's2',
    title: '支付回调接口 /notify/wechat 支持 X-Forwarded-For 白名单欺骗绕过鉴权（模拟数据）',
    description: `网关对 \`/notify/*\` 回调路径启用了 IP 白名单豁免策略以兼容第三方支付平台异步回调，但白名单插件直接读取外部可控请求头 \`X-Forwarded-For\` 最左侧地址作为客户端真实 IP，导致外部请求可伪造白名单网段绕过网关鉴权。`,
    severity: 'critical',
    status: 'open',
    type: '访问控制绕过 / 请求头欺骗',
    target: 'POST /notify/wechat',
    reproduction_steps: `1. 构造不带任何业务鉴权 Token 的 POST 请求至 \`/notify/wechat\`；\n2. 在请求头添加 \`X-Forwarded-For: 116.62.1.20\`；\n3. 观察网关是否放行请求并进入业务回调处理逻辑。`,
    evidence: `\`\`\`bash
curl -i -s -k -X 'POST' 'https://api.shopcorp.com/notify/wechat' \\
  -H 'X-Forwarded-For: 116.62.1.20' \\
  -d '<xml><out_trade_no>8848201</out_trade_no></xml>'
\`\`\``,
    impact: `若下游商户签名校验存在薄弱点，攻击者可能进一步尝试伪造支付成功状态回调，造成资损风险。`,
    recommendation: `仅信任边缘负载均衡剥离并重写后的真实源 IP（如 \`remote_addr\` / 受控代理层级），禁止直接依据未清洗的 \`X-Forwarded-For\` 做安全访问控制。`,
    conversation_tag: 'S2 · 支付回调签名测试',
    task_tag: 'TASK-0105',
    created_at: '2025-02-28 11:30',
    updated_at: '2025-02-28 11:35',
  },
  {
    id: 'VULN-0839',
    project_id: 'prj-shopcorp',
    title: '管理网关 /actuator/env 未授权环境配置信息泄露（模拟数据 · 手工录入）',
    description: `人工巡检时发现管理子域曾短暂暴露 Spring Boot Actuator \`/actuator/env\` 端点，响应中包含部分脱敏前的中间件配置键名与内部服务地址。`,
    severity: 'medium',
    status: 'fixed',
    type: '敏感配置暴露',
    target: 'GET /actuator/env',
    preconditions: `管理网关公网映射端口未开启内部访问隔离策略（现已整改）。`,
    evidence: `\`\`\`http
GET /actuator/env HTTP/1.1
Host: admin-gw.shopcorp.com
\`\`\`
HTTP/1.1 200 OK（已于工单修复后关闭）`,
    recommendation: `仅在内网运维 VLAN 暴露 Actuator 管理端口，并在 \`management.endpoints.web.exposure.include\` 中移除 \`env\` 与 \`heapdump\`。`,
    retest_notes: `2025-02-28 16:20 复测：外部访问 \`/actuator/env\` 均返回 404 Not Found，确认已修复。`,
    created_at: '2025-02-27 19:15',
    updated_at: '2025-02-28 16:20',
  },
  {
    id: 'VULN-PAY-01',
    project_id: 'prj-paymentpay',
    title: '清分对账查询接口慢响应提示排查记录（模拟数据 · 误报示例）',
    description: `自动化探针检测到超时波动，经人工核验为上游沙箱定时任务切换引起，非注入或拒绝服务漏洞。`,
    severity: 'info',
    status: 'false_positive',
    type: '性能波动误报',
    target: 'POST /v1/reconcile/query',
    retest_notes: `已人工复核并标记为误报 (false_positive)。`,
    created_at: '2025-02-28 09:45',
    updated_at: '2025-02-28 10:15',
  },
];


