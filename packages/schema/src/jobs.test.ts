import { describe, expect, it } from 'vitest';
import { ExtractJob } from './jobs';

const valid = {
  userId: '3f2a9c1e-8b7d-4c6e-9f1a-2b3c4d5e6f70',
  receiptId: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
};

describe('ExtractJob', () => {
  it('accepts a job with two ids', () => {
    expect(ExtractJob.safeParse(valid).success).toBe(true);
  });

  it('rejects an id that is not a uuid', () => {
    expect(ExtractJob.safeParse({ ...valid, userId: 'not-a-uuid' }).success).toBe(false);
  });

  it('rejects a job without receiptId', () => {
    expect(ExtractJob.safeParse({ userId: valid.userId }).success).toBe(false);
  });
});