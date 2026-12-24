import { describe, expect, it } from 'vitest';
import { toolConfigSchema } from '@sentinelforge/contracts';
import {
  approvalPolicyFromSnapshot,
  assessToolRisk,
  retryApprovalPolicy,
} from '../src/tools/risk.js';

function tool(config: Record<string, unknown>) {
  return toolConfigSchema.parse(config);
}

describe('tool approval risk', () => {
  it('keeps legacy policies readable and excludes read-only from retries', () => {
    expect(approvalPolicyFromSnapshot('auto')).toBe('full');
    expect(approvalPolicyFromSnapshot('readonly')).toBe('readonly');
    expect(retryApprovalPolicy('readonly')).toBe('confirm');
    expect(retryApprovalPolicy('auto')).toBe('full');
  });

  it('auto-approves workspace file operations in smart mode', () => {
    const read = tool({
      adapter: 'native',
      executor: 'read',
      readOnly: true,
    });
    const write = tool({
      adapter: 'native',
      executor: 'write',
      readOnly: false,
    });
    expect(assessToolRisk(read, { path: 'input/report.json' }, 'smart')).toMatchObject({
      level: 'low',
      requiresApproval: false,
    });
    expect(assessToolRisk(write, { path: 'output/report.md' }, 'smart')).toMatchObject({
      level: 'low',
      requiresApproval: false,
    });
  });

  it('requests approval for host, network and path-escape risks', () => {
    const read = tool({
      adapter: 'native',
      executor: 'read',
      readOnly: true,
    });
    const bash = tool({
      adapter: 'native',
      executor: 'bash',
      readOnly: false,
    });
    const http = tool({
      adapter: 'builtin',
      executor: 'http_request',
      readOnly: false,
    });
    expect(assessToolRisk(read, { path: '/etc/passwd' }, 'smart')).toMatchObject({
      level: 'high',
      requiresApproval: true,
    });
    expect(
      assessToolRisk(read, { path: '../outside-workspace.txt' }, 'smart'),
    ).toMatchObject({ level: 'high', requiresApproval: true });
    expect(assessToolRisk(bash, { command: 'pwd' }, 'smart')).toMatchObject({
      level: 'high',
      requiresApproval: true,
    });
    expect(assessToolRisk(http, { url: 'https://example.test' }, 'smart')).toMatchObject({
      level: 'high',
      requiresApproval: true,
    });
  });

  it('honors explicit tool approval flags in smart and confirm modes', () => {
    const readOnlyFlagged = tool({
      adapter: 'builtin',
      executor: 'load_skill',
      readOnly: true,
      requiresApproval: true,
    });
    expect(
      assessToolRisk(readOnlyFlagged, { skillId: 'skill-a' }, 'smart'),
    ).toMatchObject({ level: 'high', requiresApproval: true });
    expect(assessToolRisk(readOnlyFlagged, { skillId: 'skill-a' }, 'confirm').requiresApproval).toBe(
      true,
    );
  });

  it('uses strict approval in confirm and bypasses approval in full', () => {
    const write = tool({
      adapter: 'native',
      executor: 'write',
      readOnly: false,
    });
    const bash = tool({
      adapter: 'native',
      executor: 'bash',
      readOnly: false,
      requiresApproval: true,
    });
    expect(assessToolRisk(write, { path: 'output/a.txt' }, 'confirm').requiresApproval).toBe(true);
    expect(assessToolRisk(bash, { command: 'id' }, 'full')).toMatchObject({
      level: 'high',
      requiresApproval: false,
    });
  });
});
