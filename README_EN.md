<div align="center">

<img src="public/assets/secdeck/secdeck-icon.svg" alt="SecDeck Logo" width="108" height="108" />

# SecDeck

**AI-Powered Security Assessment, Penetration Testing & Risk Governance Workbench**

[![License](https://img.shields.io/badge/License-Apache_2.0-0369a1.svg)](LICENSE)
[![CI](https://img.shields.io/badge/CI-GitHub_Actions-2088ff?logo=githubactions&logoColor=white)](.github/workflows/ci.yml)
[![React 19](https://img.shields.io/badge/React-19-0369a1?logo=react&logoColor=white)](https://react.dev/)
[![Fastify](https://img.shields.io/badge/Fastify-API-0f172a?logo=fastify&logoColor=white)](https://fastify.dev/)
[![PostgreSQL 17](https://img.shields.io/badge/PostgreSQL-17-336791?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

[简体中文](README.md) | **English**

</div>

---

> **Authorized Use Only**: SecDeck is designed exclusively for **authorized** security assessments, penetration testing, code auditing, and defensive research. Please read [SECURITY.md](SECURITY.md) before using this project.

**SecDeck** is a fully self-hostable AI security assessment workbench. It brings together a **Web Workbench**, **Multi-Agent Orchestration**, **Real Tool Execution**, **Persistent Evidence & Intelligence Management**, and an **AI Report Workbench** into one closed loop—helping security teams move past fragile chat sessions, repetitive blind scanning, and manual report assembly.

---

## Screenshots

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/dialogue.png" alt="Main Dialogue and Multi-Agent Execution" />
      <br />
      <strong>Dialogue & Multi-Agent Execution</strong> (Durable runs · Side-chat · Token cache telemetry)
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/exploration-graph.png" alt="Dual Exploration Graph" />
      <br />
      <strong>Dual Exploration Graph</strong> (Visualized goals, hypotheses, facts & proven vulnerabilities)
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/assets/finding-detail.png" alt="Structured Vulnerability Detail" />
      <br />
      <strong>Finding Ledger & Evidence</strong> (Structured repro steps · Triage · Targeted AI follow-up)
    </td>
    <td align="center" width="50%">
      <img src="docs/assets/report-workbench.png" alt="AI Report Workbench" />
      <br />
      <strong>AI Report Workbench</strong> (AI drafting · Live template preview · Auto-charts & Word/PDF export)
    </td>
  </tr>
</table>

---

## Why SecDeck?

| Pain Points in Generic AI Chats / Manual Testing | How SecDeck Solves Them |
| :--- | :--- |
| Long-running assessments time out or lose context across turns | **Durable execution + automatic retries + live mid-run Steering + Side Questions** without interrupting the main agent |
| Repeatedly probing already-tested paths with no project memory | **Dual-Graph state machine + compression-immune Intelligence Vault**, tracking `unexplored / testing / confirmed / ruled_out` across sessions |
| Evidence screenshots and raw HTTP traffic scattered locally | **Automatic archiving** of raw evidence & browser screenshots, paired with an **AI Report Workbench** supporting custom `.docx` templates and Word/PDF export |
| Hard to deploy securely or enforce authorization boundaries in a team | **100% self-hosted deployment + Target Scope enforcement + High-risk human approval + RBAC, audit logs & FinOps dashboard** |

---

## End-to-End Workflow

```mermaid
flowchart LR
    A["1. Project & Scope Setup<br/>Allowed Targets · Knowledge Files · Guardrails"] --> B["2. Multi-Agent Assessment<br/>Lead Orchestrator · Parallel Recon / Audit / PoC<br/>Security CLIs · Playwright MCP · Web Search"]
    B --> C["3. Knowledge & Evidence<br/>Asset & Exploration Graphs · Intel Vault<br/>Finding Ledger · Auto-Archived Evidence"]
    C --> D["4. Report Workbench<br/>Enterprise Word Templates · AI Revision<br/>Auto-Charts · Word / PDF Export"]
```

---

## Key Highlights

### 1. Controllable Multi-Agent Execution
- **Lead + Specialist Sub-Agents**: Orchestrate parallel reconnaissance, source/frontend code auditing, and vulnerability verification agents with centralized deduplication and review.
- **Human-in-the-Loop Without Interruptions**: Pause, resume, cancel, **Steer** running tasks mid-flight, or open a **Side Question** panel (with full SSE streaming) to inspect details or verify hypotheses without derailing the main session.
- **Adaptive Reasoning & Resilience**: Switch reasoning effort (`Off / Light / Balanced / Deep`) on the fly, with automatic sub-agent cost throttling and automatic retry on transient upstream failures.

### 2. Dual Exploration Graph & Compression-Immune Intel Vault
- **Asset + Exploration Graphs**: Track endpoints and security hypotheses visually (`unexplored → testing → confirmed / ruled_out / blocked`) to avoid duplicate probes and seamlessly resume across sessions.
- **Project Intelligence Vault**: High-value credentials, tokens, and pivot clues are stored independently and remain **immune to context compaction** throughout multi-round assessments.

### 3. Precision Context & Collaboration
- **Select-to-Quote & `@` Mentions**: Highlight any text in AI responses or report previews to quote into the composer; use `@` to attach project findings, facts, reports, uploaded files, or Skills directly.
- **Shared Project Knowledge Base**: Uploaded binaries, source archives, PCAPs, or docs (up to 500 MiB per file) are mounted read-only into all session workspaces under the project.

### 4. Open Model, Skill & MCP Ecosystem
- **14+ Built-in Model Provider Presets**: Connect OpenAI, Anthropic, Gemini, DeepSeek, OpenRouter, Ollama, DashScope, Zhipu, Kimi, Volcengine, and Azure OpenAI out of the box.
- **Auto-Discovering & Self-Healing MCP**: Native support for `stdio`, `Streamable HTTP`, and `SSE` transports with idle `stdio` hibernation, health checks, transparent reconnection, and seamless Playwright browser verification.
- **Ready-to-Use `defaults/` Baseline**: Ships with curated Agent roles and security Skills auto-imported on first boot, plus automatic host security CLI discovery.

### 5. AI Report Workbench & Evidence Archiving
- **Automatic Evidence Archiving**: Large command outputs, raw HTTP requests/responses, and screenshots are automatically archived per finding for full auditability.
- **Split-Pane AI Report Workbench**: Upload custom corporate `.docx` templates, let AI draft and revise sections on the left, preview rendered Markdown + cover fields + auto-generated risk/attack-path charts on the right, detect new project findings since the last draft, and export to Word or PDF.

### 6. Enterprise Governance & FinOps
- **Target Scope & Approval Policies**: Enforce `allowedTargets` at the tool gateway and switch per-session between `Full Access`, `Smart Approval`, and `Ask Approval`.
- **RBAC, Audit Logs & Cost Visibility**: Fine-grained role permissions, full audit trail, token cache hit-rate telemetry, and workspace vs. personal views across dashboards.

---

## Quick Start

### Option 1: One-Command Docker Compose (Recommended)

Start PostgreSQL 17, API/Web, and Durable Runtime with a single command:

```sh
git clone https://github.com/chaobin0701/SecDeck.git
cd SecDeck

# For production, override default secrets via .env first
docker compose up -d --build
```

Open <http://localhost:3000>, initialize your administrator account on first launch, and add your LLM provider API key under **System Management → Model Providers**.

> **Security Note**: Before exposing in production, set strong random values in `.env` for `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET` (≥32 chars), `ENCRYPTION_KEY` (64 hex chars), and `INTERNAL_SERVICE_TOKEN` (≥32 chars).

### Option 2: Local Development Setup

- **Requirements**: macOS or Linux, Node.js `>= 22.19.0`, pnpm `11.x`, Docker Compose (PostgreSQL 17)
- **Optional**: Python 3.12+, security CLIs (`nmap`, `httpx`, `nuclei`, `ffuf`, `semgrep`), and report/browser dependencies (`playwright`, `libreoffice`). See [Host Capabilities Guide](docs/HOST-CAPABILITIES.md).

```sh
pnpm install --frozen-lockfile
pnpm setup
pnpm db:up
pnpm db:migrate
pnpm dev
```

| Service | Default URL | Description |
| :--- | :--- | :--- |
| Web UI | http://127.0.0.1:5173 | Vite dev server (proxies `/api` & `/health`) |
| API Server | http://localhost:3000 | Fastify API, RBAC, and Tool Gateway |
| Runtime | http://127.0.0.1:3100 | Durable execution & multi-agent runtime |
| Swagger UI | http://localhost:3000/api/docs | Interactive OpenAPI documentation |
| Health Check | http://localhost:3000/health/ready | API & PostgreSQL readiness probe |

---

## Repository Structure

> Note: The product brand is **SecDeck**; internal workspace packages use the `@sentinelforge/*` npm scope.

```text
SecDeck/
├── src/                  # React 19 + Vite 8 + Tailwind CSS 4 frontend
├── apps/
│   ├── api/              # Fastify API, Tool Gateway, orchestration & governance
│   └── runtime/          # Pi Durable Runtime (durable runs, sub-agents & SSE)
├── packages/
│   ├── contracts/        # Zod contracts, schemas & runtime defaults
│   ├── core/             # Scope validation, rules & sensitive-data redaction
│   ├── database/         # PostgreSQL 17 + Drizzle ORM schema & migrations
│   ├── pi-adapter/       # Pi Durable adapter layer
│   ├── shared/           # Workspace utilities, crypto & internal auth
│   └── tool-registry/    # Built-in tool definitions & output schemas
├── defaults/             # Bundled Agent & Skill presets
├── presets/core/         # Core system prompt baselines
├── deploy/               # Modular host provisioning scripts & systemd templates
├── infra/                # Local dev PostgreSQL Docker Compose
├── scripts/              # Setup, preset sync & config bundle tools
└── docs/                 # Host guide, API docs, OpenAPI specs & screenshots
```

---

## Contributing & Security

- [Contributing Guide](CONTRIBUTING.md)
- [Security Policy & Authorized Use](SECURITY.md)
- [Apache-2.0 License](LICENSE)
- [Host Capabilities Guide](docs/HOST-CAPABILITIES.md)
- [API Integration Guide](docs/API-INTEGRATION.md)
- [OpenAPI Specification](docs/openapi.json)
