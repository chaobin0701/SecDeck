import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import {
  agentConfigSchema,
  mcpConfigSchema,
  skillConfigSchema,
  toolConfigSchema,
} from '@sentinelforge/contracts';
import { createDatabase } from '@sentinelforge/database';
import { providers, resources, settings } from '@sentinelforge/database/schema';
import { readConfig, rootDirectory } from '@sentinelforge/shared/config';
import { decryptSecret } from '@sentinelforge/shared/crypto';
import {
  initializeSkillDirectories,
  SkillDirectoryStore,
  type ImportedSkillFile,
} from './skill-files.js';

const configResourceSchema = z.object({
  id: z.string().min(1).max(200),
  kind: z.enum(['tools', 'mcp', 'skills', 'agents']),
  name: z.string().min(1).max(100),
  enabled: z.boolean(),
  config: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
  updatedAt: z.string(),
});
const configProviderSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  protocol: z.string().min(1),
  baseUrl: z.string().min(1),
  apiVersion: z.string().min(1),
  encryptedKey: z.string().nullable(),
  isDefault: z.boolean(),
  enabled: z.boolean(),
  models: z.array(z.record(z.string(), z.unknown())),
  lastCheckedAt: z.string().nullable(),
  lastCheckOk: z.boolean().nullable(),
  lastCheckMessage: z.string().nullable(),
  latencyMs: z.number().int().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
const configBundleSchema = z.object({
  schemaVersion: z.union([z.literal(1), z.literal(2)]),
  exportedAt: z.string(),
  source: z.object({
    repository: z.string(),
    gitCommit: z.string(),
  }),
  mainAgentId: z.string().min(1),
  resources: z.array(configResourceSchema),
  skillFiles: z.record(z.string(), z.array(z.object({
    path: z.string().min(1),
    content: z.string(),
    encoding: z.enum(['utf8', 'base64']).default('base64'),
  }))).optional(),
  providers: z.array(configProviderSchema),
  manifest: z.object({
    counts: z.object({
      agents: z.number().int().nonnegative(),
      skills: z.number().int().nonnegative(),
      enabledAgents: z.number().int().nonnegative(),
      enabledSkills: z.number().int().nonnegative(),
      tools: z.number().int().nonnegative(),
      mcp: z.number().int().nonnegative(),
      providers: z.number().int().nonnegative(),
    }),
    resourceHashes: z.record(z.string(), z.string()),
  }),
});
type ConfigBundle = z.infer<typeof configBundleSchema>;

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

function resourceHash(resource: {
  id: string;
  kind: string;
  name: string;
  enabled: boolean;
  config: Record<string, unknown>;
  createdAt?: string;
  updatedAt?: string;
}) {
  return createHash('sha256')
    .update(
      canonicalJson({
        id: resource.id,
        kind: resource.kind,
        name: resource.name,
        enabled: resource.enabled,
        config: resource.config,
      }),
    )
    .digest('hex');
}

function verifyBundle(bundle: ConfigBundle) {
  const counts = {
    agents: bundle.resources.filter((resource) => resource.kind === 'agents').length,
    skills: bundle.resources.filter((resource) => resource.kind === 'skills').length,
    enabledAgents: bundle.resources.filter(
      (resource) => resource.kind === 'agents' && resource.enabled,
    ).length,
    enabledSkills: bundle.resources.filter(
      (resource) => resource.kind === 'skills' && resource.enabled,
    ).length,
    tools: bundle.resources.filter((resource) => resource.kind === 'tools').length,
    mcp: bundle.resources.filter((resource) => resource.kind === 'mcp').length,
    providers: bundle.providers.length,
  };
  if (canonicalJson(counts) !== canonicalJson(bundle.manifest.counts))
    throw new Error('配置包数量清单不一致');
  for (const resource of bundle.resources) {
    if (resourceHash(resource) !== bundle.manifest.resourceHashes[resource.id])
      throw new Error(`配置哈希不一致：${resource.id}`);
  }
  if (
    !bundle.resources.some(
      (resource) =>
        resource.id === bundle.mainAgentId &&
        resource.kind === 'agents' &&
        resource.enabled,
    )
  )
    throw new Error('配置包中的主 Agent 不存在或未启用');
  return counts;
}

