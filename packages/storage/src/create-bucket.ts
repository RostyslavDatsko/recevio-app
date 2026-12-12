// I run this once on a new machine (and in CI) to create the photo bucket. Safe to repeat.
import { createBucket, storageConfigFromEnv } from './index.ts';

await createBucket(storageConfigFromEnv());
console.log('Photo bucket is ready');