import { betterAuth } from 'better-auth';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { admin, bearer, openAPI, twoFactor } from 'better-auth/plugins';
import { apiKey } from '@better-auth/api-key';
import { createAuthMiddleware } from 'better-auth/api';
import { APIError } from 'better-auth/api';
import { eq } from 'drizzle-orm';
import type { Database } from '@sentinelforge/database';
import * as schema from '@sentinelforge/database/schema';
import type { AppConfig } from '@sentinelforge/shared/config';

export function createAuth(db: Database, config: AppConfig) {
  return betterAuth({
    appName: 'SecDeck',
    baseURL: config.APP_URL,
    secret: config.BETTER_AUTH_SECRET,
    trustedOrigins: (request) => {
      const origin = request?.headers.get('origin');
      const requestOrigin = request ? new URL(request.url).origin : undefined;
      // Unlisted origins reach this handler without browser cookies and receive signed tokens.
      return [
        ...config.trustedOrigins,
        ...(origin && requestOrigin === origin ? [origin] : []),
        ...(config.OPEN_CORS && origin && !request?.headers.has('cookie') ? [origin] : []),
      ];
    },
    database: drizzleAdapter(db, { provider: 'pg', schema }),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
    },
    session: { expiresIn: 60 * 60 * 24 * 7, cookieCache: { enabled: false } },
    rateLimit: { enabled: config.NODE_ENV !== 'test', max: 100, window: 60 },
    advanced: {
      // APP_URL is the source of truth. Production deployments can expose an
      // HTTP origin directly until TLS is terminated by a reverse proxy.
      useSecureCookies: new URL(config.APP_URL).protocol === 'https:',
    },
    plugins: [
      admin(),
      bearer({ requireSignature: true }),
      openAPI({ disableDefaultReference: true }),
      twoFactor({ issuer: 'SecDeck' }),
      apiKey({ defaultPrefix: 'sf_', rateLimit: { maxRequests: 120, timeWindow: 60000 } }),
    ],
    hooks: {
      before: createAuthMiddleware(async (context) => {
        if (context.path === '/sign-in/email') {
          const email = String(context.body?.email ?? '').toLowerCase();
          const [record] = await db
            .select({ banned: schema.user.banned })
            .from(schema.user)
            .where(eq(schema.user.email, email));
          if (record?.banned) throw new APIError('FORBIDDEN', { message: '账号已停用' });
        }
      }),
    },
  });
}
export type Auth = ReturnType<typeof createAuth>;
