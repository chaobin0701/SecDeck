import { test, expect } from '@playwright/test';

test.describe.configure({ mode: 'serial' });

const email = 'browser-admin@example.test';
const password = 'Browser-test-password-42!';

test('initializes locally, saves provider and project, and persists the main agent', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '初始化 SecDeck 工作空间' })).toBeVisible();
  await page.getByPlaceholder('例如：安全管理员').fill('Browser Admin');
  await page.getByPlaceholder('admin@company.local').fill(email);
  await page.getByPlaceholder('至少 12 位高强度密码').fill(password);
  await page.getByRole('button', { name: '完成初始化并进入工作台' }).click();
  await expect(page.getByRole('heading', { name: '安全总览' })).toBeVisible();
  await page.goto('/settings/providers');
  await page.getByRole('button', { name: '新增服务商', exact: true }).click();
  const providerInputs = page.getByRole('main').getByRole('textbox');
  await providerInputs.nth(0).fill('Browser fixture');
  await providerInputs.nth(1).fill('http://127.0.0.1:3011/v1');
  await page.getByPlaceholder('输入 API Key (sk-...)').fill('browser-fixture-key');
  await page.getByRole('button', { name: '手动添加', exact: true }).click();
  await page.getByPlaceholder('模型 ID (如 deepseek-chat)').fill('browser-model');
  await expect(page.getByRole('main')).not.toContainText(/单价|计费/);
  await page.getByRole('button', { name: '确认添加', exact: true }).click();
  await page.getByRole('row', { name: /browser-model/ }).getByRole('radio').check();
  await page.getByRole('button', { name: '保存此服务商配置' }).click();
  await expect(page.getByText('配置已保存', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '测试', exact: true }).click();
  await expect(page.getByText('连接测试通过', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/\/settings\/providers$/);
  await expect(page.getByRole('heading', { name: '模型服务商配置' })).toBeVisible();
  await expect(page.getByRole('main').getByRole('textbox').nth(0)).toHaveValue('Browser fixture');
  await expect(page.getByText('browser-model', { exact: true })).toBeVisible();
  await expect(page.locator('input[type="password"]')).toHaveValue('');

  await page.getByRole('button', { name: '项目管理', exact: true }).click();
  await page.getByRole('button', { name: '新建项目', exact: true }).click();
  const projectDialog = page.getByRole('dialog', { name: '新建评估项目', exact: true });
  const projectName = projectDialog.getByPlaceholder('例如：XX 集团 2026 授权渗透测试');
  await projectName.fill('Browser persistent project');
  await projectDialog.getByPlaceholder('https://portal.example.com 或 api.example.com（可留空）').fill('https://fixture.test');
  await page.getByRole('button', { name: '确认创建', exact: true }).click();
  await expect(page.getByText('Browser persistent project', { exact: true }).first()).toBeVisible();
  await page.reload();
  await page.getByRole('button', { name: '项目管理', exact: true }).click();
  await expect(page.getByText('Browser persistent project', { exact: true }).first()).toBeVisible();

  const policySessionResponse = await page.request.post('/api/v1/sessions', {
    data: {
      title: 'Approval policy persistence',
      approvalPolicy: 'confirm',
    },
  });
  expect(policySessionResponse.status()).toBe(201);
  const policySession = (await policySessionResponse.json()) as { id: string };
  await page.goto(`/sessions/${policySession.id}`);
  await page.getByRole('button', { name: '请求批准', exact: true }).click();
  await page.getByRole('radio', { name: /完全访问/ }).click();
  await expect(page.getByRole('button', { name: '完全访问', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: '完全访问', exact: true })).toBeVisible();
  await expect
    .poll(async () => {
      const response = await page.request.get(`/api/v1/sessions/${policySession.id}`);
      return (await response.json()).approvalPolicy;
    })
    .toBe('full');

  const originalMain = (await (await page.request.get('/api/v1/agents/main')).json()).agent;
  const alternateAgent = await page.request.post('/api/v1/resources/agents', {
    data: { name: 'Browser alternate main', config: { agentRole: 'main' } },
  });
  expect(alternateAgent.status()).toBe(201);
  await page.getByRole('button', { name: '系统管理', exact: true }).click();
  await page.getByRole('button', { name: 'Agent 配置', exact: true }).click();
  await page.getByRole('button', { name: /Browser alternate main/ }).click();
  await page.getByRole('button', { name: '设为默认', exact: true }).click();
  await page.getByRole('button', { name: '确认切换', exact: true }).click();
  await expect.poll(async () => {
    const response = await page.request.get('/api/v1/agents/main');
    return (await response.json()).agent.id;
  }).not.toBe(originalMain.id);
  await page.reload();
  const persistedMain = await page.request.get('/api/v1/agents/main');
  expect((await persistedMain.json()).agent.id).not.toBe(originalMain.id);
  await page.getByRole('button', { name: '系统管理', exact: true }).click();
  await page.getByRole('button', { name: 'Agent 配置', exact: true }).click();
  await page.getByRole('button', { name: new RegExp(originalMain.name) }).click();
  await page.getByRole('button', { name: '设为默认', exact: true }).click();
  await page.getByRole('button', { name: '确认切换', exact: true }).click();
  await expect.poll(async () => {
    const response = await page.request.get('/api/v1/agents/main');
    return (await response.json()).agent.id;
  }).toBe(originalMain.id);
  await page.getByRole('button', { name: 'BA Browser Admin' }).click();
  await page.getByRole('button', { name: '退出登录', exact: true }).click();
  await expect(page.getByRole('heading', { name: '登录安全渗透工作台' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('guards routes, returns to the requested URL, and restores project tabs on refresh', async ({ page }) => {
  const knowledgeRequests: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (request.method() === 'GET' && url.pathname === '/api/v1/knowledge')
      knowledgeRequests.push(url.search);
  });
  await page.goto('/projects?q=browser&page=2');
  await expect(page).toHaveURL(/\/login\?returnTo=/);
  await expect(page.getByRole('heading', { name: '登录安全渗透工作台' })).toBeVisible();
  await page.getByPlaceholder('输入账号名称或完整邮箱').fill(email);
  await page.getByPlaceholder('输入账号密码').fill(password);
  await page.getByRole('button', { name: '进入工作台', exact: true }).click();

  await expect(page).toHaveURL(/\/projects\?q=browser&page=2$/);
  const projectSearch = page.getByPlaceholder('快速定位项目...');
  await projectSearch.fill('persistent');
  await page.getByRole('button', { name: /Browser persistent project/ }).click();
  await expect(page).toHaveURL(/\/projects\/[^/?]+\/overview/);
  const projectPath = new URL(page.url()).pathname.replace(/\/overview$/, '');
  await page.getByRole('button', { name: '探索链路', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${projectPath}/graph`));
  await page.reload();
  await expect(page.getByRole('button', { name: '探索链路', exact: true })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`${projectPath}/graph`));
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${projectPath}/overview`));
  await page.goForward();
  await expect(page).toHaveURL(new RegExp(`${projectPath}/graph`));
  await page.goto(`${projectPath}?tab=graph`);
  await expect(page).toHaveURL(new RegExp(`${projectPath}/graph$`));
  expect(knowledgeRequests.some((query) => query.includes('view=overview'))).toBe(true);
  expect(knowledgeRequests.some((query) => query.includes('projectId='))).toBe(true);
  expect(knowledgeRequests).not.toContain('');
});

test('keeps MCP, skills, and tools routes stable when switching modules', async ({ page }) => {
  await page.goto('/');
  await page.getByPlaceholder('输入账号名称或完整邮箱').fill(email);
  await page.getByPlaceholder('输入账号密码').fill(password);
  await page.getByRole('button', { name: '进入工作台', exact: true }).click();
  await page.getByRole('button', { name: '系统管理', exact: true }).click();

  await page.getByRole('button', { name: 'MCP 服务', exact: true }).click();
  await expect(page).toHaveURL(/\/mcp$/);
  await expect(page.getByRole('heading', { name: 'MCP 服务连接中心' })).toBeVisible();

  const skillsLoaded = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      new URL(response.url()).pathname === '/api/v1/resources/skills'
  );
  await page.getByRole('button', { name: '技能管理', exact: true }).click();
  await skillsLoaded;
  await expect(page).toHaveURL(/\/skills$/);
  await expect(page.getByRole('heading', { name: 'Skills 技能知识库管理' })).toBeVisible();

  const toolsLoaded = page.waitForResponse(
    (response) =>
      response.request().method() === 'GET' &&
      new URL(response.url()).pathname === '/api/v1/resources/tools'
  );
  await page.getByRole('button', { name: 'Tool 基础工具', exact: true }).click();
  await toolsLoaded;
  await expect(page).toHaveURL(/\/tools$/);
  await expect(page.getByRole('heading', { name: '核心工具与宿主机 CLI' })).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(/\/tools$/);
  await expect(page.getByRole('heading', { name: '核心工具与宿主机 CLI' })).toBeVisible();
});

test('streams tool results and resumes a paused task after Runtime restart', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await page.getByPlaceholder('输入账号名称或完整邮箱').fill(email);
  await page.getByPlaceholder('输入账号密码').fill(password);
  await page.getByRole('button', { name: '进入工作台', exact: true }).click();
  await page.getByRole('button', { name: '项目管理', exact: true }).click();
  await page.getByText('Browser persistent project', { exact: true }).first().click();
  await page.getByRole('button', { name: '发起对话', exact: true }).click();
  const message = page.getByRole('textbox', { name: '消息内容', exact: true });
  await message.fill('TOOL_VALIDATION 请列出当前项目。');
  const submitted = page.waitForResponse((response) => response.request().method() === 'POST' && /\/sessions\/[^/]+\/runs$/.test(new URL(response.url()).pathname));
  await page.getByRole('button', { name: '发送探测指令', exact: true }).click();
  const run = await (await submitted).json();
  await expect(page.getByText('SentinelForge 工具调用已完成', { exact: true }).filter({ visible: true })).toBeVisible({ timeout: 20000 });
  const sessionId = run.conversationId;
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/sessions/${sessionId}`));
  await page.getByText('TOOL_VALIDATION 请列出当前项目。', { exact: true }).first().click();
  await expect(page.getByText('SentinelForge 工具调用已完成', { exact: true }).filter({ visible: true })).toBeVisible();

  await page.getByRole('textbox', { name: '消息内容', exact: true }).fill('PAUSE_VALIDATION 测试暂停和恢复。');
  const pauseSubmitted = page.waitForResponse((response) => response.request().method() === 'POST' && /\/sessions\/[^/]+\/runs$/.test(new URL(response.url()).pathname));
  await page.getByRole('button', { name: '发送探测指令', exact: true }).click();
  const pausedRun = await (await pauseSubmitted).json();
  await page.getByRole('button', { name: '暂停当前执行', exact: true }).click();
  await expect(page.getByRole('button', { name: '继续执行', exact: true })).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole('button', { name: '压缩上下文', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '取消', exact: true })).toHaveCount(0);

  await page.getByRole('textbox', { name: '消息内容', exact: true }).fill('SECOND_RUN_VALIDATION 暂停后开始新对话。');
  const secondSubmitted = page.waitForResponse((response) => response.request().method() === 'POST' && /\/sessions\/[^/]+\/runs$/.test(new URL(response.url()).pathname));
  await page.getByRole('button', { name: '发送探测指令', exact: true }).click();
  const secondRun = await (await secondSubmitted).json();
  expect(secondRun.id).not.toBe(run.id);
  const resumeOriginal = page.getByRole('button', { name: '继续执行', exact: true });
  await expect(page.getByText('当前会话有其他任务运行，完成后可继续本轮')).toBeVisible();
  await expect(resumeOriginal).toHaveCount(0);
  await expect(page.getByText('SentinelForge 第二轮流式回答已完成', { exact: true })).toBeVisible({ timeout: 20000 });
  await expect(resumeOriginal).toHaveCount(0);
  await expect(page.locator(`[data-run-id="${run.id}"]`)).toHaveCount(1);
  await expect(page.locator(`[data-run-id="${secondRun.id}"]`)).toHaveCount(1);
  await expect(
    page.locator(`[data-run-id="${run.id}"] [data-run-process-summary]`),
  ).toContainText('已执行');
  const secondTools = await page.request.get(`/api/v1/runs/${secondRun.id}/tools`);
  expect((await secondTools.json()).data).toEqual([]);
  await expect(page.locator(`[data-run-id="${secondRun.id}"]`)).not.toContainText('TOOL_VALIDATION');

  const restarted = await page.request.post('/__test/runtime/restart');
  expect(restarted.ok()).toBe(true);
  await page.reload();
  await expect(page).toHaveURL(new RegExp(`/sessions/${sessionId}`));
  await page.getByText('TOOL_VALIDATION 请列出当前项目。', { exact: true }).first().click();
  const resumed = await page.request.post(`/api/v1/runs/${pausedRun.id}/control`, { data: { action: 'resume' } });
  expect(resumed.ok()).toBe(true);
  await expect(page.getByText('SentinelForge 流式回答已完成', { exact: true })).toBeVisible({ timeout: 20000 });
  await expect.poll(async () => {
    const snapshot = await page.request.get(`/api/v1/sessions/${sessionId}/snapshot`);
    expect(snapshot.ok()).toBe(true);
    return (await snapshot.json()).runs.map((item: { status: string }) => item.status);
  }).toEqual(['success', 'success', 'success']);
  expect(
    (await (await page.request.get(`/api/v1/sessions/${sessionId}/snapshot`)).json())
      .messages.filter((item: { content: string; runId?: string }) => item.content === 'SECOND_RUN_VALIDATION 暂停后开始新对话。' && item.runId === secondRun.id),
  ).toHaveLength(1);
  expect(errors).toEqual([]);
});

test('uploads an attachment, approves host tools across restart, and downloads archived evidence', async ({ page }) => {
  await page.goto('/');
  await page.getByPlaceholder('输入账号名称或完整邮箱').fill(email);
  await page.getByPlaceholder('输入账号密码').fill(password);
  await page.getByRole('button', { name: '进入工作台', exact: true }).click();
  await page.getByRole('button', { name: '对话与运行', exact: true }).click();
  await page.getByRole('button', { name: '新建对话', exact: true }).click();
  await page.locator('input[type="file"]').first().setInputFiles({ name: 'openapi.json', mimeType: 'application/json', buffer: Buffer.from('{"openapi":"3.0.0","info":{"title":"local fixture","version":"1"},"paths":{}}') });
  await page.getByRole('button', { name: '完全访问', exact: true }).click();
  await page.getByRole('radio', { name: /智能批准/ }).click();
  await expect(page.getByRole('button', { name: '智能批准', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: '消息内容', exact: true }).fill('HOST_VALIDATION 读取附件，写入并修改报告，然后执行本地 Bash 命令。');
  const submitted = page.waitForResponse((response) => response.request().method() === 'POST' && /\/sessions\/[^/]+\/runs$/.test(new URL(response.url()).pathname));
  await page.getByRole('button', { name: '发送探测指令', exact: true }).click();
  const run = await (await submitted).json();
  let pending: { id: string; riskLevel?: string; riskReasons?: string[] } | undefined;
  await expect.poll(async () => {
    const response = await page.request.get('/api/v1/approvals');
    expect(response.ok(), await response.text()).toBe(true);
    pending = (await response.json()).data.find((approval: { id: string; runId: string; status: string }) => approval.runId === run.id && approval.status === 'pending');
    return Boolean(pending);
  }, { timeout: 20000 }).toBe(true);
  expect(pending?.riskLevel).toBe('high');
  expect(pending?.riskReasons?.join(' ')).toContain('Bash');
  const approvalId = pending!.id;
  const approveButton = page.locator(`[data-approval-id="${approvalId}"]`).getByRole('button', { name: '批准执行', exact: true });
  await expect(approveButton).toBeVisible({ timeout: 20000 });
  expect((await page.request.post('/__test/runtime/restart')).ok()).toBe(true);
  const afterRestart = await page.request.get('/api/v1/approvals');
  expect((await afterRestart.json()).data.some((approval: { id: string; status: string }) => approval.id === approvalId && approval.status === 'pending')).toBe(true);
  await approveButton.click();
  await expect.poll(async () => {
    const current = await page.request.get('/api/v1/approvals');
    return (await current.json()).data.find((approval: { id: string }) => approval.id === approvalId)?.status;
  }).toBe('approved');
  await expect(page.getByText('SentinelForge 宿主机文件与命令执行已完成', { exact: true })).toBeVisible({ timeout: 20000 });
  await expect.poll(async () => {
    const result = await page.request.get(`/api/v1/sessions/${run.conversationId}/attachments`);
    return (await result.json()).data.some((file: { filename: string }) => file.filename === 'output/report.txt');
  }).toBe(true);
  await page.reload();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: /report.txt/ }).first().click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toContain('report.txt');
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream!) chunks.push(Buffer.from(chunk));
  expect(Buffer.concat(chunks).toString()).toBe('verified evidence');
  const tools = await page.request.get(`/api/v1/runs/${run.id}/tools`);
  const calls = (await tools.json()).data;
  expect(
    calls.map((tool: { name: string; status: string }) => ({
      name: tool.name,
      status: tool.status,
    })),
    JSON.stringify(calls),
  ).toEqual([
    { name: 'read', status: 'success' },
    { name: 'write', status: 'success' },
    { name: 'edit', status: 'success' },
    { name: 'bash', status: 'success' },
  ]);
});

test('resumes a gateway tool approval after Runtime restart without replaying its side effect', async ({ page }) => {
  await page.goto('/');
  await page.getByPlaceholder('输入账号名称或完整邮箱').fill(email);
  await page.getByPlaceholder('输入账号密码').fill(password);
  await page.getByRole('button', { name: '进入工作台', exact: true }).click();
  await page.getByRole('button', { name: '项目管理', exact: true }).click();
  await page.getByText('Browser persistent project', { exact: true }).first().click();
  await page.getByRole('button', { name: '发起对话', exact: true }).click();
  await page.getByRole('button', { name: '完全访问', exact: true }).click();
  await page.getByRole('radio', { name: /智能批准/ }).click();
  await page.getByRole('textbox', { name: '消息内容', exact: true }).fill('GATEWAY_VALIDATION 请在审批后只执行一次 Python。');
  const submitted = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      /\/sessions\/[^/]+\/runs$/.test(new URL(response.url()).pathname),
  );
  await page.getByRole('button', { name: '发送探测指令', exact: true }).click();
  const run = await (await submitted).json();
  let approvalId = '';
  await expect.poll(async () => {
    const response = await page.request.get('/api/v1/approvals');
    expect(response.ok(), await response.text()).toBe(true);
    const approval = (await response.json()).data.find(
      (item: { id: string; runId: string; status: string }) =>
        item.runId === run.id && item.status === 'pending',
    );
    approvalId = approval?.id ?? '';
    return Boolean(approval);
  }, { timeout: 20000 }).toBe(true);
  expect(
    (
      await (
        await page.request.get('/api/v1/approvals')
      ).json()
    ).data.find((item: { id: string }) => item.id === approvalId)?.toolName,
  ).toBe('bash');

  expect((await page.request.post('/__test/runtime/restart')).ok()).toBe(true);
  const approvalsAfterRestart = await page.request.get('/api/v1/approvals');
  expect(
    (await approvalsAfterRestart.json()).data.some(
      (item: { id: string; status: string }) =>
        item.id === approvalId && item.status === 'pending',
    ),
  ).toBe(true);
  await page
    .locator(`[data-approval-id="${approvalId}"]`)
    .getByRole('button', { name: '批准执行', exact: true })
    .click();
  await expect
    .poll(async () => {
      const response = await page.request.get('/api/v1/approvals');
      return (await response.json()).data.find(
        (item: { id: string }) => item.id === approvalId,
      )?.status;
    })
    .toBe('approved');
  await expect(
    page
      .getByText('SentinelForge Gateway 审批恢复执行已完成', { exact: true })
      .last(),
  ).toBeVisible({ timeout: 30000 });
  await expect
    .poll(async () => {
      const tools = await page.request.get(`/api/v1/runs/${run.id}/tools`);
      return (await tools.json()).data.map(
        (item: { name: string; status: string }) => ({
          name: item.name,
          status: item.status,
        }),
      );
    })
    .toEqual([{ name: 'bash', status: 'success' }]);

  let evidenceId = '';
  await expect
    .poll(async () => {
      const response = await page.request.get(
        `/api/v1/sessions/${run.conversationId}/attachments`,
      );
      const evidence = (await response.json()).data.find(
        (item: { filename: string }) =>
          item.filename === 'output/gateway-recovery.txt',
      );
      evidenceId = evidence?.id ?? '';
      return Boolean(evidence);
    }, { timeout: 20000 })
    .toBe(true);
  const evidence = await page.request.get(
    `/api/v1/artifacts/${evidenceId}/download`,
  );
  expect(evidence.ok(), await evidence.text()).toBe(true);
  expect((await evidence.body()).toString()).toBe('executed once\n');
});

test('saves standalone runtime parameters and shows tool details without manual execution', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1414, height: 826 });
  await page.goto('/');
  await page.getByPlaceholder('输入账号名称或完整邮箱').fill(email);
  await page.getByPlaceholder('输入账号密码').fill(password);
  await page.getByRole('button', { name: '进入工作台', exact: true }).click();
  await page.getByRole('button', { name: '系统管理', exact: true }).click();
  await expect(page.getByRole('button', { name: '平台配置', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '运行参数', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/runtime$/);
  await expect(page.getByRole('button', { name: '运行参数', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: '运行参数', exact: true })).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(/实例显示名称|基础环境|存储配置|SIEM|预算|审计日志保留天数/);
  await page.getByRole('spinbutton', { name: '单次运行最大步数', exact: true }).fill('32');
  await page.getByRole('spinbutton', { name: '工具执行超时（秒）', exact: true }).fill('48');
  await page.getByRole('combobox', { name: '日志级别', exact: true }).selectOption('warn');
  const save = page.getByRole('button', { name: '保存配置', exact: true });
  await save.click();
  await expect(page.getByText('运行参数已保存', { exact: true })).toBeVisible();
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(page.getByRole('spinbutton', { name: '单次运行最大步数', exact: true })).toHaveValue('32');
  await expect(page.getByRole('spinbutton', { name: '工具执行超时（秒）', exact: true })).toHaveValue('48');
  await expect(page.getByRole('combobox', { name: '日志级别', exact: true })).toHaveValue('warn');
  await page.getByRole('combobox', { name: '日志级别', exact: true }).selectOption('info');
  await save.click();
  await expect(save).toBeDisabled();
  for (const suffix of ['', '?tab=general', '?tab=runtime', '?tab=storage']) {
    await page.goto(`/settings/platform${suffix}`);
    await expect(page).toHaveURL(/\/settings\/runtime$/);
    await expect(page.getByRole('spinbutton', { name: '单次运行最大步数', exact: true })).toHaveValue('32');
  }
  await page.getByRole('button', { name: '系统审计日志', exact: true }).click();
  await expect(page.getByRole('button', { name: '导出审计日志' })).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(/\/settings\/audit$/);
  await expect(page.getByRole('heading', { name: '系统审计日志' })).toBeVisible();
  await expect(page.getByRole('button', { name: '导出审计日志' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'runtime-settings.update' }).first()).toContainText('Browser Admin');
  await page.getByRole('searchbox', { name: '搜索审计日志' }).fill('runtime-settings.update');
  await expect(page.locator('tbody tr').first()).toContainText('runtime-settings.update');
  await expect(page.locator('tbody tr').first()).toContainText('Browser Admin');
  // Check absolute timestamps in two browser timezones.
  for (const timezoneId of ['Asia/Shanghai', 'America/Los_Angeles']) {
    const context = await page.context().browser()!.newContext({ timezoneId, storageState: await page.context().storageState() });
    const auditPage = await context.newPage();
    await auditPage.goto(new URL('/settings/audit?q=runtime-settings.update', page.url()).toString());
    const time = auditPage.locator('tbody time').first();
    await expect(time).toHaveText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
    const timestamp = await time.getAttribute('datetime');
    const date = new Date(timestamp!);
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
      timeZone: timezoneId, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(date).map((part) => [part.type, part.value]));
    await expect(time).toHaveText(`${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`);
    await context.close();
  }
  await page.goto('/settings/platform?tab=audit&auditQ=runtime-settings.update');
  await expect(page).toHaveURL(/\/settings\/audit\?q=runtime-settings.update$/);
  await expect(page.getByRole('searchbox', { name: '搜索审计日志' })).toHaveValue('runtime-settings.update');
  await page.getByRole('button', { name: '运行参数', exact: true }).click();
  await expect(page.getByRole('main')).not.toContainText('系统审计日志');
  await page.getByRole('button', { name: 'Tool 基础工具', exact: true }).click();
  await expect(page.getByRole('heading', { name: '核心工具与宿主机 CLI', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '测试', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'write', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'write', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: '参数契约（JSON Schema · 只读）', exact: true })).toBeVisible();
  await expect(page.getByText('Pi 原生底座 · 锁定常开', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'output/verification/tool-details.png', fullPage: false });
  await page.getByRole('button', { name: '模型用量', exact: true }).click();
  await expect(page.getByRole('heading', { name: '模型用量监控' })).toBeVisible();
  await expect(page.getByText('总请求数', { exact: true })).toBeVisible();
  await expect(page.getByText('总 Token', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Token 消耗趋势' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '模型用量汇总表' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '调用历史' })).toBeVisible();
  await expect(page.getByRole('main')).not.toContainText(
    /费用|成本|计费|账单|单价|统计周期费用估算|Agent 角色算力占比|Prompt 缓存复用率|预算占用/
  );
  await page.locator('summary').click();
  await expect(page.getByRole('button', { name: '近 7 天', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '近 7 天', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/usage\?range=7d$/);
  await expect(
    page.getByRole('region', { name: '模型用量汇总表' }).getByRole('columnheader', {
      name: '模型 ID',
    })
  ).toBeVisible();
  await expect(
    page.getByRole('region', { name: '模型用量汇总表' }).getByRole('columnheader', {
      name: '服务商', exact: true,
    })
  ).toBeVisible();
  expect(errors).toEqual([]);
});
