import { CreateBucketCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export type StorageConfig = {
  bucket: string;
  region: string;
  endpoint?: string; // only for my local S3 (SeaweedFS); on real AWS I leave it out
  accessKeyId?: string;
  secretAccessKey?: string;
};

export type Storage = {
  // A link that lets the client PUT exactly this photo (same size, same SHA-256)
  // to this key. It stops working after 5 minutes.
  uploadUrl(photo: { key: string; size: number; sha256: string }): Promise<string>;
  // The SHA-256 of a photo that is already in S3, or undefined if nobody uploaded it yet.
  // I read it from S3 itself, so I never have to trust what the client says.
  photoSha256(key: string): Promise<string | undefined>;
  // The photo's bytes, for the worker. No photo is an error: the receipt says it's there.
  readPhoto(key: string): Promise<Uint8Array>;
};

const LINK_LIFETIME_SECONDS = 5 * 60;

export function storageConfigFromEnv(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  const { S3_BUCKET, S3_REGION } = env;
  if (!S3_BUCKET || !S3_REGION) throw new Error('Missing S3_BUCKET or S3_REGION');
  return {
    bucket: S3_BUCKET,
    region: S3_REGION,
    endpoint: env.S3_ENDPOINT,
    accessKeyId: env.S3_ACCESS_KEY_ID,
    secretAccessKey: env.S3_SECRET_ACCESS_KEY,
  };
}

function s3Client(config: StorageConfig): S3Client {
  return new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    // my local S3 wants http://host/bucket/key instead of http://bucket.host/key
    forcePathStyle: Boolean(config.endpoint),
    credentials:
      config.accessKeyId && config.secretAccessKey
        ? { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey }
        : undefined,
    // I sign the photo's own SHA-256 below, so the SDK must not add a checksum of its own
    requestChecksumCalculation: 'WHEN_REQUIRED',
  });
}

export function createStorage(config: StorageConfig): Storage {
  const s3 = s3Client(config);

  return {
    uploadUrl({ key, size, sha256 }) {
      const command = new PutObjectCommand({
        Bucket: config.bucket,
        Key: key,
        ContentLength: size, // a bigger or smaller file won't match the signature
        // S3 itself refuses the upload if the bytes don't match this fingerprint
        ChecksumSHA256: Buffer.from(sha256, 'hex').toString('base64'),
      });
      return getSignedUrl(s3, command, { expiresIn: LINK_LIFETIME_SECONDS });
    },

    async photoSha256(key) {
      try {
        const photo = await s3.send(
          new HeadObjectCommand({ Bucket: config.bucket, Key: key, ChecksumMode: 'ENABLED' }),
        );
        // every photo goes up through uploadUrl, which always signs a SHA-256
        if (!photo.ChecksumSHA256) throw new Error(`Photo ${key} has no SHA-256`);
        return Buffer.from(photo.ChecksumSHA256, 'base64').toString('hex');
      } catch (error) {
        if ((error as { name?: string }).name === 'NotFound') return undefined;
        throw error;
      }
    },

    async readPhoto(key) {
      const photo = await s3.send(new GetObjectCommand({ Bucket: config.bucket, Key: key }));
      if (!photo.Body) throw new Error(`Photo ${key} came back empty`);
      return photo.Body.transformToByteArray();
    },
  };
}

// Creates the photo bucket if it isn't there yet. Safe to run many times.
export async function createBucket(config: StorageConfig): Promise<void> {
  try {
    await s3Client(config).send(new CreateBucketCommand({ Bucket: config.bucket }));
  } catch (error) {
    const name = (error as { name?: string }).name;
    if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw error;
  }
}