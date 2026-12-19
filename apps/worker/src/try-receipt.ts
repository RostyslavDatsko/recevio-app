// Reads one receipt photo with the real Claude, the way the worker does, and prints
// what came back. No database, no S3, no queue. Every run is a paid API call.
// Run from the repo root: pnpm try-receipt path/to/photo.jpg
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { claudeApi, createClaudeExtractor, type ModelTier } from '@app/ai';
import { validateReceipt } from '@app/schema';
import { prepareForAi } from './prepare-photo.ts';

const arg = process.argv[2];
if (!arg) throw new Error('Which photo? Run: pnpm try-receipt path/to/photo.jpg');
// pnpm runs this from apps/worker, so I start the path where I typed the command
const path = resolve(process.env.INIT_CWD ?? process.cwd(), arg);

const photo = await prepareForAi(await readFile(path));
if (!photo.ok) throw new Error(photo.problem);
console.log(`The copy for the AI: ${Math.round(photo.image.bytes.length / 1024)} KB JPEG`);

const extractor = createClaudeExtractor(claudeApi());
// The same order as the worker: Sonnet only when Haiku's answer is no good
const tiers: ModelTier[] = ['haiku', 'sonnet'];
let saved = false;

for (const tier of tiers) {
  const started = performance.now();
  const result = await extractor.extract(photo.image, tier);
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  const { usage } = result.rawOutput as { usage: { input_tokens: number; output_tokens: number } };
  console.log(`\n${tier}: ${result.model}, ${seconds} s, ${usage.input_tokens} tokens in, ${usage.output_tokens} out`);

  if (!result.ok) {
    console.log(`No usable answer: ${result.problem}`);
    continue;
  }
  console.log(JSON.stringify(result.receipt, null, 2));

  const problems = validateReceipt(result.receipt);
  if (problems.length === 0) {
    console.log('The numbers add up: the worker would save this receipt as done.');
    saved = true;
    break;
  }
  console.log(`The numbers don't add up:\n- ${problems.map((problem) => problem.message).join('\n- ')}`);
}

if (!saved) console.log('\nBoth models tried: the worker would send this receipt to a person (needs_review).');