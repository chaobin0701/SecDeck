import { access, copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { agentConfigSchema, skillConfigSchema } from '@sentinelforge/contracts';
import { createDatabase } from '@sentinelforge/database';
import { resources, settings } from '@sentinelforge/database/schema';
import { readConfig, rootDirectory } from '@sentinelforge/shared/config';

const defaultAgentPresetSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(100),
  enabled: z.boolean().default(true),
  config: agentConfigSchema,
});

const defaultAgentsFileSchema = z.object({
  schemaVersion: z.literal(1),
  mainAgentId: z.string().min(1).optional(),
  agents: z.array(defaultAgentPresetSchema),
});

const defaultSkillPresetSchema = z.object({
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(100),
  enabled: z.boolean().default(true),
  config: skillConfigSchema,
});

const defaultSkillsFileSchema = z.object({
  schemaVersion: z.literal(1),
  skills: z.array(defaultSkillPresetSchema),
});

export type DefaultAgentsFile = z.infer<typeof defaultAgentsFileSchema>;
export type DefaultSkillsFile = z.infer<typeof defaultSkillsFileSchema>;

async function pathExists(target: string) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function copyDirectoryClean(source: string, destination: string) {
  await mkdir(destination, { recursive: true });
  const entries = await readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue;
    const srcPath = path.join(source, entry.name);
    const destPath = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      await copyDirectoryClean(srcPath, destPath);
    } else if (entry.isFile()) {
      await copyFile(srcPath, destPath);
    }
  }
}

export function resolveDefaultsDirectory(customDir?: string) {
  return customDir ? path.resolve(customDir) : path.join(rootDirectory, 'defaults');
}

export async function loadDefaultPresets(customDir?: string): Promise<{
  defaultsDir: string;
  agentsFile: DefaultAgentsFile | null;
  skillsFile: DefaultSkillsFile | null;
}> {
  const defaultsDir = resolveDefaultsDirectory(customDir);
  const agentsPath = path.join(defaultsDir, 'agents.json');
  const skillsPath = path.join(defaultsDir, 'skills.json');

  let agentsFile: DefaultAgentsFile | null = null;
  let skillsFile: DefaultSkillsFile | null = null;

  if (await pathExists(agentsPath)) {
    const raw = JSON.parse(await readFile(agentsPath, 'utf8'));
    agentsFile = defaultAgentsFileSchema.parse(raw);
  }
  if (await pathExists(skillsPath)) {
    const raw = JSON.parse(await readFile(skillsPath, 'utf8'));
    skillsFile = defaultSkillsFileSchema.parse(raw);
  }

  return { defaultsDir, agentsFile, skillsFile };
}

export async function copyDefaultSkillDirectories(
  dataDirectory: string,
  directories: string[],
  customDefaultsDir?: string,
) {
  const defaultsSkillsDir = path.join(resolveDefaultsDirectory(customDefaultsDir), 'skills');
  if (!(await pathExists(defaultsSkillsDir))) return 0;

  const runtimeSkillsDir = path.join(dataDirectory, 'skills');
  await mkdir(runtimeSkillsDir, { recursive: true });

  let copied = 0;
  for (const directory of directories) {
    if (!directory) continue;
    const srcDir = path.join(defaultsSkillsDir, directory);
    const destDir = path.join(runtimeSkillsDir, directory);
    if (!(await pathExists(srcDir))) continue;
    if (await pathExists(destDir)) continue;
    await copyDirectoryClean(srcDir, destDir);
    copied += 1;
  }
  return copied;
}

export async function syncDefaultsFromDatabase(customDefaultsDir?: string) {
  const config = readConfig();
  const { db, pool } = createDatabase(config.DATABASE_URL);
  const defaultsDir = resolveDefaultsDirectory(customDefaultsDir);
  const defaultSkillsDir = path.join(defaultsDir, 'skills');
  const runtimeSkillsDir = path.join(config.dataDirectory, 'skills');

  try {
    const [routing] = await db.select().from(settings).where(eq(settings.id, 'agent-routing'));
    const mainAgentId =
      routing?.value &&
      typeof routing.value === 'object' &&
      !Array.isArray(routing.value) &&
      typeof (routing.value as Record<string, unknown>).mainAgentId === 'string'
        ? String((routing.value as Record<string, unknown>).mainAgentId)
        : 'agent-coordinator';

    const agentRows = await db
      .select()
      .from(resources)
      .where(eq(resources.kind, 'agents'))
      .orderBy(asc(resources.id));

    const skillRows = await db
      .select()
      .from(resources)
      .where(eq(resources.kind, 'skills'))
      .orderBy(asc(resources.id));

    const agents = agentRows.map((row) => ({
      id: row.id,
      name: row.name,
      enabled: row.enabled,
      config: agentConfigSchema.parse(row.config),
    }));

    const skills = skillRows.map((row) => ({
      id: row.id,
      name: row.name,
      enabled: row.enabled,
      config: skillConfigSchema.parse(row.config),
    }));

    await mkdir(defaultsDir, { recursive: true });
    await writeFile(
      path.join(defaultsDir, 'agents.json'),
      `${JSON.stringify({ schemaVersion: 1, mainAgentId, agents }, null, 2)}\n`,
      'utf8',
    );
    await writeFile(
      path.join(defaultsDir, 'skills.json'),
      `${JSON.stringify({ schemaVersion: 1, skills }, null, 2)}\n`,
      'utf8',
    );

    await rm(defaultSkillsDir, { recursive: true, force: true });
    await mkdir(defaultSkillsDir, { recursive: true });

    let copiedSkillDirs = 0;
    for (const skill of skills) {
      const directory = skill.config.directory;
      if (!directory) continue;
      const srcDir = path.join(runtimeSkillsDir, directory);
      if (!(await pathExists(srcDir))) continue;
      await copyDirectoryClean(srcDir, path.join(defaultSkillsDir, directory));
      copiedSkillDirs += 1;
    }

    return {
      defaultsDir,
      mainAgentId,
      agents: {
        total: agents.length,
        enabled: agents.filter((item) => item.enabled).length,
      },
      skills: {
        total: skills.length,
        enabled: skills.filter((item) => item.enabled).length,
        copiedDirectories: copiedSkillDirs,
      },
    };
  } finally {
    await pool.end();
  }
}
