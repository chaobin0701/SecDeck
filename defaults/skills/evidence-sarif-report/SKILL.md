---
name: "evidence-sarif-report"
description: "用于整理安全工具结果和漏洞证据，完成去重、脱敏、来源归并与复核，输出适合 SentinelForge 和 SARIF 的结构化记录。"
---
将授权安全工具结果去重、脱敏并归并为可复核、可导入 SentinelForge 与 SARIF 的证据。 / Normalize authorized findings into deduplicated, redacted and reviewable SentinelForge and SARIF-compatible evidence.

# 证据与 SARIF 汇总 / Evidence & SARIF Reporting

> **中文导览：** 以根因、位置、资产和证据去重；确认、候选、误报、重复与未覆盖必须分开。报告和漏洞记录不得包含原始密码、令牌、私钥、个人数据或未脱敏密钥。

## Evidence rules

Use only results from the current task and authorized target. Preserve tool name/version, timestamp, target, rule ID, severity mapping, source location, redaction state and command-independent provenance. Never include raw passwords, session tokens, private keys, personal data or unredacted secret values.

## Workflow

1. Group results by the same root cause, sink/location and asset; do not inflate counts by treating every scanner alert as a separate vulnerability.
2. Classify each group as confirmed, candidate, false positive, duplicate or uncovered. Confirmation requires reproducible evidence plus a credible impact path.
3. Map confirmed groups to CWE/CAPEC, and ATT&CK only when the relationship is meaningful. Preserve original tool rule IDs alongside SentinelForge severity reasoning.
4. Add safe remediation guidance, owner-facing verification steps and explicit uncertainty. Use `sf_catalog` only for reporting references, never to manufacture proof.
5. Create/update one vulnerability-management record per deduplicated confirmed issue. Keep candidates in the report but out of confirmed-vulnerability statistics.

## Output

Deliver an executive summary, scope/limitations, normalized findings, evidence links, remediation plan and coverage gaps. A SARIF-compatible result must retain location accuracy and rule provenance; it must not turn guesses into confirmed vulnerabilities.