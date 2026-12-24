import { z } from 'zod';

const thinkingLevelEnum = z.enum(['off', 'low', 'medium', 'high']);

export const orchestrationAgentCapabilityRuleSchema = z.object({
  resourceKind: z.enum(['tool', 'skill', 'mcp']),
  resourceId: z.string().trim().min(1).max(200),
  subToolName: z.string().trim().max(200).default(''),
  enabled: z.boolean().default(true),
  deferred: z.boolean().default(false),
  gateSkillId: z.string().trim().min(1).max(200).nullable().optional(),
});

export const orchestrationSubAgentSpecSchema = z.object({
  agentId: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).default(''),
  workerPreset: z.enum(['recon', 'verify', 'report']).default('recon'),
  instructions: z.string().max(50000).default(''),
  useCorePrompt: z.boolean().default(false),
  enableWebSearch: z.boolean().default(false),
  thinkingLevel: thinkingLevelEnum.nullable().optional(),
  maxSteps: z.number().int().min(5).max(50).nullable().optional(),
  timeoutSec: z.number().int().min(30).max(900).nullable().optional(),
  enabled: z.boolean().default(true),
  allowedSkillIds: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
  allowedToolNames: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
  deniedToolNames: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
  allowedMcpServerIds: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  deferredMcpServerIds: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
  capabilityRules: z.array(orchestrationAgentCapabilityRuleSchema).max(500).optional(),
});

export const orchestrationDelegationEdgeSchema = z.object({
  fromAgentId: z.string().trim().min(1).max(120),
  toAgentId: z.string().trim().min(1).max(120),
  mode: z.enum(['delegate', 'handoff']).default('delegate'),
  maxSteps: z.number().int().min(5).max(50).nullable().optional(),
  timeoutSec: z.number().int().min(30).max(900).nullable().optional(),
  note: z.string().trim().max(400).default(''),
});

export const orchestrationStageSchema = z.object({
  id: z.string().trim().min(1).max(80),
  name: z.string().trim().min(1).max(100),
  description: z.string().trim().max(500).default(''),
  allowedSubAgentIds: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
  exitCriteria: z.string().trim().max(500).default(''),
  requireApproval: z.boolean().default(false),
});

export const orchestrationBlueprintSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  id: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(1000).default(''),
  scenario: z.enum(['web-pentest', 'code-audit', 'vuln-retest', 'custom']).default('custom'),
  orchestrator: z.object({
    agentId: z.string().trim().min(1).max(120),
    name: z.string().trim().min(1).max(100),
    description: z.string().trim().max(500).default(''),
    instructions: z.string().max(50000).default(''),
    useCorePrompt: z.boolean().default(true),
    maxParallelWorkers: z.number().int().min(1).max(5).default(3),
    enableWebSearch: z.boolean().default(false),
    subAgentAccessMode: z.enum(['all', 'selected']).default('selected'),
    allowedSubAgentIds: z.array(z.string().trim().min(1).max(120)).max(30).default([]),
    allowedSkillIds: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
    allowedToolNames: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
    deniedToolNames: z.array(z.string().trim().min(1).max(200)).max(200).optional(),
    allowedMcpServerIds: z.array(z.string().trim().min(1).max(200)).max(50).optional(),
    capabilityRules: z.array(orchestrationAgentCapabilityRuleSchema).max(500).optional(),
  }),
  subAgents: z.array(orchestrationSubAgentSpecSchema).max(20).default([]),
  delegationEdges: z.array(orchestrationDelegationEdgeSchema).max(50).default([]),
  stages: z.array(orchestrationStageSchema).max(12).default([]),
});

export const orchestrationValidationIssueSchema = z.object({
  level: z.enum(['error', 'warning']),
  code: z.string(),
  path: z.string(),
  message: z.string(),
});

export const orchestrationApplyInputSchema = z.object({
  blueprint: orchestrationBlueprintSchema,
  setAsMainAgent: z.boolean().default(false),
  saveBlueprint: z.boolean().default(true),
});

export type OrchestrationAgentCapabilityRule = z.infer<typeof orchestrationAgentCapabilityRuleSchema>;
export type OrchestrationSubAgentSpec = z.infer<typeof orchestrationSubAgentSpecSchema>;
export type OrchestrationDelegationEdge = z.infer<typeof orchestrationDelegationEdgeSchema>;
export type OrchestrationStage = z.infer<typeof orchestrationStageSchema>;
export type OrchestrationBlueprint = z.infer<typeof orchestrationBlueprintSchema>;
export type OrchestrationValidationIssue = z.infer<typeof orchestrationValidationIssueSchema>;
