import type { ReceiptImage } from '@app/ai';
import sharp from 'sharp';

// The client already made the photo small and removed EXIF, but I don't trust the client:
// I check what the file really is and make my own copy for the AI.
const MAX_BYTES = 15 * 1024 * 1024; // the same limit the API puts on uploads
const MAX_PIXELS = 40_000_000; // a small file can unpack into a huge picture: an "image bomb"
const LONGEST_SIDE = 1600; // enough to read small print, and fewer tokens for the AI

export type PreparedPhoto = { ok: true; image: ReceiptImage } | { ok: false; problem: string };

export async function prepareForAi(bytes: Uint8Array): Promise<PreparedPhoto> {
  if (bytes.length > MAX_BYTES) return { ok: false, problem: 'The photo is over 15 MB' };
  if (!isPhoto(bytes)) return { ok: false, problem: 'The file is not a JPEG, PNG or WebP photo' };

  try {
    const jpeg = await sharp(bytes, { limitInputPixels: MAX_PIXELS })
      .rotate() // turns the photo the way the camera was held
      .resize({ width: LONGEST_SIDE, height: LONGEST_SIDE, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 }) // sharp drops EXIF and other metadata unless I ask it to keep them
      .toBuffer();
    return { ok: true, image: { bytes: jpeg, mediaType: 'image/jpeg' } };
  } catch (error) {
    // A broken file, or more pixels than I allow
    return { ok: false, problem: `The photo could not be read (${String(error)})` };
  }
}

// I look at the first bytes of the file ("magic bytes"), not at its name.
function isPhoto(bytes: Uint8Array): boolean {
  const startsWith = (signature: number[], at = 0) => signature.every((byte, i) => bytes[at + i] === byte);

  const jpeg = startsWith([0xff, 0xd8, 0xff]);
  const png = startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  // WebP: "RIFF", then 4 bytes of size, then "WEBP"
  const webp = startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8);
  return jpeg || png || webp;
}