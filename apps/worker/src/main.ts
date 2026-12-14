// Starts the worker: it takes jobs from the queue in Postgres and reads receipts with AI.
// It needs Postgres, S3, and an Anthropic key (ANTHROPIC_API_KEY) or `ant auth login`.
import { claudeApi, createClaudeExtractor } from '@app/ai';
import { createExtractions, createPool } from '@app/db';
import { createStorage, storageConfigFromEnv } from '@app/storage';
import { run } from 'graphile-worker';
import { createBreaker } from './breaker.ts';
import { createExtractReceipt } from './extract-receipt.ts';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}

const db = createPool(requireEnv('DATABASE_URL'));
const storage = createStorage(storageConfigFromEnv());

const extractReceipt = createExtractReceipt({
  extractions: createExtractions(db),
  readPhoto: (key) => storage.readPhoto(key),
  extractor: createClaudeExtractor(claudeApi()),
  // 3 failures in a row is fewer than a receipt's 5 attempts, so the breaker
  // opens before one receipt can burn all its attempts on an AI that is down
  breaker: createBreaker({ failuresToOpen: 3, pauseMs: 60_000 }),
});

const runner = await run({
  pgPool: db,
  concurrency: 4, // at most 4 receipts at once, so I stay under the AI's rate limit
  taskList: { extract_receipt: extractReceipt },
});

// On Ctrl+C graphile-worker lets the jobs in hand finish, then stops the process itself
await runner.promise;