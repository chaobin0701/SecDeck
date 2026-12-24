#!/usr/bin/env bash
set -euo pipefail

# SentinelForge PRO 宿主机能力模块化安装脚本 (Ubuntu/Debian Linux)
# 用法:
#   sudo bash deploy/provision/install.sh --modules base,web-api,report
#   sudo bash deploy/provision/install.sh --modules base,web-api,report,extra

SF_OPT_DIR="${SF_OPT_DIR:-/opt/sentinelforge}"
SF_BIN_DIR="${SF_BIN_DIR:-$SF_OPT_DIR/bin}"
SF_VENV_DIR="${SF_VENV_DIR:-$SF_OPT_DIR/venv}"
SF_NPM_DIR="${SF_NPM_DIR:-$SF_OPT_DIR/npm-global}"
SF_NUCLEI_TEMPLATES="${SF_NUCLEI_TEMPLATES:-$SF_OPT_DIR/nuclei-templates}"
SF_PW_BROWSERS="${SF_PW_BROWSERS:-$SF_OPT_DIR/playwright-browsers}"
MODULES="base,web-api,report"

usage() {
  cat <<'EOF'
SentinelForge PRO 宿主机能力安装脚本

选项:
  --modules <list>   逗号分隔的模块列表 (默认: base,web-api,report)
                     可选值: base, web-api, report, extra
  -h, --help         显示帮助信息
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --modules)
      MODULES="${2:-}"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "未知参数: $1" >&2
      usage
      exit 1
      ;;
  esac
done

if [[ "$(uname -s)" != "Linux" ]]; then
  echo "当前脚本面向 Linux 部署环境 (Debian/Ubuntu)。macOS 请使用 Homebrew / uv / npm 手动按需安装。" >&2
  exit 1
fi

if ! command -v apt-get >/dev/null 2>&1; then
  echo "未检测到 apt-get，当前仅自动支持 Debian/Ubuntu 系发行版。" >&2
  exit 1
fi

has_module() {
  [[ ",$MODULES," == *",$1,"* ]]
}

ARCH="$(uname -m)"
case "$ARCH" in
  x86_64|amd64) GO_ARCH="amd64"; PD_ARCH="amd64" ;;
  aarch64|arm64) GO_ARCH="arm64"; PD_ARCH="arm64" ;;
  *)
    echo "暂不支持的架构: $ARCH" >&2
    exit 1
    ;;
esac

mkdir -p "$SF_BIN_DIR" "$SF_NPM_DIR" "$SF_NUCLEI_TEMPLATES" "$SF_PW_BROWSERS"

install_go_if_missing() {
  if command -v go >/dev/null 2>&1; then
    return 0
  fi
  local go_ver="1.23.4"
  local tarball="go${go_ver}.linux-${GO_ARCH}.tar.gz"
  local go_dl_base="${GO_DOWNLOAD_BASE:-https://go.dev/dl}"
  echo "[*] 安装 Go ${go_ver}..."
  if curl -fsSL --max-time 30 "${go_dl_base}/${tarball}" -o "/tmp/${tarball}"; then
    rm -rf /usr/local/go
    tar -C /usr/local -xzf "/tmp/${tarball}"
    rm -f "/tmp/${tarball}"
    export PATH="/usr/local/go/bin:$PATH"
  else
    echo "[!] 直接下载 Go 失败，尝试通过 apt 安装 golang-go..."
    apt-get install -y --no-install-recommends golang-go
  fi
}

install_go_tool() {
  local bin_name="$1"
  local pkg="$2"
  if [[ -x "$SF_BIN_DIR/$bin_name" ]] || command -v "$bin_name" >/dev/null 2>&1; then
    return 0
  fi
  install_go_if_missing
  echo "[*] 安装 Go 工具: $bin_name ($pkg)"
  GOPROXY="${GOPROXY:-https://proxy.golang.org,direct}" GOBIN="$SF_BIN_DIR" GOPATH="/tmp/sf-gopath" go install -v "$pkg" || \
    echo "[!] Go 工具 $bin_name 安装失败，已跳过"
}

