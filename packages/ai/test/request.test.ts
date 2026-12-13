// My checks for the request I send to Claude. Nothing here calls the API.
import { describe, expect, it } from 'vitest';
import { buildRequest } from '../src/index.ts';

// The first bytes of a JPEG are enough: the request only carries them.
const photo = { bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), mediaType: 'image/jpeg' } as const;

describe('buildRequest', () => {
  it('sends the photo to Haiku at medium effort', () => {
    const request = buildRequest(photo, 'haiku');

    expect(request.model).toBe('claude-haiku-5-5');
    expect(request.output_config?.effort).toBe('medium');
    // Haiku has no backup model, and it rejects temperature
    expect(request.fallbacks).toBeUndefined();
    expect(request).not.toHaveProperty('temperature');
  });

  it('asks Sonnet to think harder, with a backup model if it declines', () => {
    const request = buildRequest(photo, 'sonnet');

    expect(request.model).toBe('claude-sonnet-5-5');
    expect(request.output_config?.effort).toBe('high');
    expect(request.fallbacks).toBe('default');
    expect(request.betas).toEqual(['server-side-fallback-2026-07-01']);
  });

  it('puts the photo in the message as base64', () => {
    const [message] = buildRequest(photo, 'haiku').messages;

    expect(message?.content).toContainEqual({
      type: 'image',
      source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/4A==' },
    });
  });

  it('asks for JSON in the shape of ReceiptV1', () => {
    const format = buildRequest(photo, 'haiku').output_config?.format;

    expect(format?.type).toBe('json_schema');
    expect(format?.schema).toMatchObject({
      type: 'object',
      required: expect.arrayContaining(['merchant', 'items', 'taxes', 'totalCents']) as unknown,
    });
  });
});