// My checks for the extract_receipt job. Everything around it is a fake:
// no database, no S3, no AI calls. Only the photo is real, drawn by sharp.
import type { Extraction, ModelTier, ReceiptExtractor } from '@app/ai';
import type { Extractions } from '@app/db';
import type { ReceiptV1 } from '@app/schema';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { createBreaker } from '../src/breaker.ts';
import { createExtractReceipt, type QueueHelpers } from '../src/extract-receipt.ts';

type Run = Parameters<Extractions['saveRun']>[0];

const job = {
  userId: '0193b3a0-0000-7000-8000-000000000001',
  receiptId: '0193b3a0-0000-7000-8000-000000000002',
};

const photo = await sharp({ create: { width: 600, height: 1200, channels: 3, background: '#ffffff' } })
  .jpeg()
  .toBuffer();

const groceries: ReceiptV1 = {
  merchant: { name: 'Loblaws', address: null },
  purchasedOn: '2026-12-01',
  dateAmbiguous: false,
  paymentMethod: 'Debit',
  currency: 'CAD',
  items: [
    { name: 'Bread', quantity: 2, unitPriceCents: 350, originalUnitPriceCents: null, discountCents: 0, totalCents: 700 },
  ],
  taxes: [],
  subtotalCents: 700,
  discountCents: 0,
  totalCents: 700,
};
// Every number read, but the total doesn't match the items
const wrongTotal: ReceiptV1 = { ...groceries, totalCents: 800 };

// What a model can answer
const read = (model: string, receipt: ReceiptV1): Extraction => ({ ok: true, model, receipt, rawOutput: { text: model } });
const unusable = (model: string, problem: string): Extraction => ({ ok: false, model, problem, rawOutput: { text: null } });

// One receipt in a pretend database, a pretend AI with these answers, and the job wired to them
function setup(options: {
  answers?: Partial<Record<ModelTier, Extraction | Error>>;
  status?: string;
  attempt?: number; // which attempt this is, out of 5
  file?: Uint8Array;
} = {}) {
  const { answers = {}, status = 'uploaded', attempt = 1, file = photo } = options;
  const db = { status, runs: [] as Run[], saved: undefined as ReceiptV1 | undefined };
  const asked: ModelTier[] = [];
  const later: { name: string; payload: unknown; runAt: Date; maxAttempts: number }[] = [];
  const warnings: string[] = [];
  const breaker = createBreaker({ failuresToOpen: 1, pauseMs: 60_000 });

  // Like the real one: a receipt that is done or waits for a person doesn't start again
  const extractions: Extractions = {
    start: () => {
      if (!['uploaded', 'processing', 'failed'].includes(db.status)) return Promise.resolve(undefined);
      db.status = 'processing';
      return Promise.resolve({ imageKey: 'photos/receipt.jpg' });
    },
    saveRun: (run) => Promise.resolve(db.runs.push(run)),
    complete: (_userId, _receiptId, receipt) => {
      db.status = 'done';
      db.saved = receipt;
      return Promise.resolve(true);
    },
    markNeedsReview: () => {
      db.status = 'needs_review';
      return Promise.resolve();
    },
    markFailed: () => {
      db.status = 'failed';
      return Promise.resolve();
    },
  };

  const extractor: ReceiptExtractor = {
    extract: (_image, tier) => {
      asked.push(tier);
      const answer = answers[tier] ?? new Error(`Nobody expected ${tier} to be asked`);
      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    },
  };

  const readPhoto = (key: string) =>
    key === 'photos/receipt.jpg' ? Promise.resolve(file) : Promise.reject(new Error(`No photo at ${key}`));

  const helpers: QueueHelpers = {
    job: { attempts: attempt, max_attempts: 5 },
    addJob: (name, payload, spec) => {
      later.push({ name, payload, ...spec });
      return Promise.resolve();
    },
    logger: { warn: (message) => warnings.push(message) },
  };

  const extract = createExtractReceipt({ extractions, readPhoto, extractor, breaker });
  return { db, asked, later, warnings, breaker, run: () => extract(job, helpers) };
}

