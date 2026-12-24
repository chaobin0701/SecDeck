# SentinelForge PRO 宿主机能力与环境建议

本文档沉淀了 **SentinelForge PRO（简称 SF）** 在宿主机上的运行依赖划分、推荐安装的渗透/审计/报告能力库清单，以及 SF 如何自动探测并将这些能力注入给 AI Agent。

> **核心原则**：SF 本身只强依赖 **Node.js + pnpm + PostgreSQL** 即可启动；其余 Python、渗透 CLI、报告排版与取证库均属于**“非强依赖但强烈推荐”**的增强能力——**装了会自动识别并注入给 AI，未装也不会报错或占用额外 Prompt Token**。

---

## 一、依赖分层总览

| 层级 | 说明 | 是否必需 | 缺失影响 |
| :--- | :--- | :--- | :--- |
| **L1：核心运行依赖** | Node.js `>= 22.19.0`、pnpm `11.x`、Docker / PostgreSQL 17 | **必需** | 平台无法构建或启动 |
| **L2：通用基础能力** | Python 3.12+ 独立虚拟环境、`uv`、`rg`、`fd`、`jq`、`yq`、`curl`、`git` | **强烈推荐** | 失去高效率检索、结构化解析与脚本执行环境 |
| **L3：Web / API 渗透能力** | `nmap`、`httpx`、`nuclei`、`ffuf`、`katana`、`sqlmap`、`mitmdump`、`semgrep`、`gitleaks` 及 Python/Node 渗透库 | **按场景推荐** | Agent 只能退化为手写 `curl` / 基础脚本，探测与验真效率明显下降 |
| **L4：报告与取证输出能力** | `pandoc`、`typst`、`libreoffice`、`mmdc`、`marp`、`docxtpl`、`weasyprint`、`playwright`、`sharp` 等 | **按场景推荐** | 只能交付纯 Markdown/JSON，难以直接输出排版规范的 Word/PDF/PPT 与脱敏截图 |

---

## 二、推荐安装的能力清单

### 1. Python 能力（独立环境，推荐 Python 3.12+）

SF 核心服务使用 TypeScript/Node.js，**不强依赖 Python**；但在实际安全评估与报告交付中，AI 编写 PoC、批量接口探测、加解密、生成 Word/PDF/Excel 报告几乎都会优先使用 `python3`。

- **环境建议**：在生产服务器使用独立虚拟环境（如 `/opt/sentinelforge/venv`），并将 `/opt/sentinelforge/venv/bin` 置于 `PATH` 最前，避免系统自带旧版本 Python 与工具包冲突。
- **推荐库清单**：
  - **Web / API 渗透与审计**：
    - `httpx[http2]`（HTTP/2 异步发包与精细报文控制）、`requests`、`aiohttp`
    - `beautifulsoup4`、`lxml`、`pyyaml`、`dnspython`
    - `pyjwt`（JWT 解析与签名测试）、`pycryptodome`、`cryptography`（AES/RSA 等加解密 PoC）
    - `sarif-om`（输出标准化 SARIF 漏洞结果）
  - **报告生成与文档解析（不限格式）**：
    - Word / PPT / Excel：`docxtpl`（Jinja2 模板填表，最稳）、`python-docx`、`python-pptx`、`openpyxl`、`xlsxwriter`
    - PDF 生成与提取：`weasyprint`（HTML/CSS 转分页 PDF）、`reportlab`、`pymupdf`（`fitz`）、`pdfplumber`
    - 图表与图像处理：`matplotlib`、`pillow`（截图裁剪/水印/脱敏）、`pandas`、`markdown`

### 2. Node.js 扩展能力

SF 运行本身已依赖 Node.js `>= 22.19.0`，在宿主机额外预装少量全局库可显著增强前端逆向与浏览器取证能力：

- **取证截图与 HTML → PDF**：`playwright`（配合 Chromium 无头浏览器，兼顾漏洞页面取证截图与高保真 HTML 转 PDF）
- **截图脱敏与标注**：`sharp`（对敏感 Token/IP/手机号自动模糊打码、画框标注、压缩体积）
- **前端 JS 与 API 文档审计**：`js-beautify`、`webcrack`（Webpack/混淆 JS 解包）、`@apidevtools/swagger-parser`（OpenAPI/Swagger 规范解析）
- **图表与演示文稿 CLI**：`@mermaid-js/mermaid-cli`（`mmdc`，攻击链/拓扑图渲染）、`@marp-team/marp-cli`（`marp`，Markdown 转 PPTX/PDF）

