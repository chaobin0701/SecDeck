import { describe, expect, it } from 'vitest';
import {
  projectConstraintInputSchema,
  projectGoalInputSchema,
  projectGoalPatchSchema,
} from '@sentinelforge/contracts';
import { composeRunContext } from '../src/context-composer.js';

describe('Bundle B: Project goals, constraints & context injection', () => {
  it('validates project goal and constraint schemas', () => {
    const goal = projectGoalInputSchema.parse({
      title: '验证管理后台是否存在垂直越权',
      vulnClass: 'BAC',
      priority: 9,
    });
    expect(goal.status).toBe('open');
    expect(goal.linkedFindingIds).toEqual([]);

    const patch = projectGoalPatchSchema.parse({ status: 'met' });
    expect(patch.status).toBe('met');

    const constraint = projectConstraintInputSchema.parse({
      kind: 'deny',
      text: '禁止对 prod.example.com 执行写操作',
    });
    expect(constraint.origin).toBe('manual');
    expect(() =>
      projectConstraintInputSchema.parse({ kind: 'invalid', text: 'abc' }),
    ).toThrow();
  });

  it('injects project goals and allow/deny constraints into <project> context', () => {
    const composed = composeRunContext({
      systemInstructions: 'sys',
      agentInstructions: 'agent',
      project: {
        id: 'proj-1',
        name: '核心支付网关',
        endpoint: 'https://pay.example.com',
        facts: [],
        factEdges: [],
        findings: [],
        goals: [
          {
            id: 'goal-1',
            title: '核验支付回调接口验签是否可绕过',
            vulnClass: 'Signature Bypass',
            status: 'open',
            priority: 10,
          },
        ],
        constraints: [
          { id: 'c-1', kind: 'deny', text: '禁止对 pay.example.com 发起真实扣款或写库操作' },
          { id: 'c-2', kind: 'allow', text: '仅允许测试 pay.example.com 443 端口' },
        ],
      },
      skills: [],
      selectedSkills: [],
      attachments: [],
    });

    expect(composed.context).toContain('项目操作边界约束');
    expect(composed.context).toContain('[禁止 DENY] 禁止对 pay.example.com 发起真实扣款或写库操作');
    expect(composed.context).toContain('[允许 ALLOW] 仅允许测试 pay.example.com 443 端口');
    expect(composed.context).toContain('项目总体目标');
    expect(composed.context).toContain('核验支付回调接口验签是否可绕过');
  });
});
