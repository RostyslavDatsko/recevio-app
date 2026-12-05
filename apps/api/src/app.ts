import Fastify from 'fastify';

// Builds the app without starting a server, so tests can call it directly.
export function buildApp(options: { logger?: boolean } = {}) {
  const app = Fastify({ logger: options.logger ?? false });

  app.get('/health', () => ({ status: 'ok' }));

  return app;
}