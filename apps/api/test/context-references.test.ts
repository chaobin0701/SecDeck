import { describe, expect, it } from 'vitest';
import { runContextReferenceSchema, runInputSchema } from '@sentinelforge/contracts';
import { composeRunContext } from '../src/context-composer.js';

describe('context references & quote notes', () => {
  it('validates all five reference kinds with optional notes', () => {
    const parsed = runInputSchema.parse({
      requestId: '11111111-1111-4111-8111-111111111111',
      content: '请核实引用的内容',
      references: [
        {
          kind: 'quote',
          id: 'q-1',
          messageId: 'msg-1',
          role: 'assistant',
          text: '已证实存在越权访问',
          note: '请补充复现步骤中的请求头',
        },
        {
          kind: 'finding',
          id: 'f-1',
          label: '订单查询水平越权',
          note: '提升为高危并核查影响面',
        },
        {
          kind: 'fact',
          id: 'fact-1',
          label: '网关鉴权机制',
        },
        {
          kind: 'file',
          id: 'file-1',
          label: 'api-spec.yaml',
        },
        {
          kind: 'report',
          id: 'rep-1',
          label: 'Q4 渗透评估报告',
          version: 2,
        },
      ],
    });

    expect(parsed.references).toHaveLength(5);
    expect(parsed.references[0]?.kind).toBe('quote');
    expect(() =>
      runContextReferenceSchema.parse({ kind: 'quote', id: 'q-bad', text: '   ' }),
    ).toThrow();
  });

  it('injects user_referenced_context section with quotes, notes, and project artifacts', () => {
    const result = composeRunContext({
      systemInstructions: 'system',
      agentInstructions: 'agent',
      project: null,
      skills: [],
      selectedSkills: [],
      attachments: [],
      referencedContext: [
        {
          kind: 'quote',
          role: 'assistant',
          text: 'GET /v2/orders/10082 返回 HTTP 200',
          note: '重点验证租户隔离',
        },
        {
          kind: 'finding',
          id: 'finding-123',
          title: '订单横向越权',
          severity: 'high',
          status: 'confirmed',
          target: 'https://api.example.com/v2/orders/:id',
          description: '缺少租户归属校验',
          evidence: 'HTTP/1.1 200 OK',
          recommendation: '在服务端校验 tenantId',
          note: '同步写入正式报告',
        },
        {
          kind: 'report',
          id: 'rep-9',
          title: '核心系统评估报告',
          version: 3,
          markdownExcerpt: '# 摘要\n共发现 1 个高危漏洞',
          truncated: false,
        },
      ],
    });

    const section = { content: result.referencedContextBlock };
    expect(section.content).toBeTruthy();
    expect(section?.content).toContain('GET /v2/orders/10082 返回 HTTP 200');
    expect(section?.content).toContain('用户备注 / 批注：重点验证租户隔离');
    expect(section?.content).toContain('订单横向越权');
    expect(section?.content).toContain('同步写入正式报告');
    expect(section?.content).toContain('核心系统评估报告 · v3');
    expect(result.promptSections.some((item) => item.key === 'user_referenced_context')).toBe(false);
  });
});
