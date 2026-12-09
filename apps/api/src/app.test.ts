import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';

// A fake login provider: our own key pair instead of Clerk or Auth0.
const issuer = 'https://login.test/';
const audience = 'recevio-api';
const provider = await generateKeyPair('RS256');
const stranger = await generateKeyPair('RS256');
const keys = createLocalJWKSet({ keys: [await exportJWK(provider.publicKey)] });

const app = buildApp({ auth: { issuer, audience, keys } });
afterAll(() => app.close());

function makeToken(
  options: { key?: typeof provider.privateKey; audience?: string; expiresAt?: number } = {},
) {
  return new SignJWT()
    .setProtectedHeader({ alg: 'RS256' })
    .setSubject('user_123')
    .setIssuer(issuer)
    .setAudience(options.audience ?? audience)
    .setExpirationTime(options.expiresAt ?? '5m')
    .sign(options.key ?? provider.privateKey);
}

async function getMe(token?: string) {
  return app.inject({
    method: 'GET',
    url: '/v1/me',
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

describe('GET /health', () => {
  it('answers ok without a token', async () => {
    const response = await app.inject({ method: 'GET', url: '/health' });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ status: 'ok' });
  });
});

describe('GET /v1/me', () => {
  it('returns the user id from a valid token', async () => {
    const response = await getMe(await makeToken());

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ userId: 'user_123' });
  });

  it('rejects a request without a token', async () => {
    expect((await getMe()).statusCode).toBe(401);
  });

  it('rejects a token signed by someone else', async () => {
    const token = await makeToken({ key: stranger.privateKey });
    expect((await getMe(token)).statusCode).toBe(401);
  });

  it('rejects an expired token', async () => {
    const oneMinuteAgo = Math.floor(Date.now() / 1000) - 60;
    const token = await makeToken({ expiresAt: oneMinuteAgo });
    expect((await getMe(token)).statusCode).toBe(401);
  });

  it('rejects a token made for another app', async () => {
    const token = await makeToken({ audience: 'some-other-app' });
    expect((await getMe(token)).statusCode).toBe(401);
  });
});