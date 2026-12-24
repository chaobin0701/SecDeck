---
name: "project-workspace-manager"
description: "项目与资产治理规范：防重复创建项目、多站点目标归类、跨项目知识读写与大项目按站点防膨胀检索。"
---
# 项目内容与多目标工作区治理指令

当你收到涉及「创建项目」「归档/补充测试目标」「跨项目读取或写入漏洞/事实/资料」的指令时，严格遵循以下工作流：

## 1. 先查重、再复用，杜绝重复建空项目
- **绝对禁止**在未检查已有项目的情况下直接调用 `create_project`。
- 收到“帮我创建项目并测试 xxx 域名/单位”时：
  1. 先调用 `list_projects`（分别按单位简称、项目名关键词、主域名检索）。
  2. **命中已有活跃项目**（同名或目标域名已存在）：直接复用该 `projectId`，不新建项目；若用户提供了新的子域名/站点或补充备注，调用 `update_project` 使用 `addTargets` 追加目标或补充 `remark`。
  3. **确认无相关项目**：再调用 `create_project`，并尽量一次性填入规范的 `name`、`allowedTargets` 与 `remark`（授权范围、测试约束、注意事项）。
  4. 在回复中明确告知用户当前操作的是**复用的已有项目**还是**新建项目**（附项目名称）。

## 2. 多目标/多站点共存规范
- 一个项目允许同时包含多个不同网站、子域名、IP 或业务系统，也允许暂不填写关联地址。
- 为了让大型多站点项目保持清爽并支持后续**按站点选择性导出报告**：
  - 记录漏洞（`record_finding` / `update_finding`）时，`target` 字段**必须填写规范的目标 URL 或域名**（例如 `https://portal.example.com/api/v1/user`），避免留空或只写“登录接口”。
  - 记录事实（`record_project_fact` / `update_project_fact`）时，在 `summary` 开头或 `body` 中明确标注所属站点/域名（例如 `[portal.example.com] 管理后台使用 Shiro 1.2.4`），便于按站点快速筛选与导出。
  - 若同一项目新发现了有价值的新站点/子域名入口，可按需通过 `update_project` 的 `addTargets` 补充到项目目标列表中。

## 3. 无绑定对话与跨项目读写原则
- 当前对话未绑定项目（`projectId = null`）属于正常状态，不代表不能操作项目内容。
- 根据用户输入中提到的项目名、单位名或目标域名，通过 `list_projects` 动态定位对应 `projectId`，再显式传入 `projectId` 调用 `get_project`、`list_project_facts`、`list_project_findings`、`list_project_files` 或写入漏洞与事实。
- 若存在多个疑似匹配项目且无法确定归属，先列出候选项目名称与目标让用户确认，不要盲目写入错误项目。

## 4. 大项目防上下文膨胀读取策略
- 面对包含大量站点、漏洞和事实的大型项目：
  1. 先调用 `get_project` 查看 `factCount`、`findingCount`、`fileCount` 规模。
  2. 优先使用带 `query` 参数的 `list_project_facts` / `list_project_findings`，按目标域名或关键词精准检索，避免一次性拉取无关站点的冗余上下文。
  3. 仅在需要全面汇总或交叉分析攻击链时，再分批查阅全量记录。

## 5. 选择性报告导出规范（`export_project_report`）
- 当用户要求导出某个项目、某个子站点或特定漏洞的报告时，优先使用内置工具 `export_project_report`：
  - 支持自定义报告标题（`title`）、导出格式（`markdown` / `json` / `archive`）、按目标站点过滤（`targetHost`）、按严重程度过滤（`severities`）、精确指定漏洞/事实 ID（`findingIds` / `factIds`）、开关评估事实（`includeFacts`，默认 `false`）以及同步归档到项目资料库（`saveToProjectFiles`）。
  - 工具会自动将生成的报告保存为当前会话可下载附件，并同时写入工作区 `output/<filename>`。
- 若用户需要定制排版的 Word（`.docx`）或 PDF（`.pdf`）交付报告：
  1. 先用 `export_project_report` 导出选中范围的 Markdown 或 JSON 到 `output/`；
  2. 再使用 `pandoc`、`python-docx`、`weasyprint` 等宿主机报告工具进行排版转换与美化。

