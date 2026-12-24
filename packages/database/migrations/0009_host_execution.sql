UPDATE resources SET config = config - 'image' WHERE kind = 'tools';
--> statement-breakpoint
UPDATE resources SET config = jsonb_set(config, '{description}', '"在 Runtime 宿主机的会话工作目录执行 Python 脚本，网络权限遵循宿主机环境。"'::jsonb) WHERE id = 'builtin-python';
--> statement-breakpoint
UPDATE settings SET value = value - 'sandboxMemoryMb' - 'sandboxRuntime' WHERE id = 'platform';
--> statement-breakpoint
UPDATE approvals SET status = 'expired' WHERE status = 'pending';
--> statement-breakpoint
UPDATE tool_calls SET status = 'interrupted', error = '执行环境已切换为宿主机，结果需要人工核对' WHERE status IN ('pending','running','awaiting_approval');
--> statement-breakpoint
UPDATE runs SET status = 'failed', error = '执行环境已切换为宿主机，请核对历史结果后重新发起任务', completed_at = now() WHERE status NOT IN ('success','failed','cancelled');
--> statement-breakpoint
UPDATE commands SET status = 'done' WHERE status != 'done';
