import type { ReceiptV1 } from '@app/schema';

// The photo the AI gets: already checked and made smaller by the worker.
export type ReceiptImage = {
  bytes: Uint8Array;
  mediaType: 'image/jpeg' | 'image/png' | 'image/webp';
};

// Haiku reads every receipt. Sonnet gets the ones where Haiku's numbers don't add up.
export type ModelTier = 'haiku' | 'sonnet';

// One answer from a model. rawOutput goes to extraction_runs as it is.
// ok: false means the model answered, but I can't use the answer:
// the worker treats it like numbers that don't add up and asks the next model.
export type Extraction =
  | { ok: true; model: string; receipt: ReceiptV1; rawOutput: unknown }
  | { ok: false; model: string; problem: string; rawOutput: unknown };

// Whatever reads receipts: Claude now, a fake in tests, maybe Tesseract + LLM later.
export type ReceiptExtractor = {
  extract(image: ReceiptImage, tier: ModelTier): Promise<Extraction>;
};