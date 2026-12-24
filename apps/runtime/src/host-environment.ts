import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
  ExecutionError,
  type ShellExecOptions,
} from "@earendil-works/pi-durable/env";
import { withAbortSignal, type Context } from "@earendil-works/chord/context";
import { mkdir, mkdtemp, open } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  DEFAULT_COMMAND_LIMITS,
  prepareCgroupScope,
  startProcessTreeGuard,
  type CommandResourceLimits,
  type ResourceViolation,
} from "./command-guard.js";

export class HostEnvironment extends NodeExecutionEnv {
  readonly limits: CommandResourceLimits;

  constructor(
    cwd: string,
    readonly timeoutSec: number,
    limits?: Partial<CommandResourceLimits>,
  ) {
    super({ cwd });
    this.limits = {
      memoryLimitMb: limits?.memoryLimitMb ?? DEFAULT_COMMAND_LIMITS.memoryLimitMb,
      pidsLimit: limits?.pidsLimit ?? DEFAULT_COMMAND_LIMITS.pidsLimit,
    };
  }

  override async exec(
    command: string | readonly string[],
    options: ShellExecOptions | undefined,
    context: Context,
  ) {
    const controller = new AbortController();
    const signals = [
      controller.signal,
      ...(context.abortSignal ? [context.abortSignal] : []),
    ];
    let bytes = 0;
    let exceeded = false;
    let resourceViolation: ResourceViolation | null = null;
    const cgroupScope = await prepareCgroupScope(this.limits);
    const effectiveCommand = cgroupScope ? cgroupScope.wrapCommand(command) : command;
    const stopGuard = cgroupScope
      ? () => undefined
      : startProcessTreeGuard(process.pid, this.limits, (violation) => {
          resourceViolation = violation;
          controller.abort();
        });
    const tmpDir = path.join(this.cwd, ".tmp");
    const configDir = path.join(this.cwd, ".config");
    const cacheDir = path.join(this.cwd, ".cache");
    await Promise.all([
      mkdir(tmpDir, { recursive: true }).catch(() => undefined),
      mkdir(configDir, { recursive: true }).catch(() => undefined),
      mkdir(cacheDir, { recursive: true }).catch(() => undefined),
    ]);
    const environment: Record<string, string> = {
      PATH: process.env.PATH ?? "/usr/bin:/bin",
      HOME: this.cwd,
      TMPDIR: tmpDir,
      XDG_CONFIG_HOME: configDir,
      XDG_CACHE_HOME: cacheDir,
      LANG: process.env.LANG ?? "en_US.UTF-8",
      LC_ALL: process.env.LC_ALL ?? "en_US.UTF-8",
      ...(process.env.PLAYWRIGHT_BROWSERS_PATH
        ? { PLAYWRIGHT_BROWSERS_PATH: process.env.PLAYWRIGHT_BROWSERS_PATH }
        : {}),
      ...(process.env.NUCLEI_TEMPLATES_DIR
        ? { NUCLEI_TEMPLATES_DIR: process.env.NUCLEI_TEMPLATES_DIR }
        : {}),
      ...(process.env.NODE_PATH ? { NODE_PATH: process.env.NODE_PATH } : {}),
    };
    const executionCwd = path.resolve(
      this.cwd,
      options?.cwd ?? ".",
    );
    if (
      executionCwd !== this.cwd &&
      !executionCwd.startsWith(`${this.cwd}${path.sep}`)
    )
      return {
        ok: false as const,
        error: new ExecutionError(
          "unknown",
          "命令工作目录必须位于当前会话目录内",
        ),
      };
    try {
      const result = await super.exec(
        effectiveCommand,
        {
          ...options,
          cwd: executionCwd,
          env: environment,
          inheritEnv: false,
          timeout: Math.min(options?.timeout ?? this.timeoutSec, this.timeoutSec),
          window: undefined,
          onOutput: (text, ctx, info) => {
            bytes += Buffer.byteLength(text);
            if (bytes > 10 * 1024 * 1024) {
              exceeded = true;
              controller.abort();
              return;
            }
            options?.onOutput?.(text, ctx, info);
          },
        },
        withAbortSignal(AbortSignal.any(signals), context),
      );
      if (resourceViolation) {
        return {
          ok: false as const,
          error: new ExecutionError("unknown", (resourceViolation as ResourceViolation).message),
        };
      }
      if (exceeded)
        return {
          ok: false as const,
          error: new ExecutionError("unknown", "工具输出超过 10 MiB，命令已停止"),
        };
      return result;
    } finally {
      stopGuard();
      await cgroupScope?.cleanup();
    }
  }

  override async createTempDir(prefix: string | undefined, _context: Context) {
    return {
      ok: true as const,
      value: await mkdtemp(path.join(this.cwd, ".tmp", prefix ?? "pi-")),
    };
  }

  override async createTempFile(
    options: { prefix?: string; suffix?: string } | undefined,
    _context: Context,
  ) {
    const filename = path.join(
      this.cwd,
      ".tmp",
      `${options?.prefix ?? "pi-"}${randomUUID()}${options?.suffix ?? ""}`,
    );
    const file = await open(filename, "wx", 0o600);
    await file.close();
    return { ok: true as const, value: filename };
  }
}
