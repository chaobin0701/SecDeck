import { and, eq, sql } from 'drizzle-orm';
import { resources, settings } from '@sentinelforge/database/schema';
import type { Database } from '@sentinelforge/database';
import { agentConfigSchema } from '@sentinelforge/contracts';
import { HttpError } from './context.js';

// All changes to the main-agent reference and agent availability share this lock.
export const mainAgentLock = sql`select pg_advisory_xact_lock(73319004)`;
export const agentRoutingId = 'agent-routing';

export async function readMainAgent(db: Pick<Database, 'select'>) {
  const [record] = await db.select({ agent: resources }).from(settings)
    .innerJoin(resources, sql`${resources.id} = ${settings.value}->>'mainAgentId'`)
    .where(and(eq(settings.id, agentRoutingId), eq(resources.kind, 'agents'), eq(resources.enabled, true)));
  if (!record || !agentConfigSchema.safeParse(record.agent.config).success) {
    throw new HttpError(422, 'MAIN_AGENT_REQUIRED', '请指定一个配置有效且已启用的主 Agent');
  }
  return record.agent;
}

export async function initializeMainAgent(db: Database, preferredMainAgentId?: string) {
  await db.transaction(async (transaction) => {
    await transaction.execute(mainAgentLock);
    const [existing] = await transaction.select().from(settings).where(eq(settings.id, agentRoutingId));
    if (existing) return;
    let agent: typeof resources.$inferSelect | undefined;
    if (preferredMainAgentId) {
      [agent] = await transaction.select().from(resources)
        .where(and(eq(resources.id, preferredMainAgentId), eq(resources.kind, 'agents')));
    }
    if (!agent) {
      [agent] = await transaction.select().from(resources)
        .where(and(eq(resources.id, 'agent-coordinator'), eq(resources.kind, 'agents')));
    }
    if (!agent) throw new Error('Default main Agent is missing');
    if (!agent.enabled) await transaction.update(resources).set({ enabled: true }).where(eq(resources.id, agent.id));
    await transaction.insert(settings).values({ id: agentRoutingId, value: { mainAgentId: agent.id } });
  });
}

export async function assertAgentRemovable(db: Pick<Database, 'select'>, id: string) {
  const [routing] = await db.select().from(settings).where(eq(settings.id, agentRoutingId));
  if (routing?.value.mainAgentId === id) {
    throw new HttpError(409, 'MAIN_AGENT_PROTECTED', '请先指定另一个主 Agent，再停用或删除当前主 Agent');
  }
}
