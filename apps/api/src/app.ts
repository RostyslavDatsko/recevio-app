import Fastify from 'fastify';
import { verifyBearer, type AuthOptions } from './auth.ts';

declare module 'fastify' {
  interface FastifyRequest {
    userId: string; // set for every request that passed the token check
  }
}

// Routes anyone may call. Every other route needs a valid token.
const publicRoutes = new Set(['/health']);

// Builds the app without starting a server, so tests can call it directly.
export function buildApp(options: { auth: AuthOptions; logger?: boolean }) {
  const app = Fastify({ logger: options.logger ?? false });

  app.decorateRequest('userId', '');

  app.addHook('onRequest', async (request, reply) => {
    if (publicRoutes.has(request.routeOptions.url ?? '')) return;

    const userId = await verifyBearer(request.headers.authorization, options.auth);
    if (!userId) return reply.code(401).send({ error: 'Unauthorized' });

    request.userId = userId;
  });

  app.get('/health', () => ({ status: 'ok' }));

  app.get('/v1/me', (request) => ({ userId: request.userId }));

  return app;
}