// My checks for how I read Claude's answer. A fake stands in for the API: no calls, no cost.
import Anthropic from '@anthropic-ai/sdk';
import type { ReceiptV1 } from '@app/schema';
import { describe, expect, it } from 'vitest';
import { claudeApi, createClaudeExtractor, type ClaudeRequest } from '../src/index.ts';

type Answer = Anthropic.Beta.Messages.BetaMessage;

const photo = { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), mediaType: 'image/jpeg' } as const;

const groceries: ReceiptV1 = {
  merchant: { name: 'Loblaws', address: null },
  purchasedOn: '2026-12-01',
  dateAmbiguous: false,
  paymentMethod: 'Debit',
  currency: 'CAD',
  items: [
    { name: 'Bread', quantity: 2, unitPriceCents: 350, originalUnitPriceCents: 399, discountCents: 0, totalCents: 700 },
  ],
  taxes: [],
  subtotalCents: 700,
  discountCents: 0,
  totalCents: 700,
};

// A made-up answer from the API: thinking first, then the JSON, as the real one comes.
// I fill in only the fields my code reads.
function answer(fields: Partial<Answer> & { text?: string }): Answer {
  const { text = JSON.stringify(groceries), ...rest } = fields;
  return {
    id: 'msg_test',
    model: 'claude-haiku-5-5',
    stop_reason: 'end_turn',
    content: [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'text', text, citations: null },
    ],
    usage: { input_tokens: 1500, output_tokens: 300 },
    ...rest,
  } as Answer;
}

// An extractor whose "API" always gives back this answer, and remembers what it was asked.
function extractorAnswering(response: Answer) {
  const sent: ClaudeRequest[] = [];
  const extractor = createClaudeExtractor((request) => {
    sent.push(request);
    return Promise.resolve(response);
  });
  return { extractor, sent };
}

describe('createClaudeExtractor', () => {
  it('returns the receipt the model read, with what it cost', async () => {
    const { extractor, sent } = extractorAnswering(answer({}));

    const result = await extractor.extract(photo, 'haiku');

    expect(sent[0]?.model).toBe('claude-haiku-5-5');
    expect(result).toEqual({
      ok: true,
      model: 'claude-haiku-5-5',
      receipt: groceries,
      rawOutput: {
        id: 'msg_test',
        stopReason: 'end_turn',
        usage: { input_tokens: 1500, output_tokens: 300 },
        text: JSON.stringify(groceries),
      },
    });
  });

  it('says which model really answered', async () => {
    // Sonnet declined and its backup model answered in the same call
    const { extractor } = extractorAnswering(answer({ model: 'claude-sonnet-5' }));

    const result = await extractor.extract(photo, 'sonnet');

    expect(result.model).toBe('claude-sonnet-5');
  });

  it("doesn't trust an answer outside the schema", async () => {
    const zeroBread = { ...groceries, items: [{ ...groceries.items[0]!, quantity: 0 }] };
    const notJson = extractorAnswering(answer({ text: 'Sorry, too blurry' })).extractor;
    const badShape = extractorAnswering(answer({ text: JSON.stringify(zeroBread) })).extractor;

    expect(await notJson.extract(photo, 'haiku')).toMatchObject({ ok: false, problem: expect.stringContaining('schema') as unknown });
    expect(await badShape.extract(photo, 'haiku')).toMatchObject({ ok: false, problem: expect.stringContaining('schema') as unknown });
  });

  it('treats a refusal or a cut-off answer as unusable', async () => {
    const refused = extractorAnswering(answer({ model: 'claude-sonnet-5-5', stop_reason: 'refusal' })).extractor;
    const cutOff = extractorAnswering(answer({ stop_reason: 'max_tokens' })).extractor;

    expect(await refused.extract(photo, 'sonnet')).toMatchObject({
      ok: false,
      model: 'claude-sonnet-5-5',
      problem: 'The model declined to read this photo',
    });
    expect(await cutOff.extract(photo, 'haiku')).toMatchObject({ ok: false, problem: 'The answer was cut off' });
  });

  it('lets API errors through, so the queue can retry the job', async () => {
    const extractor = createClaudeExtractor(() => Promise.reject(new Error('529 overloaded')));

    await expect(extractor.extract(photo, 'haiku')).rejects.toThrow('529 overloaded');
  });
});


describe('claudeApi', () => {
  it('sends my request to the Messages API, with the beta as a header', async () => {
    // A real SDK client, but the fetch is mine: the request never leaves this computer
    const sent: Request[] = [];
    const client = new Anthropic({
      apiKey: 'test-key-not-real',
      maxRetries: 0,
      fetch: (input, init) => {
        sent.push(new Request(input, init));
        return Promise.resolve(Response.json(answer({ model: 'claude-sonnet-5-5' })));
      },
    });
    const extractor = createClaudeExtractor(claudeApi(client));

    const result = await extractor.extract(photo, 'sonnet');

    const request = sent[0]!;
    const body = (await request.json()) as Record<string, unknown>;
    expect(new URL(request.url).pathname).toBe('/v1/messages');
    expect(request.headers.get('anthropic-beta')).toContain('server-side-fallback-2026-07-01');
    expect(body).toMatchObject({ model: 'claude-sonnet-5-5', fallbacks: 'default' });
    expect(body).not.toHaveProperty('betas'); // the SDK moved it into the header
    expect(result).toMatchObject({ ok: true, model: 'claude-sonnet-5-5', receipt: groceries });
  });
});