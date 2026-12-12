import type { Receipts, Users } from '@app/db';
import type { Storage } from '@app/storage';
import Fastify from 'fastify';
import { z } from 'zod';
import { verifyBearer, type AuthOptions } from './auth.ts';

declare module 'fastify' {
  interface FastifyRequest {
    userId: string; // our users.id (not the token's sub); I set it after the token check
  }
}

// Routes anyone may call. Every other route needs a valid token.
const publicRoutes = new Set(['/health']);

// What the client sends before it uploads a photo. By then it has already shrunk
// the photo, taken its SHA-256 and made the receipt id itself (a UUIDv7).
const UploadRequest = z.object({
  receiptId: z.uuid({ version: 'v7' }),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  size: z.number().int().positive().max(15 * 1024 * 1024), // I never take photos over 15 MB
});

type AppOptions = {
  auth: AuthOptions;
  users: Users;
  receipts: Receipts;
  storage: Storage;
  logger?: boolean;
};

// Builds the app without starting a server, so tests can call it directly.
export function buildApp(options: AppOptions) {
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

  app.post('/v1/uploads', async (request, reply) => {
    const body = UploadRequest.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'Bad request', fields: z.flattenError(body.error).fieldErrors });
    }
    const { receiptId, sha256, size } = body.data;

    // the same photo again (a double tap, a retry): I hand back the receipt that already has it
    const existing = await options.receipts.idForPhoto(request.userId, sha256);
    if (existing) return { status: 'exists', receiptId: existing };

    // the user id is in the key, so nobody can write over someone else's photo
    const key = `receipts/${request.userId}/${receiptId}.jpg`;
    const uploadUrl = await options.storage.uploadUrl({ key, size, sha256 });
    return { status: 'upload', receiptId, uploadUrl };
  });

  return app;
}