ensure_venv() {
  if [[ ! -x "$SF_VENV_DIR/bin/python3" ]]; then
    echo "[*] 创建独立 Python 虚拟环境: $SF_VENV_DIR"
    python3 -m venv "$SF_VENV_DIR"
  fi
  "$SF_VENV_DIR/bin/pip" install --upgrade pip wheel setuptools >/dev/null
}

echo "[*] 更新 apt 索引..."
export DEBIAN_FRONTEND=noninteractive
apt-get update -y

if has_module "base"; then
  echo "=== [1/4] 安装基础运行时与通用 CLI (base) ==="
  apt-get install -y --no-install-recommends \
    ca-certificates curl wget git jq ripgrep fd-find unzip xz-utils \
    python3 python3-venv python3-pip build-essential

  # Debian/Ubuntu 中 fd 默认二进制名为 fdfind，创建统一软链 fd
  if command -v fdfind >/dev/null 2>&1 && [[ ! -e "$SF_BIN_DIR/fd" ]]; then
    ln -sf "$(command -v fdfind)" "$SF_BIN_DIR/fd"
  fi

  # 安装 yq
  if [[ ! -x "$SF_BIN_DIR/yq" ]] && ! command -v yq >/dev/null 2>&1; then
    echo "[*] 安装 yq..."
    if ! curl -fsSL --max-time 20 "https://github.com/mikefarah/yq/releases/latest/download/yq_linux_${PD_ARCH}" -o "$SF_BIN_DIR/yq"; then
      rm -f "$SF_BIN_DIR/yq"
      apt-get install -y --no-install-recommends yq || true
    else
      chmod +x "$SF_BIN_DIR/yq"
    fi
  fi

  ensure_venv

  # 安装 uv
  if ! command -v uv >/dev/null 2>&1 && [[ ! -x "$SF_BIN_DIR/uv" ]]; then
    echo "[*] 安装 uv..."
    if ! curl -LsSf --max-time 20 https://astral.sh/uv/install.sh | env UV_INSTALL_DIR="$SF_BIN_DIR" sh; then
      "$SF_VENV_DIR/bin/pip" install --upgrade uv || true
    fi
  fi
fi

if has_module "web-api"; then
  echo "=== [2/4] 安装 Web/API 渗透与代码审计能力 (web-api) ==="
  apt-get install -y --no-install-recommends nmap

  # Go 安全工具链
  install_go_tool "httpx" "github.com/projectdiscovery/httpx/cmd/httpx@latest"
  install_go_tool "subfinder" "github.com/projectdiscovery/subfinder/v2/cmd/subfinder@latest"
  install_go_tool "dnsx" "github.com/projectdiscovery/dnsx/cmd/dnsx@latest"
  install_go_tool "katana" "github.com/projectdiscovery/katana/cmd/katana@latest"
  install_go_tool "nuclei" "github.com/projectdiscovery/nuclei/v3/cmd/nuclei@latest"
  install_go_tool "interactsh-client" "github.com/projectdiscovery/interactsh/cmd/interactsh-client@latest"
  install_go_tool "ffuf" "github.com/ffuf/ffuf/v2@latest"
  install_go_tool "grpcurl" "github.com/fullstorydev/grpcurl/cmd/grpcurl@latest"
  install_go_tool "gitleaks" "github.com/zricethezav/gitleaks/v8@latest"

  # 同步 nuclei 模板到固定目录（避免 HOME 重定向导致找不到模板）
  if [[ -x "$SF_BIN_DIR/nuclei" ]]; then
    NUCLEI_TEMPLATES_DIR="$SF_NUCLEI_TEMPLATES" "$SF_BIN_DIR/nuclei" -update-templates -ud "$SF_NUCLEI_TEMPLATES" || true
  fi

  # websocat
  if [[ ! -x "$SF_BIN_DIR/websocat" ]] && ! command -v websocat >/dev/null 2>&1; then
    local_ws_arch="$([[ "$GO_ARCH" == "amd64" ]] && echo "x86_64" || echo "aarch64")"
    echo "[*] 安装 websocat..."
    curl -fsSL --max-time 20 "https://github.com/vi/websocat/releases/latest/download/websocat.${local_ws_arch}-unknown-linux-musl" \
      -o "$SF_BIN_DIR/websocat" && chmod +x "$SF_BIN_DIR/websocat" || rm -f "$SF_BIN_DIR/websocat"
  fi

  # Python 渗透与审计库
  ensure_venv
  "$SF_VENV_DIR/bin/pip" install --upgrade \
    "httpx[http2]" requests aiohttp beautifulsoup4 lxml \
    pyjwt pycryptodome cryptography pyyaml dnspython sarif-om \
    sqlmap semgrep mitmproxy

  # Node 前端逆向与 OpenAPI 解析能力
  if command -v npm >/dev/null 2>&1; then
    npm install -g --prefix "$SF_NPM_DIR" \
      js-beautify webcrack @apidevtools/swagger-parser
  fi
