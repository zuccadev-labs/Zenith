/**
 * The `images` piece: what may be asked, the worker over real files of every format, and hostile ones. The whole path
 * over HTTP and MongoDB: tests/integration/images-boot.test.ts.
 */
import { assert, assertEquals, assertThrows } from "@std/assert";
import {
  ColorSpace,
  ImageMagick,
  initializeImageMagick,
  MagickFormat,
  MagickImageInfo,
} from "@imagemagick/magick-wasm";
import wasm from "../../src/traits/images/magick-module.js";
import {
  canonicalQuery,
  type ImageJob,
  imageParams,
  imageSettings,
} from "../../src/traits/images/image-params.ts";
import { inWorker } from "../../src/traits/images/images.trait.ts";

await initializeImageMagick(wasm);

/** A picture with noise, as a photo has, in `format`. */
function picture(
  w: number,
  h: number,
  format: MagickFormat,
  exif = false,
): Uint8Array<ArrayBuffer> {
  const head = new TextEncoder().encode(`P6 ${w} ${h} 255\n`);
  const ppm = new Uint8Array(head.length + w * h * 3);
  ppm.set(head);
  for (let i = head.length; i < ppm.length; i++) ppm[i] = (i * 7919 >> 3) & 255;
  return ImageMagick.read(ppm, MagickFormat.Ppm, (im) => {
    if (exif) im.setAttribute("comment", "taken at home");
    return im.write(format, (d) => new Uint8Array(d));
  });
}
const job = (over: Partial<ImageJob>): Promise<any> =>
  inWorker({
    bytes: new Uint8Array(),
    from: "image/png",
    to: "image/webp",
    fit: "contain",
    quality: 80,
    maxPixels: 1_000_000,
    ...over,
  }, 30_000);

Deno.test("images - only listed sizes and qualities, and one address per variant", () => {
  const s = imageSettings({ sizes: [200, 100], qualities: [75, 50] });
  const ask = (q: string) => imageParams(new URLSearchParams(q), s);
  assertEquals(ask("expires=1&sig=a"), null);
  assertEquals(ask("width=100&format=webp"), {
    width: 100,
    fit: "contain",
    quality: 75,
    to: "image/webp",
  });
  for (
    const [q, says] of [
      ["width=101", "one of 100, 200"],
      ["width=1e2", "one of 100, 200"],
      ["width=100&width=200", "only once"],
      ["quality=76", "one of 75, 50"],
      ["fit=cover&width=100", "needs width and height"],
      ["fit=zoom", "contain, cover, fill"],
      ["format=svg", "webp, avif, jpeg, png"],
      ["format=constructor", "webp, avif, jpeg, png"],
    ]
  ) assertThrows(() => ask(q), Error, says);
  const canonical = (q: string) => canonicalQuery(ask(q)!, s);
  assertEquals(canonical("format=webp&quality=75&fit=contain&width=100"), "width=100&format=webp");
  assertEquals(
    canonical("quality=50&fit=cover&height=200&width=100"),
    "width=100&height=200&fit=cover&quality=50",
  );
  for (const q of ["width=100", "quality=75", "fit=contain", "format=avif&quality=50"]) {
    assertEquals(ask(canonical(q)), ask(q), q);
  }
  for (
    const bad of [{ sizes: [] }, { sizes: [0] }, { sizes: [9000] }, { qualities: [101] }, {
      timeoutSeconds: 0,
    }, { maxPixels: 1.5 }]
  ) assertThrows(() => imageSettings(bad), Error, "images.");
});

Deno.test("images - every format in and out, fitted, never enlarged, without metadata", async () => {
  const info = (b: Uint8Array) => {
    const i = MagickImageInfo.create(b);
    return [i.width, i.height, i.format];
  };
  const inputs = {
    "image/jpeg": MagickFormat.Jpeg,
    "image/png": MagickFormat.Png,
    "image/webp": MagickFormat.WebP,
    "image/avif": MagickFormat.Avif,
    "image/gif": MagickFormat.Gif,
  } as const;
  for (const [from, format] of Object.entries(inputs)) {
    const r = await job({ bytes: picture(200, 100, format), from: from as any, width: 64 });
    assertEquals(r.error, undefined, `${from}: ${r.detail}`);
    assertEquals([r.width, r.height], [64, 32], from);
  }
  for (
    const [to, format] of [["image/jpeg", "JPEG"], ["image/png", "PNG"], ["image/avif", "AVIF"]]
  ) {
    const r = await job({ bytes: picture(200, 100, MagickFormat.Png), to: to as any, width: 64 });
    assertEquals(info(r.bytes), [64, 32, format]);
  }
  const sized = async (over: Partial<ImageJob>) => {
    const r = await job({
      bytes: picture(200, 100, MagickFormat.Jpeg, true),
      from: "image/jpeg",
      ...over,
    });
    assert(!new TextDecoder("latin1").decode(r.bytes).includes("taken at home"));
    return [r.width, r.height];
  };
  assertEquals(await sized({ width: 64, height: 64 }), [64, 32]);
  assertEquals(await sized({ width: 64, height: 64, fit: "cover" }), [64, 64]);
  assertEquals(await sized({ width: 64, height: 64, fit: "fill" }), [64, 64]);
  assertEquals(await sized({ width: 800 }), [200, 100]);
  assertEquals(await sized({ width: 400, height: 400, fit: "cover" }), [100, 100]);
});

Deno.test("images - a print photo (CMYK) comes out in the colours of a screen", async () => {
  const cmyk = ImageMagick.read(picture(20, 20, MagickFormat.Png), (im) => {
    im.colorSpace = ColorSpace.CMYK;
    return im.write(MagickFormat.Jpeg, (d) => new Uint8Array(d));
  });
  assertEquals(MagickImageInfo.create(cmyk).colorSpace, ColorSpace.CMYK);
  const r = await job({ bytes: cmyk, from: "image/jpeg", to: "image/jpeg" });
  assertEquals(MagickImageInfo.create(r.bytes).colorSpace, ColorSpace.sRGB);
});

Deno.test("images - a hostile file is an error, and the server goes on", async () => {
  const svg = new TextEncoder().encode(
    `<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><image href="file:///etc/hostname"/></svg>`,
  );
  for (
    const from of ["image/png", "image/jpeg", "image/webp", "image/avif", "image/gif"] as const
  ) {
    assertEquals((await job({ bytes: svg.slice(), from })).error, "The image cannot be read.");
  }
  const big = await job({ bytes: picture(200, 100, MagickFormat.Png), maxPixels: 19_999 });
  assertEquals(big.error, "The image has more than 19999 pixels.");
  // A small file that announces 60000 × 60000: refused by its header, without decoding it.
  const bomb = picture(8, 8, MagickFormat.Jpeg);
  const frame = bomb.findIndex((v, i) => v === 0xff && [0xc0, 0xc2].includes(bomb[i + 1]));
  new DataView(bomb.buffer).setUint32(frame + 5, 60000 * 65536 + 60000);
  assertEquals(
    (await job({ bytes: bomb, from: "image/jpeg", width: 64 })).error,
    "The image has more than 1000000 pixels.",
  );

  const large = picture(3000, 3000, MagickFormat.Png); // before the clock: slow on a busy machine
  const started = Date.now();
  const late = await inWorker({
    bytes: large,
    from: "image/png",
    to: "image/avif",
    fit: "contain",
    quality: 80,
    maxPixels: 10_000_000,
  }, 300);
  assertEquals((late as any).error, "The image takes too long to transform.");
  assert(Date.now() - started < 5000, "stopped at the limit");
});
