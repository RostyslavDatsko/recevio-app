// My checks for the copy of the photo that the AI reads. sharp draws the test photos in memory.
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { prepareForAi } from '../src/prepare-photo.ts';

// A plain white photo of this size and format
function photo(width: number, height: number, format: 'jpeg' | 'png' | 'webp' = 'jpeg') {
  return sharp({ create: { width, height, channels: 3, background: '#ffffff' } })
    .toFormat(format)
    .toBuffer();
}

// The copy for the AI, or the test fails with the reason
async function prepared(bytes: Uint8Array) {
  const result = await prepareForAi(bytes);
  if (!result.ok) throw new Error(result.problem);
  return result.image;
}

async function sizeOf(bytes: Uint8Array) {
  const { width, height, format } = await sharp(bytes).metadata();
  return { width, height, format };
}

describe('prepareForAi', () => {
  it('shrinks a big photo to 1600 px on the longest side, as JPEG', async () => {
    const image = await prepared(await photo(3200, 2400, 'png'));

    expect(image.mediaType).toBe('image/jpeg');
    expect(await sizeOf(image.bytes)).toEqual({ width: 1600, height: 1200, format: 'jpeg' });
  });

  it('keeps a long receipt long and never enlarges a small photo', async () => {
    const long = await prepared(await photo(1200, 4800, 'webp'));
    const small = await prepared(await photo(800, 600));

    expect(await sizeOf(long.bytes)).toEqual({ width: 400, height: 1600, format: 'jpeg' });
    expect(await sizeOf(small.bytes)).toEqual({ width: 800, height: 600, format: 'jpeg' });
  });

  it('removes EXIF, where GPS coordinates can hide', async () => {
    const withExif = await sharp(await photo(100, 100))
      .withExif({ IFD0: { ImageDescription: 'Somewhere in Toronto' } })
      .toBuffer();
    expect((await sharp(withExif).metadata()).exif).toBeDefined();

    const image = await prepared(withExif);

    expect((await sharp(image.bytes).metadata()).exif).toBeUndefined();
  });

  it('refuses a file that is not a JPEG, PNG or WebP, whatever its name says', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>');
    const pdf = Buffer.from('%PDF-1.7 not a photo');
    const wav = Buffer.from('RIFF\0\0\0\0WAVEfmt ');

    for (const file of [svg, pdf, wav]) {
      expect(await prepareForAi(file)).toEqual({ ok: false, problem: 'The file is not a JPEG, PNG or WebP photo' });
    }
  });

  it('refuses a file over 15 MB without opening it', async () => {
    const huge = new Uint8Array(15 * 1024 * 1024 + 1);
    huge.set([0xff, 0xd8, 0xff]); // starts like a JPEG

    expect(await prepareForAi(huge)).toEqual({ ok: false, problem: 'The photo is over 15 MB' });
  });

  it('refuses an image bomb: a small file with too many pixels', async () => {
    const bomb = await photo(6400, 6400); // ~240 KB on disk, 41 megapixels inside
    expect(bomb.length).toBeLessThan(1024 * 1024);

    expect(await prepareForAi(bomb)).toMatchObject({ ok: false, problem: expect.stringContaining('could not be read') as unknown });
  });

  it('refuses a broken photo', async () => {
    const whole = await photo(800, 600);
    const cut = whole.subarray(0, whole.length / 2);

    expect(await prepareForAi(cut)).toMatchObject({ ok: false, problem: expect.stringContaining('could not be read') as unknown });
  });
});