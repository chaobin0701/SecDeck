#!/usr/bin/env bash
set -uo pipefail

# SentinelForge PRO 宿主机能力体检脚本（只读，不修改环境）

export PATH="/opt/sentinelforge/venv/bin:/opt/sentinelforge/npm-global/bin:/opt/sentinelforge/bin:$PATH"
export NODE_PATH="${NODE_PATH:-/opt/sentinelforge/npm-global/lib/node_modules}"

check_cmd() {
  local label="$1"
  local cmd="$2"
  if command -v "$cmd" >/dev/null 2>&1; then
    printf "  [OK]   %-20s -> %s\n" "$label" "$(command -v "$cmd")"
  else
    printf "  [MISS] %-20s\n" "$label"
  fi
}

check_py() {
  local pkg="$1"
  if python3 -c "import $pkg" >/dev/null 2>&1; then
    printf "  [OK]   %-20s\n" "$pkg"
  else
    printf "  [MISS] %-20s\n" "$pkg"
  fi
}

check_node() {
  local pkg="$1"
  if node -e "require.resolve('$pkg')" >/dev/null 2>&1; then
    printf "  [OK]   %-28s\n" "$pkg"
  else
    printf "  [MISS] %-28s\n" "$pkg"
  fi
}

echo "=== 核心依赖 (项目运行必需) ==="
check_cmd "node (>=22.19)" "node"
check_cmd "pnpm" "pnpm"
check_cmd "docker" "docker"

echo ""
echo "=== 通用与基础 CLI ==="
for c in python3 uv rg fd jq yq curl git; do
  check_cmd "$c" "$c"
done

echo ""
echo "=== Web / API 渗透与代码审计 CLI ==="
for c in nmap httpx subfinder dnsx katana nuclei ffuf sqlmap interactsh-client mitmdump websocat grpcurl semgrep gitleaks; do
  check_cmd "$c" "$c"
done

echo ""
echo "=== 报告生成与取证 CLI ==="
for c in pandoc typst soffice mmdc marp playwright-mcp; do
  check_cmd "$c" "$c"
done

echo ""
echo "=== Python 能力库 ($(command -v python3 || echo 'not found')) ==="
if command -v python3 >/dev/null 2>&1; then
  for p in httpx requests aiohttp bs4 lxml jwt Crypto cryptography yaml dns sarif_om docxtpl docx pptx openpyxl xlsxwriter weasyprint reportlab fitz pdfplumber matplotlib PIL pandas markdown; do
    check_py "$p"
  done
else
  echo "  [SKIP] 未检测到 python3"
fi

echo ""
echo "=== Node.js 能力库 ==="
if command -v node >/dev/null 2>&1; then
  for n in playwright sharp js-beautify webcrack @apidevtools/swagger-parser; do
    check_node "$n"
  done
else
  echo "  [SKIP] 未检测到 node"
fi
