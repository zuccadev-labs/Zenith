/**
 * What may be asked of an image on read (`?width=…&height=…&fit=…&quality=…&format=…`) and the limits of it: only
 * listed sizes and qualities, so nobody makes the server produce endless variants of one file.
 *
 * @module
 */
import { ZenithErrors } from "../../core/errors.ts";

/** Types that can be read. Never SVG: it is a program for its renderer, not pixels. */
export const SOURCE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/gif",
] as const;
export type SourceType = typeof SOURCE_TYPES[number];
export type TargetType = Exclude<SourceType, "image/gif">;
export type ImageFit = "contain" | "cover" | "fill";

/** The `images` section of `zen.config.ts`. */
export interface ImagesConfig {
  /** Widths and heights that may be asked for, in pixels. */
  readonly sizes?: readonly number[];
  /** Qualities that may be asked for, 1 to 100; the first is the default. Default `[80]`. */
  readonly qualities?: readonly number[];
  /** Largest original, in bytes. Default 20 MiB. */
  readonly maxInputBytes?: number;
  /** Most pixels of an original (width × height). Default 40 million. */
  readonly maxPixels?: number;
  /** Seconds one transformation may take. Default 20. */
  readonly timeoutSeconds?: number;
  /** Transformations at once in each process. Default 2. */
  readonly concurrency?: number;
  /** Most variants kept of one file. Default 100. */
  readonly maxVariants?: number;
}

export type ImageSettings = Required<ImagesConfig>;

export interface ImageParams {
  readonly width?: number;
  readonly height?: number;
  readonly fit: ImageFit;
  readonly quality: number;
  /** Null: the format of the original (PNG for a GIF). */
  readonly to: TargetType | null;
}

export interface ImageJob extends Omit<ImageParams, "to"> {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly from: SourceType;
  readonly to: TargetType;
  readonly maxPixels: number;
}

export type ImageResult =
  | { bytes: Uint8Array<ArrayBuffer>; width: number; height: number }
  | { error: string; detail: string };

/** Icons, avatars and the widths of common screens. */
export const DEFAULT_SIZES = [32, 48, 64, 96, 128, 256, 384, 640, 828, 1080, 1280, 1920];
const MAX_SIDE = 8192;
const FITS: readonly string[] = ["contain", "cover", "fill"];
const TARGETS: Record<string, TargetType> = {
  webp: "image/webp",
  avif: "image/avif",
  jpeg: "image/jpeg",
  png: "image/png",
};
const PARAMS = ["width", "height", "fit", "quality", "format"] as const;

/** Checks the configuration; throws, so the app does not boot with an invalid one. */
export function imageSettings(config: ImagesConfig = {}): ImageSettings {
  const int = (name: string, value: unknown, max: number): number => {
    if (Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= max) {
      return value as number;
    }
    throw new Error(
      `images.${name}: an integer from 1 to ${max}, got ${JSON.stringify(value)}.`,
    );
  };
  const list = (name: string, values: unknown, max: number): number[] => {
    if (!Array.isArray(values) || !values.length) {
      throw new Error(`images.${name}: a list with at least one number.`);
    }
    return [...new Set(values.map((v) => int(name, v, max)))];
  };
  return {
    sizes: list("sizes", config.sizes ?? DEFAULT_SIZES, MAX_SIDE).sort((a, b) => a - b),
    qualities: list("qualities", config.qualities ?? [80], 100),
    maxInputBytes: int("maxInputBytes", config.maxInputBytes ?? 20 * 1024 * 1024, 2 ** 30),
    maxPixels: int("maxPixels", config.maxPixels ?? 40_000_000, 200_000_000),
    timeoutSeconds: int("timeoutSeconds", config.timeoutSeconds ?? 20, 300),
    concurrency: int("concurrency", config.concurrency ?? 2, 64),
    maxVariants: int("maxVariants", config.maxVariants ?? 100, 10_000),
  };
}

const invalid = (why: string) => ZenithErrors.invalidRequest(why);

/** What `query` asks of an image; null if nothing. Throws a 400 that says what may be asked. */
export function imageParams(query: URLSearchParams, s: ImageSettings): ImageParams | null {
  const given = PARAMS.filter((p) => query.has(p));
  if (!given.length) return null;
  const twice = given.find((p) => query.getAll(p).length > 1);
  if (twice) throw invalid(`${twice}: only once.`);
  const number = (name: "width" | "height" | "quality", allowed: readonly number[]) => {
    const raw = query.get(name);
    if (raw === null) return undefined;
    const n = /^[1-9]\d{0,4}$/.test(raw) ? Number(raw) : NaN;
    if (!allowed.includes(n)) throw invalid(`${name}: one of ${allowed.join(", ")}.`);
    return n;
  };
  const width = number("width", s.sizes);
  const height = number("height", s.sizes);
  const quality = number("quality", s.qualities) ?? s.qualities[0];
  const fit = query.get("fit") ?? "contain";
  if (!FITS.includes(fit)) throw invalid(`fit: one of ${FITS.join(", ")}.`);
  if (fit !== "contain" && !(width && height)) {
    throw invalid(`fit=${fit} needs width and height.`);
  }
  const format = query.get("format");
  if (format !== null && !Object.hasOwn(TARGETS, format)) {
    throw invalid(`format: one of ${Object.keys(TARGETS).join(", ")}.`);
  }
  return {
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
    fit: fit as ImageFit,
    quality,
    to: format === null ? null : TARGETS[format],
  };
}

/** The one query string of a variant: the same answer always has the same address, for caches and their purge. */
export function canonicalQuery(p: ImageParams, s: ImageSettings): string {
  const out = new URLSearchParams();
  if (p.width) out.set("width", String(p.width));
  if (p.height) out.set("height", String(p.height));
  if (p.fit !== "contain") out.set("fit", p.fit);
  if (p.quality !== s.qualities[0] || p.to === null && !p.width && !p.height) {
    out.set("quality", String(p.quality));
  }
  if (p.to) out.set("format", p.to.slice("image/".length));
  return out.toString();
}