export async function exportConfigBundle(output?: string) {
  const config = readConfig();
  const { db, pool } = createDatabase(config.DATABASE_URL);
  try {
    const [allResources, allProviders, routing] = await Promise.all([
      db.select().from(resources),
      db.select().from(providers),
      db.select().from(settings).where(eq(settings.id, 'agent-routing')).limit(1),
    ]);
    const skillStore = new SkillDirectoryStore(config.dataDirectory);
    const hydratedById = new Map(
      await Promise.all(
        allResources
          .filter((resource) => resource.kind === 'skills')
          .map(async (resource) => [resource.id, await skillStore.hydrateRecord(resource)] as const),
      ),
    );
    const bundledResources = allResources.filter((resource) => {
      if (['agents', 'skills', 'mcp'].includes(resource.kind)) return true;
      if (resource.kind !== 'tools') return false;
      const adapter = String(resource.config.adapter ?? '');
      return !resource.id.startsWith('builtin-') && ['cli', 'mcp'].includes(adapter);
    }).map((resource) => hydratedById.get(resource.id) ?? resource);
    const skillFiles: Record<string, ImportedSkillFile[]> = {};
    for (const resource of bundledResources.filter((item) => item.kind === 'skills')) {
      const configValue = skillConfigSchema.parse(resource.config);
      const manifest = await skillStore.scan(configValue.directory!);
      skillFiles[resource.id] = await Promise.all(
        manifest.files
          .filter((entry) => entry.type === 'file')
          .map(async (entry) => ({
            path: entry.path,
            content: (
              await readFile(path.join(skillStore.directoryPath(configValue.directory!), entry.path))
            ).toString('base64'),
            encoding: 'base64' as const,
          })),
      );
    }
    for (const provider of allProviders) {
      if (provider.encryptedKey)
        decryptSecret(provider.encryptedKey, config.ENCRYPTION_KEY);
    }
    const mainAgentId = String(routing[0]?.value.mainAgentId ?? '');
    const gitCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: rootDirectory,
      encoding: 'utf8',
    }).trim();
    const timestamp = new Date().toISOString().replaceAll(/[:.]/g, '-');
    const outputPath = path.resolve(
      rootDirectory,
      output ?? `output/config-bundles/sentinelforge-config-${timestamp}.json`,
    );
    const bundle: ConfigBundle = configBundleSchema.parse({
      schemaVersion: 2,
      exportedAt: new Date().toISOString(),
      source: {
        repository: 'https://github.com/chaobin0701/SecDeck',
        gitCommit,
      },
      mainAgentId,
      resources: bundledResources.map((resource) => ({
        ...resource,
        createdAt: resource.createdAt.toISOString(),
        updatedAt: resource.updatedAt.toISOString(),
      })),
      skillFiles,
      providers: allProviders.map((provider) => ({
        ...provider,
        lastCheckedAt: provider.lastCheckedAt?.toISOString() ?? null,
        createdAt: provider.createdAt.toISOString(),
        updatedAt: provider.updatedAt.toISOString(),
      })),
      manifest: {
        counts: {
          agents: bundledResources.filter((resource) => resource.kind === 'agents').length,
          skills: bundledResources.filter((resource) => resource.kind === 'skills').length,
          enabledAgents: bundledResources.filter(
            (resource) => resource.kind === 'agents' && resource.enabled,
          ).length,
          enabledSkills: bundledResources.filter(
            (resource) => resource.kind === 'skills' && resource.enabled,
          ).length,
          tools: bundledResources.filter((resource) => resource.kind === 'tools').length,
          mcp: bundledResources.filter((resource) => resource.kind === 'mcp').length,
          providers: allProviders.length,
        },
        resourceHashes: Object.fromEntries(
          bundledResources.map((resource) => [
            resource.id,
            resourceHash({
              ...resource,
              createdAt: resource.createdAt.toISOString(),
              updatedAt: resource.updatedAt.toISOString(),
            }),
          ]),
        ),
      },
    });
    await mkdir(path.dirname(outputPath), { recursive: true });
    await writeFile(outputPath, `${JSON.stringify(bundle, null, 2)}\n`, {
      mode: 0o600,
    });
    return {
      outputPath,
      ...bundle.manifest.counts,
      mainAgentId,
      encryptedProviderKeys: bundle.providers.filter(
        (provider) => provider.encryptedKey,
      ).length,
    };
  } finally {
    await pool.end();
  }
}

