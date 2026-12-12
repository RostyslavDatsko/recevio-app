import { createPool, createReceipts, createUsers } from '@app/db';
import { createStorage, storageConfigFromEnv } from '@app/storage';
import { createRemoteJWKSet } from 'jose';
import { buildApp } from './app.ts';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

const db = createPool(requireEnv('DATABASE_URL'));

const app = buildApp({
  logger: true,
  auth: {
    issuer: requireEnv('OIDC_ISSUER'),
    audience: requireEnv('OIDC_AUDIENCE'),
    keys: createRemoteJWKSet(new URL(requireEnv('OIDC_JWKS_URL'))),
  },
  users: createUsers(db),
  receipts: createReceipts(db),
  storage: createStorage(storageConfigFromEnv()),
});
app.addHook('onClose', () => db.end()); // when the server stops, I close the database connections

const port = Number(process.env.PORT ?? 3000);

await app.listen({ port });