### 3. CLI 工具（按场景分类）

#### Web / API 渗透（主力推荐）
- **资产与 Web 侦察**：`nmap`、`httpx`（ProjectDiscovery）、`subfinder`、`dnsx`、`katana`（支持 JS 解析爬虫）
- **漏洞与模糊探测**：`nuclei`（需配置固定模板目录）、`ffuf`、`sqlmap`、`interactsh-client`（SSRF/XXE/盲注 OOB 外带验证）
- **API 与协议代理**：`mitmdump`（脚本化抓包重放）、`websocat`（WebSocket 测试）、`grpcurl`（gRPC 测试）
- **代码与密钥审计**：`semgrep`、`gitleaks`、`rg`、`fd`、`jq`、`yq`

#### 报告与取证输出
- `pandoc`（Markdown ↔ Word/HTML/PDF）
- `typst`（轻量级高速中文 PDF 排版引擎）
- `libreoffice` / `soffice`（无头将 Word/PPT 转 PDF，配合 `pymupdf`/`pdfplumber` 让 AI 自检排版）
- `fonts-noto-cjk`（Linux 服务器必须安装的中文字体，防止 PDF 与图表中文乱码）

#### 可选扩展（移动端 / 流量）
- `jadx`、`apktool`、`tshark`、`impacket`（仅在做 Android 逆向、PCAP 分析或内网评估时按需安装）

---

## 三、SF 如何自动探测与注入给 AI

SF 已内置完整的「**探测 → 体检展示 → 动态注入**」闭环，无需人工在提示词里硬编码工具清单：

1. **目录定义**：[apps/api/src/core-prompt.ts](../apps/api/src/core-prompt.ts) 维护了宿主机 CLI 目录（`HOST_CLI_CATALOG`）与推荐 Python/Node 能力库清单（`HOST_PYTHON_LIBS` / `HOST_NODE_LIBS`）。
2. **Runtime 轻量探测与缓存**：[apps/runtime/src/host-jobs.ts](../apps/runtime/src/host-jobs.ts) 通过 `/internal/capabilities` 探测 `PATH` 中的可执行文件，并使用内存缓存的批量检测检查 Python（`importlib.util.find_spec`）和 Node（`require.resolve`）库是否就绪。
3. **环境变量透传**：由于 Runtime 会将子进程 `HOME` 重定向到当前会话目录，[apps/runtime/src/host-environment.ts](../apps/runtime/src/host-environment.ts) 会透传 `PLAYWRIGHT_BROWSERS_PATH`、`NUCLEI_TEMPLATES_DIR` 和 `NODE_PATH`，确保子进程能直接复用宿主机预装浏览器、模板与全局包。
4. **按分类动态注入 Prompt**：[apps/api/src/context-composer.ts](../apps/api/src/context-composer.ts) 在每次运行前将**实际已就绪**的 CLI（按 Web 安全、API 与协议、资产与流量、代码审计、报告与取证等分类）和 Python/Node 预装库注入 `<platform>` 的 `运行时说明` 中。未安装的工具不会写入上下文。
5. **后台可视化体检**：工作台「系统管理 → 工具管理」页会实时展示上述宿主机 CLI 的探测结果与版本状态。

---

## 四、快速部署与环境体检

仓库已在 `deploy/provision/` 提供面向 Debian/Ubuntu 服务器的模块化脚本（幂等执行，不修改未选择的模块）：

```bash
# 1. 安装基础环境 + Web/API 渗透 + 报告输出能力（推荐默认组合）
sudo bash deploy/provision/install.sh --modules base,web-api,report

# 如需额外包含移动端/流量/内网工具，可追加 extra
sudo bash deploy/provision/install.sh --modules base,web-api,report,extra

# 2. 只读体检：检查核心依赖、CLI、Python 库和 Node 库的就绪状态
bash deploy/provision/check-env.sh
```

若使用 systemd 托管 Runtime，参考 [deploy/systemd/sentinelforge-runtime.service](../deploy/systemd/sentinelforge-runtime.service) 中已配置好的 `PATH`、`PLAYWRIGHT_BROWSERS_PATH`、`NUCLEI_TEMPLATES_DIR` 与 `NODE_PATH`。
