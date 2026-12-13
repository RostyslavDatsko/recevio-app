import type Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { ReceiptV1 } from '@app/schema';
import type { ModelTier, ReceiptImage } from './extractor.ts';

export type ClaudeRequest = Anthropic.Beta.Messages.MessageCreateParamsNonStreaming;

// Effort is how hard the model thinks before it answers. These are my first guess;
// the eval on real receipts (days 9–10) will tell me if they are right.
const MODELS = {
  haiku: { model: 'claude-haiku-5-5', effort: 'medium' },
  sonnet: { model: 'claude-sonnet-5-5', effort: 'high' },
} as const;

// The same Zod schema that checks receipts on the server tells the model the shape
// of its answer, so it can only answer with JSON in that shape.
const receiptFormat = betaZodOutputFormat(ReceiptV1);

// The rules match validateReceipt: items − receipt discount = subtotal,
// subtotal + taxes = total, and each line is quantity × unit price − its discount.
const INSTRUCTIONS = `You read photos of Canadian store receipts and return what is printed on them.

Rules:
- Copy what is printed. If a field is missing or you can't read it, use null. Never make up a value.
- Money is in cents, as whole numbers: $4.99 is 499.
- If the photo is not a receipt or can't be read at all, return no items and null for the rest.

Items: every purchased line, in the order printed. Skip headers, loyalty points, "you saved" lines and payment lines.
- quantity: the count, or the weight for weighed items (0.732 for 0.732 kg). 1 if no quantity is printed.
- unitPriceCents: the price per unit actually charged.
- originalUnitPriceCents: the regular price per unit when the line shows a sale price, otherwise null.
- discountCents: a coupon or discount for this line, as a positive number, otherwise 0. When a discount line follows an item, attach it to that item.
- totalCents: the line's amount after its discount, so it equals quantity × unitPriceCents − discountCents.

Receipt:
- discountCents: a discount on the whole receipt, taken off before the subtotal, otherwise 0. Don't repeat line discounts here.
- subtotalCents: the subtotal before taxes.
- taxes: each tax line as printed (HST, GST, PST, QST) with its amount.
- totalCents: the final amount paid.
- purchasedOn: the date as YYYY-MM-DD. If it could be read two ways (03/04/2026), pick the more likely one and set dateAmbiguous to true, otherwise false.
- paymentMethod: as printed ("Visa", "Debit", "Cash"), or null.
- currency: CAD, unless the receipt clearly says USD.`;

export function buildRequest(image: ReceiptImage, tier: ModelTier): ClaudeRequest {
  const { model, effort } = MODELS[tier];
  const request: ClaudeRequest = {
    model,
    // Room for the model's thinking plus a long receipt.
    max_tokens: 16000,
    system: INSTRUCTIONS,
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: image.mediaType,
              data: Buffer.from(image.bytes).toString('base64'),
            },
          },
          { type: 'text', text: 'Read this receipt.' },
        ],
      },
    ],
    output_config: { effort, format: receiptFormat },
  };

  if (tier === 'sonnet') {
    // If Sonnet declines for policy reasons, the API tries its default backup model
    // in the same call. Haiku has no backup model, so I only ask for it here.
    request.betas = ['server-side-fallback-2026-07-01'];
    request.fallbacks = 'default';
  }
  return request;
}