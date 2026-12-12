import type { Receipts, Users } from '@app/db';
import type { Storage } from '@app/storage';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from './app.ts';

// A fake login provider: our own key pair instead of Clerk or Auth0.
const issuer = 'https://login.test/';
const audience = 'recevio-api';
const provider = await generateKeyPair('RS256');
const stranger = await generateKeyPair('RS256');
const keys = createLocalJWKSet({ keys: [await exportJWK(provider.publicKey)] });

// A fake users table instead of Postgres: it writes down who it was asked about
// and makes up an id, so these tests run without a database.
const askedFor: string[] = [];
const users: Users = {
  idForSubject(subject) {
    askedFor.push(subject);
    return Promise.resolve(`our-id-for-${subject}`);
  },
};

// A fake receipts table: the only photo it knows is knownPhoto, sent earlier by user_123.
const knownPhoto = 'ab'.repeat(32);
const receipts: Receipts = {
  idForPhoto(userId, sha256) {
    const found = userId === 'our-id-for-user_123' && sha256 === knownPhoto;
    return Promise.resolve(found ? 'receipt-from-before' : undefined);
  },
};

// A fake S3: it writes down what it was asked to sign and makes up a link.
const signed: { key: string; size: number; sha256: string }[] = [];
const storage: Storage = {
  uploadUrl(photo) {
    signed.push(photo);
    return Promise.resolve(`https://s3.test/${photo.key}?signature=fake`);
  },
};

const app = buildApp({ auth: { issuer, audience, keys }, users, receipts, storage });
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
  it('returns our user id for a valid token', async () => {
    const response = await getMe(await makeToken());

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ userId: 'our-id-for-user_123' });
  });

  it('never looks up users for a rejected token', async () => {
    askedFor.length = 0;

    await getMe();
    await getMe(await makeToken({ key: stranger.privateKey }));

    expect(askedFor).toEqual([]);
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

describe('POST /v1/uploads', () => {
  const newPhoto = {
    receiptId: '0193b4a0-7c3e-7d2a-9f1e-3b5c8d9e0a1f', // a UUIDv7, like the client makes
    sha256: 'cd'.repeat(32),
    size: 250_000,
  };
  const key = `receipts/our-id-for-user_123/${newPhoto.receiptId}.jpg`;

  async function postUpload(body: object, token?: string) {
    return app.inject({
      method: 'POST',
      url: '/v1/uploads',
      headers: token ? { authorization: `Bearer ${token}` } : {},
      payload: body,
    });
  }

  it('gives an upload link for a new photo', async () => {
    signed.length = 0;

    const response = await postUpload(newPhoto, await makeToken());

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      status: 'upload',
      receiptId: newPhoto.receiptId,
      uploadUrl: `https://s3.test/${key}?signature=fake`,
    });
    expect(signed).toEqual([{ key, size: newPhoto.size, sha256: newPhoto.sha256 }]);
  });

  it('says "exists" for a photo this person already sent', async () => {
    signed.length = 0;

    const response = await postUpload({ ...newPhoto, sha256: knownPhoto }, await makeToken());

    expect(response.json()).toEqual({ status: 'exists', receiptId: 'receipt-from-before' });
    expect(signed).toEqual([]); // no new link for a photo I already have
  });

  it.each([
    ['a receipt id that is not a UUIDv7', { ...newPhoto, receiptId: crypto.randomUUID() }],
    ['a SHA-256 that is not 64 hex characters', { ...newPhoto, sha256: 'abc' }],
    ['a photo over 15 MB', { ...newPhoto, size: 15 * 1024 * 1024 + 1 }],
    ['an empty body', {}],
  ])('rejects %s', async (_, body) => {
    const response = await postUpload(body, await makeToken());

    expect(response.statusCode).toBe(400);
  });

  it('needs a token', async () => {
    expect((await postUpload(newPhoto)).statusCode).toBe(401);
  });
});