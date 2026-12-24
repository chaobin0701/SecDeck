import path from 'node:path';
import {
  toolConfigSchema,
  type ApprovalPolicy,
} from '@sentinelforge/contracts';
import type { z } from 'zod';

export type ToolConfig = z.infer<typeof toolConfigSchema>;
export type StoredApprovalPolicy = ApprovalPolicy | 'auto' | 'readonly';
export type ToolRiskLevel = 'low' | 'high';

export interface ToolRiskAssessment {
  level: ToolRiskLevel;
  reasons: string[];
  policy: StoredApprovalPolicy;
  requiresApproval: boolean;
  classifiedAt: string;
}

const FILE_TOOLS = new Set(['read', 'write', 'edit']);

export function approvalPolicyFromSnapshot(value: unknown): StoredApprovalPolicy {
  if (value === 'readonly') return 'readonly';
  if (value === 'auto' || value === 'full') return 'full';
  if (value === 'confirm' || value === 'smart') return value;
  return 'full';
}

export function retryApprovalPolicy(value: unknown): ApprovalPolicy {
  const policy = approvalPolicyFromSnapshot(value);
  if (policy === 'readonly') return 'confirm';
  if (policy === 'auto') return 'full';
  return policy;
}

function isWorkspaceRelativePath(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) return false;
  const candidate = value.trim().replaceAll('\\', '/');
  if (path.posix.isAbsolute(candidate) || path.win32.isAbsolute(value)) return false;
  const normalized = path.posix.normalize(candidate);
  return normalized !== '..' && !normalized.startsWith('../');
}

function risk(
  level: ToolRiskLevel,
  policy: StoredApprovalPolicy,
  reasons: string[],
  forceApproval: boolean,
): ToolRiskAssessment {
  const requiresApproval =
    policy === 'full'
      ? false
      : policy === 'smart'
        ? forceApproval || level === 'high'
        : policy === 'confirm'
          ? forceApproval || level === 'high'
          : forceApproval || level === 'high';
  return {
    level,
    reasons,
    policy,
    requiresApproval,
    classifiedAt: new Date().toISOString(),
  };
}

export function assessToolRisk(
  tool: ToolConfig,
  args: Record<string, unknown>,
  policy: StoredApprovalPolicy,
  destructiveAction = false,
): ToolRiskAssessment {
  const reasons: string[] = [];
  let level: ToolRiskLevel = tool.readOnly ? 'low' : 'high';
  let forceApproval = tool.requiresApproval;

  if (tool.adapter === 'native' && FILE_TOOLS.has(tool.executor)) {
    if (isWorkspaceRelativePath(args.path)) {
      level = 'low';
      reasons.push('文件位于当前会话工作目录内');
    } else {
      level = 'high';
      reasons.push('文件路径超出当前会话工作目录');
    }
  } else if (tool.adapter === 'native' && tool.executor === 'bash') {
    level = 'high';
    reasons.push('Bash 可以修改文件、访问网络或启动其他程序');
  } else if (tool.adapter === 'native' && tool.executor === 'powershell') {
    level = 'high';
    reasons.push('PowerShell 可以修改系统状态、访问网络或启动其他程序');
  } else if (tool.adapter === 'native' && tool.executor.startsWith('browser_')) {
    level = 'low';
    reasons.push('浏览器受控会话交互与取证操作');
  } else if (tool.adapter === 'native' && tool.executor === 'dispatch_workers') {
    level = 'low';
    reasons.push('受控并行子 Agent 派发（内部工具仍受网关与范围约束）');
  } else if (tool.adapter === 'cli') {
    level = 'high';
    reasons.push('自定义 CLI 可以执行宿主机程序');
  } else if (tool.adapter === 'mcp') {
    if (tool.readOnly && !tool.requiresApproval) {
      level = 'low';
      reasons.push('外部 MCP 工具声明为只读');
    } else {
      level = 'high';
      reasons.push('外部 MCP 工具可能产生无法预判的副作用');
    }
  } else if (tool.adapter === 'builtin') {
    if (tool.executor === 'load_skill' || tool.executor === 'jwt_decode') {
      level = 'low';
      reasons.push('工具仅读取本地技能或解码数据');
    } else if (
      tool.executor === 'save_finding' ||
      tool.executor === 'save_fact' ||
      tool.executor === 'upsert_asset_node' ||
      tool.executor === 'save_project_file'
    ) {
      level = 'low';
      reasons.push('工具仅写入当前项目的结构化记录');
    } else if (destructiveAction) {
      level = 'high';
      reasons.push('操作会修改或删除项目结构化记录，需要人工确认');
    } else if (tool.executor === 'http_request') {
      level = 'high';
      reasons.push('工具会向项目目标发送网络请求');
    } else if (tool.executor === 'python') {
      level = 'high';
      reasons.push('Python 可在宿主机执行任意代码');
    } else if (tool.executor === 'nmap' || tool.executor === 'nuclei') {
      level = 'high';
      reasons.push('工具会执行主动网络探测');
    } else if (!tool.readOnly) {
      level = 'high';
      reasons.push('内置工具可能修改平台或宿主状态');
    }
  }

  if (tool.requiresApproval) {
    level = 'high';
    reasons.push('工具配置标记为需要人工确认');
  }

  if (!reasons.length)
    reasons.push(level === 'high' ? '工具风险无法仅根据配置安全判定' : '只读操作');

  let assessment = risk(level, policy, reasons, forceApproval);
  if (policy === 'confirm' && !assessment.requiresApproval && !tool.readOnly) {
    reasons.push('请求批准模式要求确认有副作用的操作');
    assessment = risk(level, policy, reasons, true);
  }
  return assessment;
}
