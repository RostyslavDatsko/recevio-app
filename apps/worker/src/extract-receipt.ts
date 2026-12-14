import type { ModelTier, ReceiptExtractor } from '@app/ai';
import type { Extractions } from '@app/db';
import { ExtractJob, validateReceipt } from '@app/schema';
import type { Breaker } from './breaker.ts';
import { prepareForAi } from './prepare-photo.ts';

// What the job needs. The worker gives the real ones, tests give fakes.
export type ExtractDeps = {
  extractions: Extractions;
  readPhoto: (key: string) => Promise<Uint8Array>; // the photo's bytes from S3
  extractor: ReceiptExtractor;
  breaker: Breaker;
};

// The parts of graphile-worker's helpers I use, so tests can give a small fake.
export type QueueHelpers = {
  job: { attempts: number; max_attempts: number };
  addJob(identifier: string, payload: unknown, spec: { runAt: Date; maxAttempts: number }): Promise<unknown>;
  logger: { warn(message: string): void };
};

// Haiku first, because it's cheap. Sonnet only when Haiku's answer is no good.
const TIERS: ModelTier[] = ['haiku', 'sonnet'];
const COME_BACK_IN_MS = 60_000;

// The "extract_receipt" job: reads one receipt photo with AI.
// The queue may run it again after an error or a crash, so every step is safe to repeat.
export function createExtractReceipt({ extractions, readPhoto, extractor, breaker }: ExtractDeps) {
  return async (payload: unknown, helpers: QueueHelpers): Promise<void> => {
    // The payload comes from my own database, but I check it like any other input
    const { userId, receiptId } = ExtractJob.parse(payload);

    if (breaker.isOpen()) {
      // The AI keeps failing, so I put the job back for a minute. The new job starts
      // with no attempts used: waiting for the AI costs the receipt nothing.
      await helpers.addJob('extract_receipt', payload, {
        runAt: new Date(Date.now() + COME_BACK_IN_MS),
        maxAttempts: helpers.job.max_attempts,
      });
      return;
    }

    try {
      const started = await extractions.start(userId, receiptId);
      if (!started) return; // already done, waits for a person, or not this user's receipt

      const photo = await prepareForAi(await readPhoto(started.imageKey));
      if (!photo.ok) {
        // Trying again won't fix a broken file, so I don't spend more attempts on it.
        // Only ids go to the log, never what is on the receipt.
        helpers.logger.warn(`Receipt ${receiptId}: ${photo.problem}`);
        await extractions.markFailed(userId, receiptId);
        return;
      }

      for (const tier of TIERS) {
        const result = await breaker.call(() => extractor.extract(photo.image, tier));
        // The schema checked the shape of the answer. Here my code checks the math.
        const problems = result.ok ? validateReceipt(result.receipt).map((problem) => problem.message) : [result.problem];

        // Every try is saved, so I can always see why a receipt ended where it did
        await extractions.saveRun({
          userId,
          receiptId,
          model: result.model,
          rawOutput: result.rawOutput,
          error: problems.length > 0 ? problems.join('; ') : undefined,
        });

        if (result.ok && problems.length === 0) {
          await extractions.complete(userId, receiptId, result.receipt);
          return;
        }
      }

      // Both models tried, and the numbers still don't add up: a person checks it
      await extractions.markNeedsReview(userId, receiptId);
    } catch (error) {
      // The last attempt: I say "failed" honestly instead of leaving it in processing
      if (helpers.job.attempts >= helpers.job.max_attempts) {
        await extractions.markFailed(userId, receiptId);
      }
      throw error; // the queue tries again later, and waits longer each time
    }
  };
}