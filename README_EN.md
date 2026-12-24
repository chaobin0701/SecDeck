<div align="center">

<img src="public/assets/secdeck/secdeck-icon.svg" alt="SecDeck Logo" width="104" height="104" />

# SecDeck

**AI-Powered Security Assessment, Penetration Testing & Risk Governance Workbench**

Multi-Agent Orchestration · Dual Exploration Graph · Human-in-the-Loop · Template-Driven Report Delivery

[简体中文](README.md) | **English**

[![License](https://img.shields.io/badge/License-Apache_2.0-0369a1.svg)](LICENSE)
[![CI](https://img.shields.io/badge/CI-GitHub_Actions-2088ff?logo=githubactions&logoColor=white)](.github/workflows/ci.yml)
[![React 19](https://img.shields.io/badge/React-19-0369a1?logo=react&logoColor=white)](https://react.dev/)
[![Fastify](https://img.shields.io/badge/Fastify-API-0f172a?logo=fastify&logoColor=white)](https://fastify.dev/)
[![PostgreSQL 17](https://img.shields.io/badge/PostgreSQL-17-336791?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

<img src="docs/assets/dialogue.png" alt="SecDeck Dialogue and Multi-Agent Execution" width="880" />

</div>

---

> **Authorized Use Only**: SecDeck is designed exclusively for **authorized** security assessments, penetration testing, and defensive research. Please read the [License & Disclaimer](#license--disclaimer) below and [SECURITY.md](SECURITY.md) before use.

## Overview

**SecDeck** is a fully self-hostable AI security assessment workbench that unifies a **Web Workbench**, **Multi-Agent Orchestration**, **Real Tool Execution**, **Dual-Graph Knowledge Tracking**, **Automatic Evidence Archiving**, and an **AI Report Workbench** into a single end-to-end workflow.

Unlike fragile chat wrappers that lose context mid-run or stop at raw scanner output, SecDeck focuses on **controllable long-running assessments** and **deliverable-grade output**—turning every verified finding into structured reproduction steps, archived evidence, and client-ready Word/PDF reports.

---

## Key Highlights

### 1. Controllable Multi-Agent Execution
- **Lead + Specialist Sub-Agents**: Orchestrate parallel reconnaissance, source/frontend code auditing, and vulnerability verification agents with centralized deduplication and review.
- **Human-in-the-Loop Without Interruptions**: Backed by a Durable Runtime with automatic retries; pause, resume, **Steer** running tasks mid-flight, or open a **Side Question** panel (full SSE streaming + independent history) without disrupting the main session.
- **Adaptive Reasoning & Cost Visibility**: Switch reasoning effort (`Off / Light / Balanced / Deep`) on the fly, with automatic sub-agent throttling and live turn, step, and prompt-cache hit telemetry.

### 2. Dual Exploration Graph & Compression-Immune Intelligence Vault
- **Asset + Exploration Graphs**: Visually track endpoints, goals, hypotheses, facts, and proven vulnerabilities (`unexplored → testing → confirmed / ruled_out / blocked`), preventing duplicate probes and enabling seamless cross-session resumption.
- **Compression-Immune Intel Vault**: Credentials, tokens, and critical pivot clues captured during testing are stored independently and remain **immune to context compaction** across long multi-round engagements.

<div align="center">
<img src="docs/assets/exploration-graph.png" alt="SecDeck Dual Exploration Graph" width="880" />
</div>

### 3. Evidence-Driven Finding Ledger & Targeted Follow-Up
- **Structured Findings & Auto-Archived Evidence**: Every finding records severity, target endpoint, structured reproduction steps, verification evidence, and discovery lineage; raw HTTP traffic and browser screenshots are archived automatically for full auditability.
- **Select-to-Quote & `@` Mentions**: Quote any text from AI replies or reports into the composer, and use `@` to attach findings, facts, reports, uploaded files (up to 500 MiB/file mounted read-only across project sessions), or Skills.

<div align="center">
<img src="docs/assets/finding-detail.png" alt="SecDeck Finding Ledger and Evidence Detail" width="880" />
</div>

### 4. Split-Pane AI Report Workbench & Corporate `.docx` Templates
- **Bring Your Own Word Templates**: Upload existing corporate or client `.docx` templates and drive full drafting, cover-field completion, and section revisions via AI chat on the left.
- **Live Preview, Auto-Charts & Drift Detection**: Preview rendered Markdown and table of contents on the right, auto-generate risk distribution and attack-path diagrams, detect new project findings since the last draft, and export directly to Word or PDF.

<div align="center">
<img src="docs/assets/report-workbench.png" alt="SecDeck AI Report Workbench" width="880" />
</div>

### 5. Open Model / Skill / MCP Ecosystem & Enterprise Governance
- **14+ Provider Presets & Self-Healing MCP**: Connect OpenAI, Anthropic, Gemini, DeepSeek, OpenRouter, Ollama, DashScope, Zhipu, Kimi, Volcengine, and Azure OpenAI out of the box; native `stdio`, `Streamable HTTP`, and `SSE` MCP support with idle hibernation, health checks, transparent reconnection, and Playwright browser verification.
- **Scope Guardrails & FinOps**: Enforce `allowedTargets` at the tool gateway, toggle per-session approval policies (`Full Access / Smart Approval / Ask Approval`), and manage teams with fine-grained RBAC, audit logs, and usage dashboards.

---

## Quick Start

### Option 1: One-Command Docker Compose (Recommended)

Start PostgreSQL 17, Durable Runtime, and API/Web with a single command:

```sh
git clone https://github.com/chaobin0701/SecDeck.git
cd SecDeck

# For production, override default secrets via .env first
docker compose up -d --build
```

Open <http://localhost:3000>, initialize your administrator account on first launch (bundled `defaults/` Agents & Skills are imported automatically), and configure your LLM provider API key under **System Management → Model Providers**.

> **Security Note**: Before deploying in production, configure strong random values in `.env` for `POSTGRES_PASSWORD`, `BETTER_AUTH_SECRET` (≥32 chars), `ENCRYPTION_KEY` (64 hex chars), and `INTERNAL_SERVICE_TOKEN` (≥32 chars).

### Option 2: Local Development Setup

- **Requirements**: macOS or Linux, Node.js `>= 22.19.0`, pnpm `11.x`, Docker Compose (PostgreSQL 17)
- **Optional**: Python 3.12+, security CLIs (`nmap`, `httpx`, `nuclei`, `ffuf`, `semgrep`), and browser/report tools (`playwright`, `libreoffice`). See [Host Capabilities Guide](docs/HOST-CAPABILITIES.md).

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

## Architecture & Repository Structure

```mermaid
flowchart LR
    A["1. Project & Scope Setup<br/>Allowed Targets · Knowledge Files · Guardrails"] --> B["2. Multi-Agent Assessment<br/>Lead Orchestrator · Parallel Recon / Audit / PoC<br/>Security CLIs · Playwright MCP · Web Search"]
    B --> C["3. Knowledge & Evidence<br/>Asset & Exploration Graphs · Intel Vault<br/>Finding Ledger · Auto-Archived Evidence"]
    C --> D["4. Report Workbench<br/>Enterprise Word Templates · AI Revision<br/>Auto-Charts · Word / PDF Export"]
```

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

## Docs & Contributing

- [Contributing Guide](CONTRIBUTING.md)
- [Security Policy & Vulnerability Disclosure](SECURITY.md)
- [Host Capabilities Guide](docs/HOST-CAPABILITIES.md)
- [API Integration Guide](docs/API-INTEGRATION.md)
- [API Endpoints](docs/API-ENDPOINTS.md) · [OpenAPI Specification](docs/openapi.json)

---

## License & Disclaimer

This project is open-sourced under the **Apache-2.0** license; see [LICENSE](LICENSE) for full terms. Any use, modification, or redistribution must comply with that license.

**SecDeck is a security assessment and penetration testing workbench intended solely for systems you own, control, or have explicit written authorization to test.** The usage guidelines below serve as a legal compliance reminder and safe-use notice, and **do not constitute additional license restrictions beyond Apache-2.0**—testing unauthorized targets is illegal in most jurisdictions regardless of software licensing.

### Permitted Use
- Security assessments, penetration testing, and code auditing on systems **you own or control**, or targets for which you have obtained **explicit written authorization**;
- Internal organizational security reviews and authorized testing in development, staging, or pre-production environments;
- Reading, studying, and researching the source code, and verifying techniques in local labs or isolated testbeds;
- Lawful security research, education, and academic purposes.

### Prohibited Use
- **Scanning, probing, exploiting, or attacking any unauthorized system, website, network, or online service is strictly prohibited**;
- Any use for unauthorized intrusion, data theft, ransomware, denial of service (DoS/DDoS), or other destructive or unlawful activities is strictly prohibited;
- Any use that violates applicable local, national, or international laws and regulations is strictly prohibited.

### Compliance Responsibility
Before conducting any security testing, users are solely responsible for obtaining lawful authorization from the target owner, strictly enforcing scope and operational safeguards, and complying with all applicable cybersecurity, data protection, and computer crime laws. Users bear sole legal responsibility for all consequences arising from their use of this software.

### Disclaimer
This project is provided **"AS IS"**, without warranty of any kind, express or implied, including but not limited to warranties of merchantability, fitness for a particular purpose, or non-infringement. The authors and contributors shall not be liable for any direct or indirect damages, data loss, business interruption, system damage, or legal disputes resulting from the use of this software. By downloading, installing, or using this project, you acknowledge that you have read, understood, and agreed to all terms above.
