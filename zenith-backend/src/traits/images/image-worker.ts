/**
 * Decodes, resizes and encodes one image, in a worker of its own: ImageMagick as WebAssembly, so a hostile file only
 * reaches this worker's memory, and whoever started it can stop it at any moment.
 *
 * One message in ({@link ImageJob}), one out ({@link ImageResult}).
 *
 * @module
 */
import {
  ColorSpace,
  Gravity,
  ImageMagick,
  initializeImageMagick,
  MagickFormat,
  MagickGeometry,
  MagickImageInfo,
  MagickReadSettings,
  ResourceLimits,
} from "@imagemagick/magick-wasm";
import wasm from "./magick-module.js";
import type { ImageJob, ImageResult } from "./image-params.ts";

const FORMATS = {
  "image/jpeg": MagickFormat.Jpeg,
  "image/png": MagickFormat.Png,
  "image/webp": MagickFormat.WebP,
  "image/avif": MagickFormat.Avif,
  "image/gif": MagickFormat.Gif,
} as const;

/** A refusal the client can act on; anything else is a file that cannot be decoded. */
class Refused extends Error {}

function transform({ bytes, from, to, width, height, fit, quality, maxPixels }: ImageJob) {
  // 4 bytes a pixel for the original, as much for the result, and room to work.
  ResourceLimits.memory = BigInt(maxPixels * 12 + 64 * 1024 * 1024);
  ResourceLimits.disk = 0n;
  const settings = new MagickReadSettings({
    format: FORMATS[from],
    frameIndex: 0,
    frameCount: 1,
  });
  // Only the header: the size is checked before a pixel is decoded.
  const info = MagickImageInfo.create(bytes, settings);
  if (info.width * info.height > maxPixels) {
    throw new Refused(`The image has more than ${maxPixels} pixels.`);
  }
  return ImageMagick.read(bytes, settings, (image) => {
    image.autoOrient();
    if (width || height) {
      // Never larger than the original, except `fill`, which gives exactly what was asked.
      const box = new MagickGeometry(width ?? image.width, height ?? image.height);
      if (fit === "fill") box.ignoreAspectRatio = true;
      else if (fit === "cover" && width && height) {
        const shrink = Math.min(1, image.width / width, image.height / height);
        box.width = Math.max(1, Math.round(width * shrink));
        box.height = Math.max(1, Math.round(height * shrink));
        box.fillArea = true;
      } else box.greater = true;
      image.resize(box);
      if (box.fillArea) image.crop(box.width, box.height, Gravity.Center);
      image.resetPage();
    }
    // Nothing of where, when or with what it was taken is left; the colour profile stays, or the colours would change.
    const profile = image.getColorProfile();
    image.strip();
    if (image.colorSpace === ColorSpace.CMYK) image.colorSpace = ColorSpace.sRGB;
    else if (profile) image.setProfile("icc", profile.data);
    image.quality = quality;
    // Its encoder's default takes several times longer for a file a little smaller; the first visitor waits for it.
    image.settings.setDefine(MagickFormat.Heic, "speed", "8");
    return image.write(FORMATS[to], (data) => ({
      bytes: new Uint8Array(data),
      width: image.width,
      height: image.height,
    }));
  });
}

const worker = self as unknown as {
  onmessage: (e: MessageEvent<ImageJob>) => void;
  postMessage(result: ImageResult, transfer?: Transferable[]): void;
};
// No top-level await: a message sent before the listener is set would be lost.
const ready = initializeImageMagick(wasm);
worker.onmessage = async (e) => {
  // The process that started this worker has no origin; nobody else writes to it.
  if (e.origin !== "") return;
  try {
    await ready;
    const result = transform(e.data);
    worker.postMessage(result, [result.bytes.buffer]);
  } catch (err) {
    worker.postMessage({
      error: err instanceof Refused ? err.message : "The image cannot be read.",
      detail: String((err as Error)?.message ?? err),
    });
  }
};
