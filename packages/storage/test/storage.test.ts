// My checks that the upload link lets in only the photo it was made for.
// They need my local S3 running (docker compose up -d), then: pnpm test:s3
import { createHash, randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { createBucket, createStorage, storageConfigFromEnv } from '../src/index.ts';

// On my machine the settings are in the root .env; in CI they are already set.
if (!process.env.S3_BUCKET) process.loadEnvFile('../../.env');

const config = storageConfigFromEnv();
const storage = createStorage(config);

beforeAll(async () => {
  await createBucket(config);
});

function fakePhoto(size: number, fill: number) {
  const bytes = new Uint8Array(size).fill(fill);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  return { bytes, size, sha256 };
}
type FakePhoto = ReturnType<typeof fakePhoto>;

// Every test writes to its own key, so tests never step on each other.
async function upload(signedFor: FakePhoto, sent: FakePhoto) {
  const key = `test/${randomUUID()}.jpg`;
  const url = await storage.uploadUrl({ key, size: signedFor.size, sha256: signedFor.sha256 });
  return fetch(url, { method: 'PUT', body: sent.bytes });
}

describe('storage.uploadUrl', () => {
  it('accepts the exact photo it was made for', async () => {
    const photo = fakePhoto(1000, 1);

    const response = await upload(photo, photo);

    expect(response.status).toBe(200);
  });

  it('rejects a different photo of the same size', async () => {
    const photo = fakePhoto(1000, 1);
    const other = fakePhoto(1000, 2);

    const response = await upload(photo, other);

    expect(response.status).toBe(400); // BadDigest: the SHA-256 doesn't match
  });

  it('rejects a bigger file', async () => {
    const photo = fakePhoto(1000, 1);
    const bigger = fakePhoto(2000, 1);

    const response = await upload(photo, bigger);

    expect(response.status).toBe(403); // the size is part of the signature
  });
});

describe('storage.photoSha256', () => {
  it('reads the SHA-256 of an uploaded photo from S3', async () => {
    const photo = fakePhoto(1000, 3);
    const key = `test/${randomUUID()}.jpg`;
    const url = await storage.uploadUrl({ key, size: photo.size, sha256: photo.sha256 });
    await fetch(url, { method: 'PUT', body: photo.bytes });

    expect(await storage.photoSha256(key)).toBe(photo.sha256);
  });

  it('finds nothing where no photo was uploaded', async () => {
    expect(await storage.photoSha256(`test/${randomUUID()}.jpg`)).toBeUndefined();
  });
});

describe('storage.readPhoto', () => {
  it('gives back the exact bytes of an uploaded photo', async () => {
    const photo = fakePhoto(1000, 4);
    const key = `test/${randomUUID()}.jpg`;
    const url = await storage.uploadUrl({ key, size: photo.size, sha256: photo.sha256 });
    await fetch(url, { method: 'PUT', body: photo.bytes });

    expect(await storage.readPhoto(key)).toEqual(photo.bytes);
  });

  it('fails where no photo was uploaded', async () => {
    await expect(storage.readPhoto(`test/${randomUUID()}.jpg`)).rejects.toMatchObject({ name: 'NoSuchKey' });
  });
});