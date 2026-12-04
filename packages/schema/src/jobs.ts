import { z } from 'zod';

// Payload of the "extract receipt" queue job. The worker validates it too, never trusts it blindly.
export const ExtractJob = z.object({
  userId: z.uuid(),
  receiptId: z.uuid(),
});

export type ExtractJob = z.infer<typeof ExtractJob>;