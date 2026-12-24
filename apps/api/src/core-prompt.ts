import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { rootDirectory } from '@sentinelforge/shared/config';

export interface CorePromptBaseline {
  id: string;
  version: string;
  digest: string;
  systemPrompt: string;
  anchorPrompt: string;
}

export interface HostCliCatalogItem {
  name: string;
  label: string;
  category: 'runtime' | 'recon' | 'web' | 'api' | 'code' | 'report' | 'mobile' | 'utility';
  description: string;
  usageHint: string;
}

export interface HostLibCatalogItem {
  /** Importable module / package name (used for runtime detection). */
  module: string;
  /** Human-readable display name shown in prompt. */
  label: string;
  purpose: string;
}

export const HOST_PYTHON_LIBS: HostLibCatalogItem[] = [
  { module: 'httpx', label: 'httpx', purpose: 'HTTP/2 异步发包与报文构造' },
  { module: 'requests', label: 'requests', purpose: 'HTTP 请求与会话测试' },
  { module: 'aiohttp', label: 'aiohttp', purpose: '高并发异步探测' },
  { module: 'bs4', label: 'beautifulsoup4', purpose: 'HTML/XML 解析' },
  { module: 'jwt', label: 'pyjwt', purpose: 'JWT 解析与签名测试' },
  { module: 'Crypto', label: 'pycryptodome', purpose: 'AES/RSA 等加解密 PoC' },
  { module: 'cryptography', label: 'cryptography', purpose: '证书与密码学原语' },
  { module: 'yaml', label: 'pyyaml', purpose: 'YAML/OpenAPI 配置解析' },
  { module: 'dns', label: 'dnspython', purpose: 'DNS 记录解析' },
  { module: 'sarif_om', label: 'sarif-om', purpose: 'SARIF 标准化漏洞输出' },
  { module: 'docxtpl', label: 'docxtpl', purpose: 'Word 模板化报告生成' },
  { module: 'docx', label: 'python-docx', purpose: 'Word 文档编程生成' },
  { module: 'pptx', label: 'python-pptx', purpose: 'PPTX 演示文稿生成' },
  { module: 'openpyxl', label: 'openpyxl', purpose: 'Excel 表格读写' },
  { module: 'weasyprint', label: 'weasyprint', purpose: 'HTML/CSS 转分页 PDF 报告' },
  { module: 'reportlab', label: 'reportlab', purpose: 'PDF 编程生成' },
  { module: 'fitz', label: 'pymupdf', purpose: '高性能 PDF 文本/图片提取' },
  { module: 'pdfplumber', label: 'pdfplumber', purpose: 'PDF 表格与结构化提取' },
  { module: 'matplotlib', label: 'matplotlib', purpose: '漏洞分布与风险图表绘制' },
  { module: 'PIL', label: 'pillow', purpose: '截图裁剪、水印与脱敏处理' },
  { module: 'pandas', label: 'pandas', purpose: '扫描数据聚合与统计' },
];

export const HOST_NODE_LIBS: HostLibCatalogItem[] = [
  { module: 'playwright', label: 'playwright', purpose: '无头浏览器取证截图与 HTML 转 PDF' },
  { module: 'sharp', label: 'sharp', purpose: '截图模糊打码脱敏与标注' },
  { module: 'js-beautify', label: 'js-beautify', purpose: '前端 JS 代码格式化还原' },
  { module: 'webcrack', label: 'webcrack', purpose: 'Webpack/混淆 JS 逆向解包' },
  { module: '@apidevtools/swagger-parser', label: 'swagger-parser', purpose: 'OpenAPI/Swagger 规范解析与校验' },
];

