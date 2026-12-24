import type { FastifyRequest } from 'fastify';
import type { Database } from '@sentinelforge/database';
import type { AppConfig } from '@sentinelforge/shared/config';
import type { Permission } from '@sentinelforge/contracts';
import type { Auth } from './auth.js';
import type { McpConnectionManager } from './tools/mcp.js';

export interface ImpersonationInfo {
  active: true;
  actorId: string;
  actorName: string;
  actorEmail: string;
}

export interface Actor {
  id: string;
  name: string;
  email: string;
  roleId: string;
  permissions: string[];
  sessionToken?: string;
  impersonation?: ImpersonationInfo | null;
}
export interface Services {
  db: Database;
  config: AppConfig;
  auth: Auth;
  mcp?: McpConnectionManager;
}
declare module 'fastify' {
  interface FastifyRequest {
    actor: Actor | null;
  }
}

export class HttpError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export function requirePermission(request: FastifyRequest, permission: Permission): Actor {
  if (!request.actor) throw new HttpError(401, 'UNAUTHENTICATED', '请先登录');
  if (!request.actor.permissions.includes(permission))
    throw new HttpError(403, 'FORBIDDEN', '当前账号没有此操作权限');
  return request.actor;
}
