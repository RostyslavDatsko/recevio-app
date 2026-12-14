// One receipt all the way, on my real Postgres and S3: upload, submit, queue, worker, done.
// Only the AI is a fake, so this costs nothing and needs no key.
// Needs pnpm db:migrate, pnpm queue:schema and pnpm storage:setup first. Then: pnpm test:worker
import { createHash, randomUUID } from 'node:crypto';
import type { ModelTier, ReceiptExtractor } from '@app/ai';
import { createExtractions, createPool, createReceipts, createUsers } from '@app/db';
import type { ReceiptV1 } from '@app/schema';
import { createStorage, storageConfigFromEnv } from '@app/storage';
import { runOnce } from 'graphile-worker';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { createBreaker } from '../src/breaker.ts';
import { createExtractReceipt } from '../src/extract-receipt.ts';

// On my machine the settings are in the root .env; in CI they are already set.
if (!process.env.DATABASE_URL) process.loadEnvFile('../../.env');

const db = createPool(process.env.DATABASE_URL!);
const storage = createStorage(storageConfigFromEnv());
const users = createUsers(db);
const receipts = createReceipts(db);

const groceries: ReceiptV1 = {
  merchant: { name: 'Loblaws', address: '60 Carlton St, Toronto, ON' },
  purchasedOn: '2026-12-01',
  dateAmbiguous: false,
  paymentMethod: 'Debit',
  currency: 'CAD',
  items: [
    { name: 'Bread', quantity: 2, unitPriceCents: 350, originalUnitPriceCents: null, discountCents: 0, totalCents: 700 },
    { name: 'Milk 2L', quantity: 1, unitPriceCents: 579, originalUnitPriceCents: null, discountCents: 0, totalCents: 579 },
  ],
  taxes: [],
  subtotalCents: 1279,
  discountCents: 0,
  totalCents: 1279,
};

// The AI stand-in: it "reads" the groceries from any photo and remembers what it was shown
const shown: { tier: ModelTier; mediaType: string }[] = [];
const extractor: ReceiptExtractor = {
  extract: (image, tier) => {
    shown.push({ tier, mediaType: image.mediaType });
    return Promise.resolve({ ok: true, model: `fake-${tier}`, receipt: groceries, rawOutput: { fake: true } });
  },
};

// A test user of my own, deleted at the end with everything that belongs to them
const userId = await users.idForSubject(`test_e2e_${randomUUID()}`);
afterAll(async () => {
  // If the test failed, its job may still wait in the queue for a retry. graphile-worker
  // hides payloads from its public view, so I look in its own table, like the db tests do.
  await db.query(`delete from graphile_worker._private_jobs where payload->>'userId' = $1`, [userId]);
  await db.query('delete from users where id = $1', [userId]);
  await db.end();
});

// Does what the phone does: uploads the photo with the signed link
async function uploadPhoto(receiptId: string) {
  const photo = await sharp({ create: { width: 600, height: 1200, channels: 3, background: '#ffffff' } })
    .jpeg()
    .toBuffer();
  const key = `receipts/${userId}/${receiptId}.jpg`;
  const sha256 = createHash('sha256').update(photo).digest('hex');
  const url = await storage.uploadUrl({ key, size: photo.length, sha256 });
  const response = await fetch(url, { method: 'PUT', body: photo });
  expect(response.status).toBe(200);
  return { key, sha256 };
}

async function queuedJobs() {
  const { rows } = await db.query<{ n: number }>(
    `select count(*)::int as n from graphile_worker.jobs where task_identifier = 'extract_receipt'`,
  );
  return rows[0]!.n;
}

describe('extract_receipt, end to end', () => {
  it('takes a submitted photo all the way to a saved receipt', async () => {
    const receiptId = randomUUID();
    const { key, sha256 } = await uploadPhoto(receiptId);
    await receipts.submit({ userId, receiptId, imageKey: key, sha256 });

    // runOnce runs every job in the queue, and my fake AI would "read" all of them.
    // So I only go on when the job I just queued is the only one there.
    expect(await queuedJobs(), 'Only the job I just queued should be waiting').toBe(1);

    await runOnce({
      pgPool: db,
      noHandleSignals: true, // Ctrl+C belongs to the test runner here
      taskList: {
        extract_receipt: createExtractReceipt({
          extractions: createExtractions(db),
          readPhoto: (photoKey) => storage.readPhoto(photoKey),
          extractor,
          breaker: createBreaker({ failuresToOpen: 3, pauseMs: 60_000 }),
        }),
      },
    });

    // The worker took the job, showed the AI a JPEG and saved what it read
    expect(shown).toEqual([{ tier: 'haiku', mediaType: 'image/jpeg' }]);
    expect(await queuedJobs()).toBe(0);

    const receipt = await db.query(
      `select status, merchant_name, purchased_on::text, total_cents::int from receipts
       where user_id = $1 and id = $2`,
      [userId, receiptId],
    );
    expect(receipt.rows).toEqual([
      { status: 'done', merchant_name: 'Loblaws', purchased_on: '2026-12-01', total_cents: 1279 },
    ]);

    const items = await db.query(
      `select line_no, name, total_cents::int from receipt_items
       where user_id = $1 and receipt_id = $2 order by line_no`,
      [userId, receiptId],
    );
    expect(items.rows).toEqual([
      { line_no: 1, name: 'Bread', total_cents: 700 },
      { line_no: 2, name: 'Milk 2L', total_cents: 579 },
    ]);

    const runs = await db.query(
      `select attempt, model, error from extraction_runs where user_id = $1 and receipt_id = $2`,
      [userId, receiptId],
    );
    expect(runs.rows).toEqual([{ attempt: 1, model: 'fake-haiku', error: null }]);
  });
});