export const HOST_CLI_CATALOG: HostCliCatalogItem[] = [
  {
    name: 'python3',
    label: 'Python 3',
    category: 'runtime',
    description: '编写验证脚本、接口批量探测、加解密与报告数据处理',
    usageHint: 'python3 script.py',
  },
  {
    name: 'curl',
    label: 'cURL',
    category: 'web',
    description: '发起精确构造的 HTTP/HTTPS 请求并捕获完整报文',
    usageHint: 'curl -isk https://target/',
  },
  {
    name: 'httpx',
    label: 'httpx (PD)',
    category: 'web',
    description: '批量 Web 存活探测、状态码/标题/技术栈指纹识别',
    usageHint: 'httpx -u https://target/ -title -tech-detect -status-code',
  },
  {
    name: 'nmap',
    label: 'Nmap',
    category: 'recon',
    description: '端口扫描、服务指纹与基础网络拓扑探测',
    usageHint: 'nmap -sV -Pn <host>',
  },
  {
    name: 'subfinder',
    label: 'Subfinder',
    category: 'recon',
    description: '被动子域名枚举与资产发现',
    usageHint: 'subfinder -d example.com -silent',
  },
  {
    name: 'dnsx',
    label: 'dnsx',
    category: 'recon',
    description: '批量 DNS 解析与记录探测',
    usageHint: 'dnsx -l hosts.txt -a -resp',
  },
  {
    name: 'katana',
    label: 'Katana',
    category: 'web',
    description: '支持 JS 解析的现代 Web 爬虫，发现隐藏路由与 API 端点',
    usageHint: 'katana -u https://target/ -jc -silent',
  },
  {
    name: 'nuclei',
    label: 'Nuclei',
    category: 'web',
    description: '基于模板的漏洞扫描与组件指纹识别',
    usageHint: 'nuclei -u https://target/ -severity high,critical',
  },
  {
    name: 'ffuf',
    label: 'ffuf',
    category: 'web',
    description: '高速目录、参数与接口路径模糊探测',
    usageHint: 'ffuf -u https://target/FUZZ -w wordlist.txt',
  },
  {
    name: 'sqlmap',
    label: 'sqlmap',
    category: 'web',
    description: '自动化 SQL 注入检测与验证',
    usageHint: 'sqlmap -u "https://target/api?id=1" --batch',
  },
  {
    name: 'interactsh-client',
    label: 'Interactsh',
    category: 'web',
    description: 'OOB 外带验证（SSRF / XXE / 盲注 / JNDI）',
    usageHint: 'interactsh-client -n 1 -json',
  },
  {
    name: 'mitmdump',
    label: 'mitmdump',
    category: 'api',
    description: '命令行抓包、改包与业务流脚本化重放',
    usageHint: 'mitmdump -r capture.flow --set flow_detail=2',
  },
  {
    name: 'websocat',
    label: 'websocat',
    category: 'api',
    description: 'WebSocket 接口连接、消息构造与交互测试',
    usageHint: 'websocat wss://target/ws',
  },
  {
    name: 'grpcurl',
    label: 'gRPCurl',
    category: 'api',
    description: 'gRPC 服务反射枚举与接口调用测试',
    usageHint: 'grpcurl -plaintext target:50051 list',
  },
  {
    name: 'jadx',
    label: 'jadx',
    category: 'mobile',
    description: '将 Android APK / DEX 反编译为可读 Java 源码',
    usageHint: 'jadx -d /tmp/apk_src project-assets/app.apk',
  },
  {
    name: 'apktool',
    label: 'Apktool',
    category: 'mobile',
    description: '解包 APK 资源文件、AndroidManifest.xml 与 smali',
    usageHint: 'apktool d project-assets/app.apk -o /tmp/apk_unpacked',
  },
  {
    name: 'semgrep',
    label: 'Semgrep',
    category: 'code',
    description: '静态代码安全规则扫描与漏洞模式检索',
    usageHint: 'semgrep scan --config auto project-assets/',
  },
  {
    name: 'gitleaks',
    label: 'Gitleaks',
    category: 'code',
    description: '源码与 Git 历史中的硬编码密钥、Token 泄露扫描',
    usageHint: 'gitleaks detect --source project-assets/ --no-git',
  },
  {
    name: 'tshark',
    label: 'TShark',
    category: 'recon',
    description: '命令行抓包与 PCAP 流量分析',
    usageHint: 'tshark -r project-assets/capture.pcap -Y http',
  },
  {
    name: 'rg',
    label: 'ripgrep',
    category: 'code',
    description: '高速代码库与日志关键字正则检索',
    usageHint: 'rg -n "secret|token|password" project-assets/',
  },
  {
    name: 'fd',
    label: 'fd',
    category: 'utility',
    description: '高速文件与目录查找',
    usageHint: 'fd -e ts -e py project-assets/',
  },
  {
    name: 'jq',
    label: 'jq',
    category: 'utility',
    description: '结构化 JSON 响应解析、过滤与转换',
    usageHint: 'jq ".data[]" /tmp/response.json',
  },
  {
    name: 'yq',
    label: 'yq',
    category: 'utility',
    description: 'YAML / OpenAPI / K8s 配置解析与查询',
    usageHint: 'yq ".paths | keys" project-assets/openapi.yaml',
  },
  {
    name: 'git',
    label: 'Git',
    category: 'code',
    description: '代码仓库检出、提交历史审计与差异分析',
    usageHint: 'git log --oneline -n 20',
  },
  {
    name: 'pandoc',
    label: 'Pandoc',
    category: 'report',
    description: 'Markdown 与 Word (.docx) / PDF / HTML 格式互转',
    usageHint: 'pandoc output/report.md -o output/report.docx',
  },
  {
    name: 'typst',
    label: 'Typst',
    category: 'report',
    description: '现代轻量排版引擎，快速编译高质量中文 PDF 报告',
    usageHint: 'typst compile output/report.typ output/report.pdf',
  },
  {
    name: 'soffice',
    label: 'LibreOffice',
    category: 'report',
    description: '无头转换 Word/PPT/Excel 为 PDF，便于渲染检查排版',
    usageHint: 'soffice --headless --convert-to pdf output/report.docx --outdir output/',
  },
  {
    name: 'mmdc',
    label: 'Mermaid CLI',
    category: 'report',
    description: '将攻击链、网络拓扑等 Mermaid 图表渲染为 PNG/SVG',
    usageHint: 'mmdc -i diagram.mmd -o output/attack-chain.png',
  },
  {
    name: 'marp',
    label: 'Marp CLI',
    category: 'report',
    description: '将 Markdown 快速渲染为汇报用 PPTX / PDF 幻灯片',
    usageHint: 'marp output/slides.md --pptx -o output/slides.pptx',
  },
];

