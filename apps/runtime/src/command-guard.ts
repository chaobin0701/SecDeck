import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { access, constants, mkdir, readFile, rmdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface CommandResourceLimits {
  memoryLimitMb: number;
  pidsLimit: number;
}

export interface ResourceViolation {
  kind: 'memory' | 'pids';
  observed: number;
  limit: number;
  message: string;
}

export interface CgroupScope {
  cgroupDir: string;
  wrapCommand: (command: string | readonly string[]) => string | readonly string[];
  cleanup: () => Promise<void>;
}

export const DEFAULT_COMMAND_LIMITS: CommandResourceLimits = {
  memoryLimitMb: 2048,
  pidsLimit: 256,
};

let cachedWritableCgroupParent: string | null | undefined;

async function detectWritableCgroupParent(): Promise<string | null> {
  if (cachedWritableCgroupParent !== undefined) return cachedWritableCgroupParent;
  if (process.platform !== 'linux') {
    cachedWritableCgroupParent = null;
    return null;
  }
  try {
    const raw = await readFile('/proc/self/cgroup', 'utf8');
    const v2Line = raw
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line.startsWith('0::'));
    if (!v2Line) {
      cachedWritableCgroupParent = null;
      return null;
    }
    const relPath = v2Line.slice(3).replace(/^\/+/, '');
    const candidate = path.join('/sys/fs/cgroup', relPath);
    await access(candidate, constants.W_OK);
    cachedWritableCgroupParent = candidate;
    return candidate;
  } catch {
    cachedWritableCgroupParent = null;
    return null;
  }
}

function shellQuote(arg: string): string {
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export async function prepareCgroupScope(
  limits: CommandResourceLimits,
): Promise<CgroupScope | null> {
  if (limits.memoryLimitMb <= 0 && limits.pidsLimit <= 0) return null;
  const parent = await detectWritableCgroupParent();
  if (!parent) return null;

  const cgroupDir = path.join(parent, `secdeck-cmd-${randomUUID()}`);
  try {
    await mkdir(cgroupDir, { recursive: false });
    if (limits.memoryLimitMb > 0) {
      await writeFile(
        path.join(cgroupDir, 'memory.max'),
        String(Math.floor(limits.memoryLimitMb) * 1024 * 1024),
      ).catch(() => undefined);
    }
    if (limits.pidsLimit > 0) {
      await writeFile(
        path.join(cgroupDir, 'pids.max'),
        String(Math.floor(limits.pidsLimit)),
      ).catch(() => undefined);
    }
    const procsPath = path.join(cgroupDir, 'cgroup.procs');
    return {
      cgroupDir,
      wrapCommand: (command) => {
        const attach = `echo $$ > ${shellQuote(procsPath)} 2>/dev/null || true`;
        if (typeof command === 'string') {
          return `${attach}; ${command}`;
        }
        const escaped = command.map(shellQuote).join(' ');
        return ['sh', '-c', `${attach}; exec ${escaped}`];
      },
      cleanup: async () => {
        await rmdir(cgroupDir).catch(() => undefined);
      },
    };
  } catch {
    await rmdir(cgroupDir).catch(() => undefined);
    return null;
  }
}

export function computeDescendantStats(
  psOutput: string,
  rootPid: number,
  excludedPids: ReadonlySet<number> = new Set(),
): { childCount: number; totalRssMb: number } {
  const childrenByParent = new Map<number, Array<{ pid: number; rssKb: number }>>();
  for (const line of psOutput.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    if (parts.length < 3) continue;
    const pid = Number(parts[0]);
    const ppid = Number(parts[1]);
    const rssKb = Number(parts[2]);
    if (!Number.isFinite(pid) || !Number.isFinite(ppid) || !Number.isFinite(rssKb)) continue;
    const list = childrenByParent.get(ppid) ?? [];
    list.push({ pid, rssKb });
    childrenByParent.set(ppid, list);
  }

  const visited = new Set<number>([rootPid]);
  const queue: number[] = [rootPid];
  let childCount = 0;
  let totalRssKb = 0;

  while (queue.length > 0) {
    const current = queue.shift()!;
    const kids = childrenByParent.get(current) ?? [];
    for (const kid of kids) {
      if (visited.has(kid.pid) || excludedPids.has(kid.pid)) continue;
      visited.add(kid.pid);
      childCount += 1;
      totalRssKb += Math.max(0, kid.rssKb);
      queue.push(kid.pid);
    }
  }

  return {
    childCount,
    totalRssMb: Math.round((totalRssKb / 1024) * 10) / 10,
  };
}

export function startProcessTreeGuard(
  rootPid: number,
  limits: CommandResourceLimits,
  onViolation: (violation: ResourceViolation) => void,
  intervalMs = 600,
): () => void {
  if (limits.memoryLimitMb <= 0 && limits.pidsLimit <= 0) {
    return () => undefined;
  }
  let stopped = false;
  let polling = false;
  const timer = setInterval(() => {
    if (stopped || polling) return;
    polling = true;
    void execFileAsync('ps', ['-eo', 'pid=,ppid=,rss='], {
      timeout: 1500,
      maxBuffer: 2 * 1024 * 1024,
    })
      .then(({ stdout }) => {
        if (stopped) return;
        const stats = computeDescendantStats(stdout, rootPid);
        if (limits.memoryLimitMb > 0 && stats.totalRssMb > limits.memoryLimitMb) {
          stopped = true;
          clearInterval(timer);
          onViolation({
            kind: 'memory',
            observed: stats.totalRssMb,
            limit: limits.memoryLimitMb,
            message: `[RESOURCE_LIMIT] 命令内存超限（子进程树已用 ${stats.totalRssMb} MiB / 上限 ${limits.memoryLimitMb} MiB），已强制终止`,
          });
          return;
        }
        if (limits.pidsLimit > 0 && stats.childCount > limits.pidsLimit) {
          stopped = true;
          clearInterval(timer);
          onViolation({
            kind: 'pids',
            observed: stats.childCount,
            limit: limits.pidsLimit,
            message: `[RESOURCE_LIMIT] 命令进程数超限（子进程树 ${stats.childCount} 个 / 上限 ${limits.pidsLimit} 个），已强制终止`,
          });
        }
      })
      .catch(() => {
        // Ignore transient ps failures
      })
      .finally(() => {
        polling = false;
      });
  }, intervalMs);
  timer.unref?.();

  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
