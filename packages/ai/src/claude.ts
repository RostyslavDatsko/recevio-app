import Anthropic from '@anthropic-ai/sdk';
import { ReceiptV1 } from '@app/schema';
import type { Extraction, ReceiptExtractor } from './extractor.ts';
import { buildRequest, type ClaudeRequest } from './request.ts';

// The one SDK call I need. The worker gives the real client's call here, tests give a fake.
export type SendToClaude = (request: ClaudeRequest) => Promise<Anthropic.Beta.Messages.BetaMessage>;

// The real call, through the SDK. new Anthropic() finds the key by itself:
// ANTHROPIC_API_KEY, or the profile that `ant auth login` saved.
// Tests pass their own client, so nothing leaves the computer.
export function claudeApi(client = new Anthropic()): SendToClaude {
  return (request) => client.beta.messages.create(request);
}
export function createClaudeExtractor(send: SendToClaude): ReceiptExtractor {
  return {
    async extract(image, tier) {
      // Network and API errors (429, 5xx) are thrown on purpose: the queue retries the job.
      const response = await send(buildRequest(image, tier));

      // The model may think before it answers, so I find the answer by its type, not position.
      const text = response.content.find((block) => block.type === 'text')?.text ?? null;
      // For extraction_runs I keep the answer and what it cost, not the whole response.
      const rawOutput = { id: response.id, stopReason: response.stop_reason, usage: response.usage, text };
      // response.model, not the one I asked for: a backup model may have answered.
      const unusable = (problem: string): Extraction => ({ ok: false, model: response.model, problem, rawOutput });

      if (response.stop_reason === 'refusal') return unusable('The model declined to read this photo');
      if (response.stop_reason === 'max_tokens') return unusable('The answer was cut off');

      // The schema made the model answer in this shape, but I check it again myself.
      const receipt = ReceiptV1.safeParse(readJson(text));
      if (!receipt.success) return unusable('The answer does not match the receipt schema');

      return { ok: true, model: response.model, receipt: receipt.data, rawOutput };
    },
  };
}

function readJson(text: string | null): unknown {
  if (text === null) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}