import type { Users } from '@app/db';
import Fastify from 'fastify';
import { verifyBearer, type AuthOptions } from './auth.ts';

declare module 'fastify' {
  interface FastifyRequest {
    userId: string; // our users.id (not the token's sub); I set it after the token check
  }
}

// Routes anyone may call. Every other route needs a valid token.
const publicRoutes = new Set(['/health']);

// Builds the app without starting a server, so tests can call it directly.
export function buildApp(options: { auth: AuthOptions; users: Users; logger?: boolean }) {
  const app = Fastify({ logger: options.logger ?? false });

  app.decorateRequest('userId', '');

  app.addHook('onRequest', async (request, reply) => {
    if (publicRoutes.has(request.routeOptions.url ?? '')) return;

    // subject = this person's id at the login provider (the token's "sub")
    const subject = await verifyBearer(request.headers.authorization, options.auth);
    if (!subject) return reply.code(401).send({ error: 'Unauthorized' });

    // I only touch the database after the token passed, so bad tokens never create users
    request.userId = await options.users.idForSubject(subject);
  });

  app.get('/health', () => ({ status: 'ok' }));

  app.get('/v1/me', (request) => ({ userId: request.userId }));

  return app;
}