<div align="center">

<img src="public/assets/secdeck/secdeck-icon.svg" alt="SecDeck Logo" width="108" height="108" />

# SecDeck

**面向渗透测试、代码审计与风险治理的 AI 智能安全工作台**

[![License](https://img.shields.io/badge/License-Apache_2.0-0369a1.svg)](LICENSE)
[![CI](https://img.shields.io/badge/CI-GitHub_Actions-2088ff?logo=githubactions&logoColor=white)](.github/workflows/ci.yml)
[![React 19](https://img.shields.io/badge/React-19-0369a1?logo=react&logoColor=white)](https://react.dev/)
[![Fastify](https://img.shields.io/badge/Fastify-API-0f172a?logo=fastify&logoColor=white)](https://fastify.dev/)
[![PostgreSQL 17](https://img.shields.io/badge/PostgreSQL-17-336791?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

**简体中文** | [English](README_EN.md)

</div>

---

> **合规提示**：本项目仅限用于**合法授权**的安全评估、渗透测试与防御研究，使用前请阅读 [SECURITY.md](SECURITY.md)。

**SecDeck** 是一款可全链路私有化部署的 AI 安全评估工作台。它把 **Web 工作台**、**多 Agent 协同编排**、**真实工具执行**、**证据与情报沉淀**以及**模板化报告交付**整合为完整闭环——让安全团队告别“普通对话一断就丢、重复盲扫、手工贴图写报告”的低效模式，将精力聚焦在高价值漏洞研判与业务防护。

---

## 界面预览

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/dialogue.png" alt="主对话与多 Agent 协同运行" />
      <br />
      <strong>主对话与多 Agent 协同运行</strong>（Durable 续跑 · 旁路提问 · Token 缓存监控）
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/exploration-graph.png" alt="资产与探索双图谱" />
      <br />
      <strong>探索链路双图谱</strong>（目标 / 意图 / 事实 / 漏洞演化脉络可视化）
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/finding-detail.png" alt="漏洞台账与结构化复现详情" />
      <br />
      <strong>漏洞台账与证据详情</strong>（结构化复现步骤 · 处置流转 · AI 定向追问）
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/report-workbench.png" alt="AI 报告工作台与实时预览" />
      <br />
      <strong>AI 报告工作台</strong>（左侧 AI 对话修订 · 右侧模板预览 · 自动插图与导出）
    </td>
  </tr>
</table>

---

## 为什么做 SecDeck？

| 传统 AI 对话 / 手工评估痛点 | SecDeck 的解法 |
| :--- | :--- |
| 长任务一超时或切轮次就丢失上下文，只能从头重来 | **持久化任务执行 + 异常自动重试 + 运行中纠偏（Steer）+ 旁路问答**，进度与关键凭据永不丢失 |
| 重复试探已排查路径，缺少项目级资产与假设脉络 | **双图谱状态机 + 免疫压缩情报库**，清晰标记待测 / 已证实 / 已排除路径，跨会话断点续测 |
| 复现截图与原始报文散落本地，交付报告还得手工拼接 | **原始报文与截图自动归档**，在 AI 报告工作台套用企业 Word 模板实时预览并导出 Word / PDF |
| 工具配置繁琐、缺乏权限边界，无法在团队内安全复用 | **纯内网私有化部署 + 授权 Scope 拦截 + 高危人工审批 + RBAC / 审计 / 成本看板** |

---

## 端到端工作流

```mermaid
flowchart LR
    A["1. 项目建档与授权<br/>目标范围 · 资料库 · 操作约束"] --> B["2. 多 Agent 协同评估<br/>主控编排 · 并行侦察/审计/验真<br/>CLI · Playwright MCP · 联网检索"]
    B --> C["3. 知识与证据沉淀<br/>资产/探索双图谱 · 情报库<br/>漏洞台账 · 报文/截图自动归档"]
    C --> D["4. 报告工作台交付<br/>套用企业 Word 模板 · AI 协作修订<br/>自动图表 · 导出 Word / PDF"]
```

---

## 核心产品亮点

### 1. 多 Agent 协同与可控执行体验
- **主控 + 专职子 Agent 并行协同**：主控 Agent 拆解评估目标，并行派发侦察、代码/前端逆向审计与漏洞验真子角色，统一去重核验后落库。
- **随时介入不中断**：支持任务暂停 / 恢复 / 取消、运行中随时**插话纠偏（Steer）**，以及不打断主任务的**旁路问答（Side Question）**（支持流式思考过程与独立历史会话）。
- **稳健续跑与弹性推理**：支持 `关闭 / 轻量 / 均衡 / 深度` 4 档思考强度实时切换（含子 Agent 自动降档控本）；遇到上游超时或瞬时故障按 1–5 次自动重试续跑。

### 2. 双图谱探索链路与免疫压缩情报库
- **资产 + 探索双图谱**：自动沉淀资产端点与安全假设演化路径（`unexplored → testing → confirmed / ruled_out / blocked`），可视化展示关联脉络，杜绝重复盲扫。
- **项目级高价值情报库**：评估中捕获的测试凭据、敏感数据与关键线索独立落库并永久免疫上下文压缩，长周期多轮评估中始终可随时检出利用。

### 3. 精细化上下文交互
- **划词引用备注与 `@` 精准关联**：选中 AI 回复或报告预览中任意片段即可「添加到对话」进行定向追问/修订；输入框支持 `@` 一键关联当前项目的**漏洞、评估事实、报告、资料文件与 Skill**。
- **跨会话项目资料库**：上传的安装包、源码包、流量包或文档（单文件最高 500 MiB）自动只读挂载至本项目所有会话工作区，一次上传、全员复用。

### 4. 开放的模型、Skill 与 MCP 能力生态
- **主流模型服务商一键接入**：内置 14+ 国内外主流模型服务商预设（DeepSeek、百炼、智谱、Kimi、火山方舟、OpenAI、Anthropic、Gemini、OpenRouter、Ollama 等），填好 API Key 即可一键拉取模型。
- **MCP 服务自动发现与自愈**：原生支持 `stdio`、`Streamable HTTP` 与 `SSE` 协议，保存即自动发现工具；支持 `stdio` 空闲休眠省内存、远程探活与断线透明重连，开箱衔接 Playwright 浏览器实证能力。
- **开箱即用的 `defaults/` 能力基线**：内置完整的预置 Agent 角色与渗透/审计 Skill 库，首次启动自动幂等导入；同时自动探测宿主机已安装的安全 CLI 并按需注入上下文。

### 5. 全链路证据归档与 AI 报告工作台
- **证据自动留痕**：长工具输出自动落盘，漏洞关联的原始请求/响应报文与浏览器截图自动归档至项目证据目录，确保每条漏洞可复核、可追溯。
- **双栏 AI 报告工作台**：支持导入企业既有 `.docx` Word 模板，左侧通过对话驱动 AI 自动撰写、补全封面字段、生成风险分布图与攻击路径图，右侧实时渲染目录与预览，自动感知项目最新漏洞变更，一键导出 Word / PDF。

### 6. 企业级私有化治理与 FinOps
- **安全边界与审批风控**：项目授权范围（`allowedTargets`）严格约束网络探测工具；会话支持在「完全访问 / 智能批准 / 请求批准」间随时切换，高危操作可经人工确认后放行。
- **权限、审计与成本透明**：集成细粒度 RBAC 权限、全量操作审计日志，并在安全总览、模型用量、存储治理与审批中心统一区分「全工作空间 / 仅个人」视角。

---

## 快速开始

### 方式一：Docker Compose 一键部署（推荐）

只需安装 Docker 与 Docker Compose，一条命令即可启动完整服务（PostgreSQL 17 + API/Web + Durable Runtime）：

```sh
git clone https://github.com/chaobin0701/SecDeck.git
cd SecDeck

# 生产环境请先通过环境变量或 .env 替换默认密码与密钥
docker compose up -d --build
```

启动完成后访问 <http://localhost:3000>，首次打开按指引初始化管理员账号，前往「**系统管理 → 模型管理**」填入任意模型服务商 API Key 即可开始使用。

> **安全提示**：正式部署请务必在 `.env` 中设置强随机 `POSTGRES_PASSWORD`、`BETTER_AUTH_SECRET`（≥32 字符）、`ENCRYPTION_KEY`（64 位十六进制）与 `INTERNAL_SERVICE_TOKEN`（≥32 字符）。

### 方式二：本地源码开发启动

- **环境要求**：macOS 或 Linux、Node.js `>= 22.19.0`、pnpm `11.x`、Docker Compose（PostgreSQL 17）
- **可选能力**：Python 3.12+、常用安全 CLI（`nmap` / `httpx` / `nuclei` / `ffuf` / `semgrep` 等）及取证/报告库（`playwright` / `libreoffice` 等），详见 [宿主机能力与环境建议](docs/HOST-CAPABILITIES.md)。

```sh
pnpm install --frozen-lockfile
pnpm setup
pnpm db:up
pnpm db:migrate
pnpm dev
```

| 服务 | 默认地址 | 说明 |
| :--- | :--- | :--- |
| Web 工作台 | http://127.0.0.1:5173 | 前端开发服务（代理 `/api` 与 `/health`） |
| API 服务 | http://localhost:3000 | Fastify 业务接口、权限与 Tool Gateway |
| Runtime | http://127.0.0.1:3100 | 持久化任务执行与多 Agent 运行引擎 |
| Swagger UI | http://localhost:3000/api/docs | 在线 OpenAPI 接口文档 |
| 就绪检查 | http://localhost:3000/health/ready | API 与数据库健康检查 |

### 宿主机工具模块化供给（Debian / Ubuntu）

```sh
# 按模块一键安装基础安全工具、Web/API 工具与报告渲染依赖
sudo bash deploy/provision/install.sh --modules base,web-api,report

# 只读环境体检
bash deploy/provision/check-env.sh
```

---

## 仓库结构

> 注：本项目对外品牌为 **SecDeck**，内部 Monorepo 包命名沿用 `@sentinelforge/*`（历史代号）。

```text
SecDeck/
├── src/                  # React 19 + Vite 8 + Tailwind CSS 4 前端工作台
├── apps/
│   ├── api/              # Fastify API 服务、Tool Gateway、上下文编排与权限治理
│   └── runtime/          # Pi Durable Runtime（任务持久化、并行子 Agent 与事件流）
├── packages/
│   ├── contracts/        # Zod 契约、接口 Schema 与运行默认参数
│   ├── core/             # 核心规则、授权 Scope 校验与敏感信息脱敏
│   ├── database/         # PostgreSQL 17 + Drizzle ORM Schema 与迁移
│   ├── pi-adapter/       # Pi Durable 适配层
│   ├── shared/           # 工作区管理、加解密与内部通信工具
│   └── tool-registry/    # 内置工具注册表与输出契约定义
├── defaults/             # 开箱即用的 Agent & Skill 预置基线
├── presets/core/         # 系统核心提示词基线
├── deploy/               # 宿主机能力模块化供给脚本（provision/）与 systemd 模板
├── infra/                # 本地开发 PostgreSQL Docker Compose 配置
├── scripts/              # 初始化、基线同步、配置迁移与 Smoke 测试脚本
└── docs/                 # 宿主机能力手册、API 接入说明、OpenAPI 契约与展示截图
```

---

## 常用脚本

```sh
# 类型检查与生产构建
pnpm typecheck
pnpm build

# 单元测试与浏览器端到端测试
pnpm test
pnpm test:e2e

# 将本地调优后的 Agent / Skill 回写至仓库 defaults/ 基线
pnpm defaults:sync

# 跨环境配置包导出与导入
pnpm config:export
pnpm config:import --bundle <path>
```

---

## 贡献与合规

- [贡献指南（CONTRIBUTING.md）](CONTRIBUTING.md)
- [安全策略与合法授权使用声明（SECURITY.md）](SECURITY.md)
- [开源协议（Apache-2.0）](LICENSE)
- [宿主机能力与环境建议](docs/HOST-CAPABILITIES.md)
- [本地 API 接入文档](docs/API-INTEGRATION.md)
- [业务接口索引](docs/API-ENDPOINTS.md)
- [业务 OpenAPI 规范](docs/openapi.json)