fi

if has_module "report"; then
  echo "=== [3/4] 安装报告生成与取证输出能力 (report) ==="
  apt-get install -y --no-install-recommends \
    pandoc libreoffice-writer libreoffice-impress libreoffice-calc \
    fonts-noto-cjk libpango-1.0-0 libpangocairo-1.0-0 libgdk-pixbuf-2.0-0 libffi-dev libcairo2

  # typst
  if [[ ! -x "$SF_BIN_DIR/typst" ]] && ! command -v typst >/dev/null 2>&1; then
    local_typst_arch="$([[ "$GO_ARCH" == "amd64" ]] && echo "x86_64" || echo "aarch64")"
    echo "[*] 安装 typst..."
    if curl -fsSL --max-time 25 "https://github.com/typst/typst/releases/latest/download/typst-${local_typst_arch}-unknown-linux-musl.tar.xz" \
      -o /tmp/typst.tar.xz; then
      tar -C /tmp -xJf /tmp/typst.tar.xz
      cp /tmp/typst-${local_typst_arch}-unknown-linux-musl/typst "$SF_BIN_DIR/typst"
      chmod +x "$SF_BIN_DIR/typst"
      rm -rf /tmp/typst.tar.xz /tmp/typst-${local_typst_arch}-unknown-linux-musl
    else
      rm -f /tmp/typst.tar.xz
      echo "[!] typst 下载超时，已跳过"
    fi
  fi

  # Python 报告与文档处理库
  ensure_venv
  "$SF_VENV_DIR/bin/pip" install --upgrade \
    docxtpl python-docx python-pptx openpyxl xlsxwriter \
    weasyprint reportlab pymupdf pdfplumber matplotlib pillow pandas markdown

  # Node 取证与出图能力（含官方 @playwright/mcp 无头浏览器服务）
  if command -v npm >/dev/null 2>&1; then
    npm install -g --prefix "$SF_NPM_DIR" \
      playwright @playwright/mcp sharp @mermaid-js/mermaid-cli @marp-team/marp-cli
    PLAYWRIGHT_BROWSERS_PATH="$SF_PW_BROWSERS" "$SF_NPM_DIR/bin/playwright" install chromium --with-deps || true
    chmod -R a+rX "$SF_PW_BROWSERS" || true
  fi
fi

if has_module "extra"; then
  echo "=== [4/4] 安装可选扩展能力 (extra: 移动端/流量/容器) ==="
  apt-get install -y --no-install-recommends tshark apktool || true
  ensure_venv
  "$SF_VENV_DIR/bin/pip" install --upgrade impacket || true
fi

# 统一生成 PATH 软链到 /usr/local/bin，便于非 systemd 交互会话使用
for bin in "$SF_BIN_DIR"/* "$SF_NPM_DIR/bin"/*; do
  [[ -e "$bin" ]] || continue
  ln -sf "$bin" "/usr/local/bin/$(basename "$bin")" || true
done

echo ""
echo "[✓] 安装完成。建议运行以下命令自检:"
echo "    bash deploy/provision/check-env.sh"