const CORE_PROMPT_VERSION = '1.0.0';
let cachedBaseline: CorePromptBaseline | null = null;

export function loadCorePromptBaseline(): CorePromptBaseline {
  if (cachedBaseline) return cachedBaseline;
  const baseDir = path.join(rootDirectory, 'presets', 'core');
  let systemPrompt = '';
  let anchorPrompt = '';
  try {
    systemPrompt = readFileSync(path.join(baseDir, 'system.md'), 'utf8').trim();
  } catch {
    systemPrompt =
      '你是 SecDeck 的核心安全分析与项目执行 Agent。请依据工具证据推进任务、维护项目事实与漏洞记录，并将交付产物写入 output/。';
  }
  try {
    anchorPrompt = readFileSync(path.join(baseDir, 'anchor.md'), 'utf8').trim();
  } catch {
    anchorPrompt =
      '[SecDeck 执行锚点]\n- 先通过工具验证事实再下结论；重要发现入库，交付文件写入 output/。';
  }
  const digest = createHash('sha256')
    .update(`${CORE_PROMPT_VERSION}\n${systemPrompt}\n---\n${anchorPrompt}`)
    .digest('hex');
  cachedBaseline = {
    id: 'sentinel-core',
    version: CORE_PROMPT_VERSION,
    digest,
    systemPrompt,
    anchorPrompt,
  };
  return cachedBaseline;
}
