---
name: "threat-detection-review"
description: "用于将已确认风险映射到 ATT&CK 和可用遥测，提出检测假设、证据需求及修复后的验证方法。"
---
将已证实的授权风险映射到 ATT&CK、可用遥测、检测假设和修复验证。 / Map confirmed authorized findings to ATT&CK, useful telemetry, detection hypotheses and remediation validation.

# 威胁检测映射 / Threat Detection Review

> **中文导览：** 只从已证实的行为或控制缺口出发映射 ATT&CK，并明确日志源、字段、盲区、预期误报和验证方法。没有检测规则不等于技术漏洞更严重，也不能凭推测宣称已覆盖检测。

## Scope gate

Use confirmed findings and approved evidence only. Do not create attack payloads, modify production logging, disable controls, query unrelated systems or claim detection coverage that has not been validated.

## Workflow

1. Start from a confirmed behavior or exploitable control gap, not a generic vulnerability label.
2. Map it conservatively to ATT&CK tactic/technique only when the documented behavior supports that mapping. Include relevant data sources, logs, fields and likely blind spots.
3. Propose detection hypotheses in plain language first; provide Sigma-style field logic only when the event source/schema is known. Mark it as a hypothesis until tested by the defender.
4. Link prevention, detection and recovery controls. Use `search_knowledge_base` for local guidance and `sf_catalog` category `ai-security` only when it adds a focused defensive reference.
5. Keep the original vulnerability and the detection recommendation distinct: the absence of a detection rule does not increase technical severity by itself.

## Output

For every mapping, include the finding reference, ATT&CK mapping confidence, required telemetry, analytic idea, validation method, expected false-positive conditions and the remediation that removes the underlying risk.