describe('extract_receipt', () => {
  it('saves what Haiku read when the numbers add up', async () => {
    const { db, asked, run } = setup({ answers: { haiku: read('claude-haiku-5-5', groceries) } });

    await run();

    expect(asked).toEqual(['haiku']);
    expect(db.status).toBe('done');
    expect(db.saved).toEqual(groceries);
    expect(db.runs).toEqual([{ ...job, model: 'claude-haiku-5-5', rawOutput: { text: 'claude-haiku-5-5' } }]);
  });

  it("asks Sonnet when Haiku's numbers don't add up", async () => {
    const { db, asked, run } = setup({
      answers: { haiku: read('claude-haiku-5-5', wrongTotal), sonnet: read('claude-sonnet-5-5', groceries) },
    });

    await run();

    expect(asked).toEqual(['haiku', 'sonnet']);
    expect(db.status).toBe('done');
    expect(db.saved).toEqual(groceries);
    expect(db.runs.map((run) => [run.model, run.error])).toEqual([
      ['claude-haiku-5-5', '7.00 + taxes 0.00 = 7.00, but the total says 8.00'],
      ['claude-sonnet-5-5', undefined],
    ]);
  });

  it('asks Sonnet when Haiku gives no usable answer', async () => {
    const { db, asked, run } = setup({
      answers: {
        haiku: unusable('claude-haiku-5-5', 'The answer was cut off'),
        sonnet: read('claude-sonnet-5-5', groceries),
      },
    });

    await run();

    expect(asked).toEqual(['haiku', 'sonnet']);
    expect(db.status).toBe('done');
    expect(db.runs[0]?.error).toBe('The answer was cut off');
  });

  it("sends the receipt to a person when Sonnet's numbers don't add up either", async () => {
    const { db, run } = setup({
      answers: { haiku: read('claude-haiku-5-5', wrongTotal), sonnet: read('claude-sonnet-5-5', wrongTotal) },
    });

    await run();

    expect(db.status).toBe('needs_review');
    expect(db.saved).toBeUndefined();
    expect(db.runs).toHaveLength(2);
  });

  it('does nothing for a receipt that is already done', async () => {
    const { db, asked, run } = setup({ status: 'done' });

    await run();

    expect(asked).toEqual([]);
    expect(db.runs).toEqual([]);
    expect(db.status).toBe('done');
  });

  it('marks a broken photo failed at once, without asking the AI', async () => {
    const { db, asked, warnings, run } = setup({ file: Buffer.from('not a photo') });

    await run(); // no error, so the queue doesn't try again

    expect(asked).toEqual([]);
    expect(db.status).toBe('failed');
    expect(warnings).toEqual([`Receipt ${job.receiptId}: The file is not a JPEG, PNG or WebP photo`]);
  });

  it('puts the job back for a minute while the breaker is open', async () => {
    const { db, asked, later, breaker, run } = setup();
    await breaker.call(() => Promise.reject(new Error('529 overloaded'))).catch(() => undefined);
    const before = Date.now();

    await run();

    expect(asked).toEqual([]);
    expect(db.status).toBe('uploaded'); // not even started
    expect(later).toEqual([{ name: 'extract_receipt', payload: job, runAt: expect.any(Date) as unknown, maxAttempts: 5 }]);
    expect(later[0]!.runAt.getTime()).toBeGreaterThanOrEqual(before + 60_000);
  });

  it('lets an AI error through, so the queue tries again later', async () => {
    const { db, breaker, run } = setup({ answers: { haiku: new Error('529 overloaded') }, attempt: 4 });

    await expect(run()).rejects.toThrow('529 overloaded');

    expect(db.status).toBe('processing'); // attempt 4 of 5: one more is left
    expect(breaker.isOpen()).toBe(true); // the breaker counted the error
  });

  it('marks the receipt failed when the last attempt fails', async () => {
    const { db, run } = setup({ answers: { haiku: new Error('529 overloaded') }, attempt: 5 });

    await expect(run()).rejects.toThrow('529 overloaded');

    expect(db.status).toBe('failed');
  });
});