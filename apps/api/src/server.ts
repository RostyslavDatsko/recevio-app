import { createRemoteJWKSet } from 'jose';
import { buildApp } from './app.ts';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

const app = buildApp({
  logger: true,
  auth: {
    issuer: requireEnv('OIDC_ISSUER'),
    audience: requireEnv('OIDC_AUDIENCE'),
    keys: createRemoteJWKSet(new URL(requireEnv('OIDC_JWKS_URL'))),
  },
});
const port = Number(process.env.PORT ?? 3000);

await app.listen({ port });