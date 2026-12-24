import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { access, constants, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { nativeDefinitions } from "@sentinelforge/tool-registry";
import { sessionWorkspace } from "@sentinelforge/shared/workspaces";
import type { AppConfig } from "@sentinelforge/shared/config";
import type { RuntimeStore } from "./store.js";
import { HostEnvironment } from "./host-environment.js";

export const hostJobSchema = z.object({
  id: z.string().min(1).max(200),
  runId: z.uuid(),
  sessionId: z.uuid(),
  command: z.array(z.string()).min(1),
  timeoutSec: z.number().int().min(1).max(600),
});
export type HostJobInput = z.infer<typeof hostJobSchema>;
interface StoredJob {
  id: string;
  runId: string;
  sessionId: string;
  digest: string;
  status: string;
  result: string | null;
  error: string | null;
}

export async function findProgram(name: string) {
  if (path.isAbsolute(name)) {
    try {
      await access(name, constants.X_OK);
      return name;
    } catch {
      return null;
    }
  }
  for (const directory of (process.env.PATH ?? "/usr/bin:/bin").split(
    path.delimiter,
  )) {
    const filename = path.join(directory, name);
    try {
      await access(filename, constants.X_OK);
      return filename;
    } catch {
      /* Try the next PATH directory. */
    }
  }
  return null;
}

export class HostJobs {
  readonly active = new Map<
    string,
    { controller: AbortController; promise: Promise<void>; runId: string }
  >();
  private sessions = new Set<string>();
  private closing = false;
  private versions = new Map<string, Promise<string | null>>();
  private moduleChecks = new Map<string, Promise<Record<string, boolean>>>();
  constructor(
    readonly config: AppConfig,
    readonly store: RuntimeStore,
  ) {
    store.database
      .exec(`CREATE TABLE IF NOT EXISTS host_jobs (id TEXT PRIMARY KEY, runId TEXT NOT NULL, sessionId TEXT NOT NULL, digest TEXT NOT NULL, status TEXT NOT NULL, result TEXT, error TEXT);
      UPDATE host_jobs SET status='interrupted',error='上次宿主机调用中断，结果需要人工核对' WHERE status='running';`);
  }
  get(id: string) {
    const row = this.store.database
      .prepare("SELECT * FROM host_jobs WHERE id=?")
      .get(id) as unknown as StoredJob | undefined;
    return row
      ? {
          ...row,
          status: row.status === "pending" ? "running" : row.status,
          result: row.result ? JSON.parse(row.result) : null,
        }
      : undefined;
  }
  async start(input: HostJobInput) {
    const digest = createHash("sha256")
      .update(JSON.stringify(input))
      .digest("hex");
    const previous = this.get(input.id);
    if (previous && previous.digest !== digest)
      throw new Error("Job input conflict");
    if (this.closing) throw new Error("Runtime stopping");
    if (
      previous &&
      (previous.status !== "running" || this.active.has(input.id))
    )
      return previous;
    this.store.database
      .prepare(
        "INSERT OR IGNORE INTO host_jobs (id,runId,sessionId,digest,status) VALUES (?,?,?,?,?)",
      )
      .run(input.id, input.runId, input.sessionId, digest, "pending");
    if (
      this.store.metadata(`host-cancelled-call:${input.id}`) ||
      this.store.metadata(`host-cancelled-run:${input.runId}`)
    ) {
      this.store.database
        .prepare(
          "UPDATE host_jobs SET status='cancelled',error='工具执行已取消' WHERE id=? AND status='pending'",
        )
        .run(input.id);
      return this.get(input.id)!;
    }
    const controller = new AbortController();
    const promise = this.execute(input, controller.signal).finally(() =>
      this.active.delete(input.id),
    );
    this.active.set(input.id, { controller, promise, runId: input.runId });
    return this.get(input.id)!;
  }
  private async execute(input: HostJobInput, signal: AbortSignal) {
    let env: HostEnvironment | undefined;
    let locked = false;
    try {
      while (this.sessions.has(input.sessionId) || this.sessions.size >= 10)
        await delay(50, undefined, { signal });
      signal.throwIfAborted();
      this.sessions.add(input.sessionId);
      locked = true;
      const cwd = await sessionWorkspace(
        this.config.dataDirectory,
        input.sessionId,
      );
      env = new HostEnvironment(cwd, input.timeoutSec);
      this.store.database
        .prepare(
          "UPDATE host_jobs SET status='running' WHERE id=? AND status='pending'",
        )
        .run(input.id);
      const program = input.command[0];
      if (!path.isAbsolute(program) && !(await findProgram(program)))
        throw new Error(`未安装依赖程序：${program}`);
      let output = "";
      const execution = await env.exec(
        input.command,
        {
          spill: { afterBytes: 50 * 1024, afterLines: 2000 },
          onOutput: (chunk) => {
            output = (output + chunk).slice(-50 * 1024);
            this.store.event(input.runId, input.sessionId, "tool.output", {
              callId: input.id,
              output,
            });
          },
        },
        withAbortSignal(signal, BACKGROUND_CONTEXT),
      );
      if (!execution.ok) throw execution.error;
      const result: Record<string, unknown> = {
        output,
        exitCode: execution.value.exitCode,
        ...(execution.value.spillPath
          ? {
              truncated: true,
              fullOutputPath: execution.value.spillPath,
              truncationNote:
                "输出超过 50KB 或 2000 行已截断，完整日志已保存至 fullOutputPath（位于 .tmp/，不污染 output/），可按需分段读取。",
            }
          : {}),
      };
      const failed =
        typeof result.exitCode === "number" && result.exitCode !== 0;
      this.store.database
        .prepare(
          "UPDATE host_jobs SET status=?,result=?,error=? WHERE id=? AND status='running'",
        )
        .run(
          failed ? "failed" : "success",
          JSON.stringify(result),
          failed ? "工具执行失败，查看输出与诊断" : null,
          input.id,
        );
    } catch (error) {
      const interrupted = this.closing;
      const status = interrupted
        ? "interrupted"
        : signal.aborted
          ? "cancelled"
          : "failed";
      this.store.database
        .prepare(
          "UPDATE host_jobs SET status=?,error=? WHERE id=? AND status IN ('pending','running')",
        )
        .run(
          status,
          interrupted
            ? "宿主机执行中断，结果需要人工核对"
            : error instanceof Error
              ? error.message
              : "宿主机执行失败",
          input.id,
        );
    } finally {
      await env?.cleanup(BACKGROUND_CONTEXT);
      if (locked) this.sessions.delete(input.sessionId);
    }
  }
  async cancel(id: string) {
    this.store.saveMetadata(`host-cancelled-call:${id}`, true);
    const active = this.active.get(id);
    active?.controller.abort();
    await active?.promise;
    return this.get(id);
  }
  async cancelRun(runId: string) {
    this.store.saveMetadata(`host-cancelled-run:${runId}`, true);
    await Promise.all(
      [...this.active.entries()]
        .filter(([, job]) => job.runId === runId)
        .map(([id]) => this.cancel(id)),
    );
  }
  async close() {
    this.closing = true;
    for (const job of this.active.values()) job.controller.abort();
    await Promise.allSettled(
      [...this.active.values()].map((job) => job.promise),
    );
  }
  private checkRuntimeModules(
    kind: "python" | "node",
    executable: string | null | undefined,
    modules: string[],
  ): Promise<Record<string, boolean>> {
    if (!executable || modules.length === 0) return Promise.resolve({});
    const normalized = [...new Set(modules)].sort();
    const cacheKey = `${kind}:${executable}:${normalized.join(",")}`;
    if (!this.moduleChecks.has(cacheKey)) {
      const payload = JSON.stringify(normalized);
      const args =
        kind === "python"
          ? [
              "-c",
              "import importlib.util, json, sys; print(json.dumps({m: importlib.util.find_spec(m) is not None for m in json.loads(sys.argv[1])}))",
              payload,
            ]
          : [
              "-e",
              "const mods=JSON.parse(process.argv[1]);const out={};for(const m of mods){try{require.resolve(m);out[m]=true}catch{out[m]=false}}console.log(JSON.stringify(out))",
              payload,
            ];
      this.moduleChecks.set(
        cacheKey,
        promisify(execFile)(executable, args, {
          env: {
            PATH: process.env.PATH ?? "/usr/bin:/bin",
            ...(process.env.NODE_PATH
              ? { NODE_PATH: process.env.NODE_PATH }
              : {}),
          },
          timeout: 3000,
          maxBuffer: 16384,
        })
          .then((result) => JSON.parse(result.stdout.trim()) as Record<string, boolean>)
          .catch(() => ({})),
      );
    }
    return this.moduleChecks.get(cacheKey)!;
  }

  async capabilities(
    extraPrograms: string[] = [],
    options?: { pythonModules?: string[]; nodeModules?: string[] },
  ) {
    const programs = Object.fromEntries(
      await Promise.all(
        [
          ...new Set([
            "bash",
            "python3",
            "node",
            "nmap",
            "nuclei",
            "pwsh",
            ...extraPrograms,
          ]),
        ].map(async (name) => [name, await findProgram(name)]),
      ),
    );
    const [pythonModules, nodeModules] = await Promise.all([
      this.checkRuntimeModules(
        "python",
        programs["python3"],
        options?.pythonModules ?? [],
      ),
      this.checkRuntimeModules(
        "node",
        programs["node"],
        options?.nodeModules ?? [],
      ),
    ]);
    const versions = Object.fromEntries(
      await Promise.all(
        ["bash", "python3", "nmap", "nuclei", "pwsh"].map(async (name) => {
          const filename = programs[name];
          if (!filename) return [name, null];
          if (!this.versions.has(filename)) {
            const args =
              name === "pwsh"
                ? [
                    "-NoProfile",
                    "-NonInteractive",
                    "-Command",
                    "$PSVersionTable.PSVersion.ToString()",
                  ]
                : name === "nuclei"
                  ? ["-version"]
                  : ["--version"];
            const probeHome = path.join(os.tmpdir(), "sentinelforge-cli-probe");
            const probeConfig = path.join(probeHome, ".config");
            const probeCache = path.join(probeHome, ".cache");
            this.versions.set(
              filename,
              Promise.all([
                mkdir(probeConfig, { recursive: true }).catch(() => undefined),
                mkdir(probeCache, { recursive: true }).catch(() => undefined),
              ])
                .then(() =>
                  promisify(execFile)(filename, args, {
                    env: {
                      PATH: process.env.PATH ?? "/usr/bin:/bin",
                      HOME: probeHome,
                      XDG_CONFIG_HOME: probeConfig,
                      XDG_CACHE_HOME: probeCache,
                    },
                    timeout: 2000,
                    maxBuffer: 4096,
                  }),
                )
                .then(
                  (result) =>
                    (result.stdout || result.stderr).trim().split("\n")[0],
                )
                .catch(() => null),
            );
          }
          return [name, await this.versions.get(filename)];
        }),
      ),
    );
    return {
      executionMode: "host",
      programs,
      versions,
      pythonModules,
      nodeModules,
      data: nativeDefinitions.map((tool) => {
        const dependency =
          tool.name === "powershell"
            ? "pwsh"
            : tool.name === "bash"
              ? "bash"
              : null;
        const installed =
          tool.name === "codemode" || !dependency || Boolean(programs[dependency]);
        return {
          id: `pi-${tool.name}`,
          name: tool.name,
          title: tool.name,
          description: tool.description,
          category: ["read", "write", "edit"].includes(tool.name)
            ? "filesystem"
            : tool.name === "codemode" || tool.name === "dispatch_workers"
              ? "runtime"
              : tool.name.startsWith("browser_")
                ? "browser"
                : "shell",
          source: "pi-durable",
          executionMode: "host",
          status: installed ? "available" : "not_installed",
          installed,
          executable: installed,
          dependency,
          version: dependency ? versions[dependency] : null,
          path: dependency ? programs[dependency] : null,
        };
      }),
    };
  }
}
