// Pictures for a post: a file on this computer (copied into the draft, so later changes to the
// file don't change what's posted) or a public https address.
import fs from "node:fs";
import path from "node:path";
import { SocialError, type SocialContext } from "./types.js";

export const MAX_IMAGE_BYTES = 8_000_000; // Instagram's limit, the smallest of the Meta ones
export type ImageType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

export interface DraftImage {
  /** A copy kept with the draft (a file name in the draft's folder), or a public address. */
  file?: string;
  url?: string;
  type?: ImageType;
  bytes?: number;
  alt?: string;
  /** For messages: the file's name or the address. */
  label: string;
}

/** The picture's type from its first bytes (not its name). */
export function sniff(bytes: Uint8Array): ImageType | undefined {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) return "image/gif";
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return "image/webp";
  return undefined;
}

const EXT: Record<ImageType, string> = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp" };

/** Takes one picture into a draft's folder (a local file) or notes its address (https). */
export async function takeImage(ctx: SocialContext, source: string, alt: string | undefined, folder: string, n: number): Promise<DraftImage> {
  const given = source.trim();
  if (/^https:\/\//i.test(given)) {
    let url: URL;
    try {
      url = new URL(given);
    } catch {
      throw new SocialError(`"${given}" isn't a web address that works.`);
    }
    // Check it's really a picture anyone can reach: Instagram and Threads fetch it themselves later.
    const got = await imageBytes(ctx, { url: url.toString(), label: url.toString() }, folder).catch((err) => {
      throw err instanceof SocialError ? err : new SocialError(`Couldn't download the picture at ${url}. It needs to be a public address anyone can open.`);
    });
    return { url: url.toString(), label: url.toString(), type: got.type, bytes: got.bytes.length, ...(alt ? { alt } : {}) };
  }
  if (/^http:\/\//i.test(given)) throw new SocialError(`Use a picture address that starts with https:// (or a file on this computer): ${given}`);
  const file = path.resolve(given.replace(/^file:\/\//i, ""));
  let bytes: Buffer;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) throw new Error("not a file");
    if (stat.size > MAX_IMAGE_BYTES) throw new SocialError(`${path.basename(file)} is too big (${(stat.size / 1_000_000).toFixed(1)} MB). Use a picture under 8 MB.`);
    bytes = fs.readFileSync(file);
  } catch (err) {
    if (err instanceof SocialError) throw err;
    throw new SocialError(`Couldn't open the picture "${given}". Check that the file is on this computer and the path is right.`);
  }
  const type = sniff(bytes);
  if (!type) throw new SocialError(`${path.basename(file)} isn't a JPEG, PNG, GIF or WebP picture.`);
  fs.mkdirSync(folder, { recursive: true });
  const name = `${n + 1}.${EXT[type]}`;
  fs.writeFileSync(path.join(folder, name), bytes);
  return { file: name, type, bytes: bytes.length, label: path.basename(file), ...(alt ? { alt } : {}) };
}

/** A draft picture's bytes and type: read from the draft's folder, or downloaded from its address. */
export async function imageBytes(ctx: SocialContext, image: DraftImage, folder: string): Promise<{ bytes: Uint8Array; type: ImageType; name: string }> {
  if (image.file) {
    const bytes = fs.readFileSync(path.join(folder, image.file));
    return { bytes, type: image.type ?? sniff(bytes) ?? "image/jpeg", name: image.file };
  }
  let response: Response;
  try {
    response = await ctx.fetch(image.url!, { signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new SocialError(`Couldn't download the picture at ${image.url}.`);
  }
  if (!response.ok) throw new SocialError(`Couldn't download the picture at ${image.url} (status ${response.status}).`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  const type = sniff(bytes);
  if (!type) throw new SocialError(`The address ${image.url} isn't a JPEG, PNG, GIF or WebP picture.`);
  if (bytes.length > MAX_IMAGE_BYTES) throw new SocialError(`The picture at ${image.url} is too big (over 8 MB).`);
  return { bytes, type, name: `picture.${EXT[type]}` };
}