export async function importConfigBundle(bundlePath: string, dryRun = false) {
  const absolutePath = path.resolve(rootDirectory, bundlePath);
  const bundle = configBundleSchema.parse(
    JSON.parse(await readFile(absolutePath, 'utf8')),
  );
  const counts = verifyBundle(bundle);
  const config = readConfig();
  const configSchemas = {
    tools: toolConfigSchema,
    mcp: mcpConfigSchema,
    skills: skillConfigSchema,
    agents: agentConfigSchema,
  };
  for (const resource of bundle.resources)
    configSchemas[resource.kind].parse(resource.config);
  const skillStore = new SkillDirectoryStore(config.dataDirectory);
  const bundleSkillDirectories = new Set<string>();
  for (const resource of bundle.resources.filter((item) => item.kind === 'skills')) {
    const configValue = skillConfigSchema.parse(resource.config);
    if (configValue.directory) {
      if (bundleSkillDirectories.has(configValue.directory))
        throw new Error(`配置包中的 Skill 目录重复：${configValue.directory}`);
      bundleSkillDirectories.add(configValue.directory);
    }
    const files = bundle.skillFiles?.[resource.id];
    if (files?.length && !files.some((file) => file.path === 'SKILL.md'))
      throw new Error(`技能包缺少 SKILL.md：${resource.id}`);
  }
  for (const provider of bundle.providers) {
    if (provider.encryptedKey)
      decryptSecret(provider.encryptedKey, config.ENCRYPTION_KEY);
  }
  if (dryRun) return { valid: true, bundlePath: absolutePath, ...counts };

  const { db, pool } = createDatabase(config.DATABASE_URL);
  try {
    await db.transaction(async (transaction) => {
      const ids = bundle.resources.map((resource) => resource.id);
      const names = bundle.resources.map((resource) => resource.name);
      const currentSkills = await transaction
        .select()
        .from(resources)
        .where(eq(resources.kind, 'skills'));
      const currentById = await transaction
        .select()
        .from(resources)
        .where(inArray(resources.id, ids));
      const currentByName = await transaction
        .select()
        .from(resources)
        .where(inArray(resources.name, names));
      const expectedById = new Map(
        bundle.resources.map((resource) => [resource.id, resource]),
      );
      const importedSkillIds = new Set(
        bundle.resources
          .filter((resource) => resource.kind === 'skills')
          .map((resource) => resource.id),
      );
      for (const current of currentSkills) {
        if (importedSkillIds.has(current.id)) continue;
        const directory = skillConfigSchema.parse(current.config).directory;
        if (directory && bundleSkillDirectories.has(directory))
          throw new Error(`Skill 目录已被其他配置使用：${directory}`);
      }
      for (const current of currentById) {
        const expected = expectedById.get(current.id);
        if (expected && expected.kind !== current.kind)
          throw new Error(`资源配置类型冲突：${current.id}`);
      }
      for (const current of currentByName) {
        const expected = expectedById.get(current.id);
        if (!expected) throw new Error(`资源名称冲突：${current.id}/${current.name}`);
        if (
          expected.kind !== current.kind ||
          expected.name !== current.name
        )
          throw new Error(`资源名称冲突：${current.id}/${current.name}`);
      }
      for (const provider of bundle.providers) {
        await transaction
          .insert(providers)
          .values({
            ...provider,
            models: provider.models as typeof providers.$inferInsert.models,
            lastCheckedAt: provider.lastCheckedAt
              ? new Date(provider.lastCheckedAt)
              : null,
            createdAt: new Date(provider.createdAt),
            updatedAt: new Date(provider.updatedAt),
          })
          .onConflictDoUpdate({
            target: providers.id,
            set: {
              name: provider.name,
              protocol: provider.protocol,
              baseUrl: provider.baseUrl,
              apiVersion: provider.apiVersion,
              encryptedKey: provider.encryptedKey,
              isDefault: provider.isDefault,
              enabled: provider.enabled,
              models: provider.models as typeof providers.$inferInsert.models,
              lastCheckedAt: provider.lastCheckedAt
                ? new Date(provider.lastCheckedAt)
                : null,
              lastCheckOk: provider.lastCheckOk,
              lastCheckMessage: provider.lastCheckMessage,
              latencyMs: provider.latencyMs,
              updatedAt: new Date(provider.updatedAt),
            },
          });
      }
      for (const resource of bundle.resources) {
        await transaction
          .insert(resources)
          .values({
            ...resource,
            createdAt: new Date(resource.createdAt),
            updatedAt: new Date(resource.updatedAt),
          })
          .onConflictDoUpdate({
            target: resources.id,
            set: {
              kind: resource.kind,
              name: resource.name,
              enabled: resource.enabled,
              config: resource.config,
              updatedAt: new Date(resource.updatedAt),
            },
          });
      }
      await transaction
        .insert(settings)
        .values({
          id: 'agent-routing',
          value: { mainAgentId: bundle.mainAgentId },
        })
        .onConflictDoUpdate({
          target: settings.id,
          set: {
            value: { mainAgentId: bundle.mainAgentId },
            updatedAt: new Date(),
          },
        });
    });
    const imported = await db
      .select()
      .from(resources)
      .where(inArray(resources.id, bundle.resources.map((resource) => resource.id)));
    const importedById = new Map(
      imported.map((resource) => [resource.id, resource]),
    );
    for (const expected of bundle.resources) {
      const current = importedById.get(expected.id);
      if (!current) throw new Error(`导入后缺少配置：${expected.id}`);
      if (
        resourceHash({
          ...current,
          createdAt: current.createdAt.toISOString(),
          updatedAt: current.updatedAt.toISOString(),
        }) !== resourceHash(expected)
      )
        throw new Error(`导入后配置哈希不一致：${expected.id}`);
    }
    const importedSkills = imported.filter((resource) => resource.kind === 'skills');
    for (const resource of importedSkills) {
      const configValue = skillConfigSchema.parse(resource.config);
      const files = bundle.skillFiles?.[resource.id];
      if (files?.length)
        await skillStore.replaceFromFiles(resource, configValue.directory!, files);
      else
        await skillStore.hydrate(resource);
    }
    await initializeSkillDirectories(db, config.dataDirectory);
    return {
      imported: bundle.resources.length,
      bundlePath: absolutePath,
      ...counts,
    };
  } finally {
    await pool.end();
  }
}
