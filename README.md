<div align="center">

<img src="public/assets/secdeck/secdeck-icon.svg" alt="SecDeck Logo" width="104" height="104" />

# SecDeck

**面向渗透测试、代码审计与风险治理的 AI 智能安全工作台**

多智能体自主编排 · 双图谱抗遗忘 · 全程可介入 · 模板化报告交付

**简体中文** | [English](README_EN.md)

[![License](https://img.shields.io/badge/License-Apache_2.0-0369a1.svg)](LICENSE)
[![CI](https://img.shields.io/badge/CI-GitHub_Actions-2088ff?logo=githubactions&logoColor=white)](.github/workflows/ci.yml)
[![React 19](https://img.shields.io/badge/React-19-0369a1?logo=react&logoColor=white)](https://react.dev/)
[![Fastify](https://img.shields.io/badge/Fastify-API-0f172a?logo=fastify&logoColor=white)](https://fastify.dev/)
[![PostgreSQL 17](https://img.shields.io/badge/PostgreSQL-17-336791?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

<img src="docs/assets/dialogue.png" alt="SecDeck 主对话与多 Agent 协同运行" width="880" />

</div>

---

> **合规提示**：SecDeck 仅适用于**合法授权**的安全评估、渗透测试与防御研究。使用前请务必阅读文末的 [许可与免责声明](#许可与免责声明) 及 [SECURITY.md](SECURITY.md)。

## 简介

**SecDeck** 是一款可全链路私有化部署的 AI 安全评估工作台。它把 **Web 工作台**、**多 Agent 协同编排**、**真实工具执行**、**双图谱知识沉淀**、**证据自动归档**以及**AI 报告工作台**整合为完整闭环。

与多数“对话一断就失忆、止步于零散发现”的 AI 渗透壳不同，SecDeck 聚焦于**长周期可控执行**与**高质量可交付结果**——让 AI 挖到的每一个漏洞，都具备清晰探索脉络、结构化复现步骤与原始证据，并可直接套用企业 Word 模板生成正式交付报告。

---

## 核心亮点

### 1. 多 Agent 协同与全程可介入的执行体验
- **主控 + 专职子 Agent 并行协同**：主控 Agent 拆解评估目标，并行派发侦察、代码/前端逆向审计与漏洞验真子角色，统一去重核验后落库。
- **不断线的长任务控制**：基于 Durable Runtime 持久化任务状态与自动重试；运行中随时支持暂停 / 恢复 / **插话纠偏（Steer）**，以及不打断主任务的**旁路问答（Side Question）**（完整流式思考过程 + 独立历史会话）。
- **弹性推理与成本可见**：实时切换 `关闭 / 轻量 / 均衡 / 深度` 4 档思考强度（含子 Agent 自动降档控本），界面实时展示轮次、步数与 Token 缓存命中率。

### 2. 双图谱探索链路与免疫压缩情报库
- **资产 + 探索双图谱**：自动沉淀目标端点与安全假设演化路径（`unexplored → testing → confirmed / ruled_out / blocked`），清晰可视化目标、意图、事实与漏洞之间的证明链条，彻底杜绝重复盲扫，支持跨会话断点续测。
- **免疫压缩的项目情报库**：评估过程中捕获的测试凭据、令牌、关键入口与敏感线索独立落库并**永久免疫上下文压缩**，在几十轮长评估中始终可随时检出利用。

<div align="center">
<img src="docs/assets/exploration-graph.png" alt="SecDeck 探索链路双图谱" width="880" />
</div>

### 3. 证据驱动的漏洞台账与定向追问
- **复现步骤与证据自动落库**：漏洞详情页结构化展示危害等级、目标端点、复现步骤、验证证据与发现路径；长工具输出与原始请求/响应报文、浏览器截图自动归档至项目证据目录，确保每条漏洞可复核、可追溯。
- **划词引用与 `@` 精准上下文**：在主对话、漏洞详情与报告预览中均支持定向 AI 追问；输入框支持 `@` 一键关联项目漏洞、事实、报告、资料文件与 Skill，上传的源码包/流量包/文档（单文件最高 500 MiB）自动只读挂载至全项目会话。

<div align="center">
<img src="docs/assets/finding-detail.png" alt="SecDeck 漏洞台账与结构化复现详情" width="880" />
</div>

### 4. 双栏 AI 报告工作台与企业 Word 模板交付
- **套用企业既有 `.docx` 模板**：上传企业或甲方标准 Word 报告模板，AI 助手在左侧按对话驱动自动撰写、补全封面字段与修订局部章节，无需手工反复排版。
- **实时预览、自动插图与变更感知**：右侧实时渲染目录、字数与正文预览，支持自动生成风险分布图与攻击路径图，并自动检测自上次出稿以来的项目新增漏洞/事实变更，一键导出 Word / PDF 正式交付件。

<div align="center">
<img src="docs/assets/report-workbench.png" alt="SecDeck AI 报告工作台与实时预览" width="880" />
</div>

### 5. 开放的模型 / Skill / MCP 生态与企业级治理
- **14+ 主流模型预设与自愈 MCP**：开箱接入 DeepSeek、百炼、智谱、Kimi、火山方舟、OpenAI、Anthropic、Gemini、OpenRouter、Ollama 等；原生支持 `stdio`、`Streamable HTTP`、`SSE` 协议，支持空闲休眠、探活与断线透明重连，无缝衔接 Playwright 浏览器实证。
- **安全边界与治理护栏**：项目授权范围（`allowedTargets`）在工具网关层严格校验；会话支持「完全访问 / 智能批准 / 请求批准」实时切换，内置细粒度 RBAC、全量操作审计日志与 FinOps 用量看板。

---

## 快速开始

### 方式一：Docker Compose 一键部署（推荐）

只需安装 Docker 与 Docker Compose，一条命令即可启动完整服务（PostgreSQL 17 + Durable Runtime + API/Web）：

```sh
git clone https://github.com/chaobin0701/SecDeck.git
cd SecDeck

# 生产环境请先通过 .env 替换默认密码与密钥
docker compose up -d --build
```

启动完成后访问 <http://localhost:3000>，首次打开按指引初始化管理员账号（内置 `defaults/` 的 Agent 与 Skill 会自动导入），前往「**系统管理 → 模型管理**」填入任意模型服务商 API Key 即可开始使用。

> **安全提示**：正式部署请务必在 `.env` 中设置强随机 `POSTGRES_PASSWORD`、`BETTER_AUTH_SECRET`（≥32 字符）、`ENCRYPTION_KEY`（64 位十六进制）与 `INTERNAL_SERVICE_TOKEN`（≥32 字符）。

### 方式二：本地源码开发启动

- **必需依赖**：macOS 或 Linux、Node.js `>= 22.19.0`、pnpm `11.x`、Docker Compose（PostgreSQL 17）
- **可选能力**：Python 3.12+、常用安全 CLI（`nmap` / `httpx` / `nuclei` / `ffuf` / `semgrep` 等）及取证/报告依赖（`playwright` / `libreoffice` 等），详见 [宿主机能力与环境建议](docs/HOST-CAPABILITIES.md)。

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

## 技术架构与仓库结构

```mermaid
flowchart LR
    A["1. 项目建档与授权<br/>目标范围 · 资料库 · 操作约束"] --> B["2. 多 Agent 协同评估<br/>主控编排 · 并行侦察/审计/验真<br/>CLI · Playwright MCP · 联网检索"]
    B --> C["3. 知识与证据沉淀<br/>资产/探索双图谱 · 情报库<br/>漏洞台账 · 报文/截图自动归档"]
    C --> D["4. 报告工作台交付<br/>套用企业 Word 模板 · AI 协作修订<br/>自动图表 · 导出 Word / PDF"]
```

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

## 常用脚本与文档

```sh
pnpm typecheck                  # 全量 TypeScript 类型检查
pnpm build                      # 类型检查与前端生产构建
pnpm test                       # 单元测试
pnpm defaults:sync              # 将本地调优后的 Agent / Skill 回写至 defaults/ 基线
```

- [贡献指南（CONTRIBUTING.md）](CONTRIBUTING.md)
- [安全策略与漏洞披露（SECURITY.md）](SECURITY.md)
- [宿主机能力与环境建议](docs/HOST-CAPABILITIES.md)
- [本地 API 接入文档](docs/API-INTEGRATION.md)
- [业务接口索引](docs/API-ENDPOINTS.md) · [OpenAPI 规范](docs/openapi.json)

---

## 许可与免责声明

本项目基于 **Apache-2.0** 协议开源，详见 [LICENSE](LICENSE)。使用、修改与再分发须遵守该协议条款。

**SecDeck 是一款安全评估与渗透测试工作台，仅可用于你拥有、受你控制或已获得明确书面授权的目标。** 下面的使用准则是法律合规提醒与安全使用指引，**不构成 Apache-2.0 之外的额外许可限制**——Apache-2.0 授予你按协议自由使用与修改本软件的权利，而对未授权目标进行测试在绝大多数司法辖区本身即属违法，与本项目许可条款无关。

### 允许使用范围
- 对**你自有或受你控制**的系统，以及已获得**明确书面授权**的目标进行安全评估、渗透测试与代码审计；
- 组织内部的安全自查、开发 / 测试 / 预发布环境的授权验证与防御加固；
- 阅读、学习、研究本项目源码，以及在本地靶场或隔离实验环境中进行技术验证；
- 合法合规的安全研究、教学与学术用途。

### 禁止事项
- **严禁对任何未获授权的系统、网站、网络或在线服务发起扫描、探测、利用或攻击**；
- 严禁用于非法入侵、数据窃取、勒索、拒绝服务（DoS/DDoS）或任何破坏性、违法犯罪活动；
- 严禁利用本工具从事违反所在国家 / 地区法律法规的行为。

### 合规责任
在进行任何安全测试前，使用者须自行取得目标所有者的合法授权，严格控制测试范围（Scope）与操作风险，并遵守所在国家 / 地区关于网络安全、数据保护与计算机犯罪的全部法律法规。因使用本项目产生的一切法律责任与后果，均由使用者自行承担。

### 免责声明
本项目按“现状（AS IS）”提供，不附带任何明示或默示的担保（包括但不限于适销性、特定用途适用性或不侵权的默示担保）。作者及贡献者不对使用本工具所导致的任何直接或间接损失、数据丢失、业务中断、系统损坏或法律纠纷承担责任。下载、安装或使用本项目，即表示你已阅读、理解并同意上述全部条款。
