/**
 * @module @zenith/traits/cloud/function-body
 *
 * The parameters of `POST /functions/:name`. JSON as always, or `multipart/form-data` as Parse Server takes it: a text
 * field arrives as a string and a file as `{ filename, contentType, data }`, with `data` a `Buffer`. All of them lie
 * flat in `params`; of two fields with one name, the last stays.
 */
import { Buffer } from "node:buffer";
import { withBodyLimit } from "../../core/body-limit.ts";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { MAX_BASE64_UPLOAD_BYTES } from "../../core/parse-js-body.ts";

/** A file of a multipart call to a function, in its `params`. */
export interface CloudFunctionFile {
  /** The name the caller gave it: never a path to trust. */
  filename: string;
  /** The type the caller says it has; `application/octet-stream` without one. */
  contentType: string;
  data: Buffer;
}

/** The server's limits: `json` for a JSON body (`maxBodyBytes`), `upload` for a file (`files.maxBytes`). */
export interface FunctionBodyLimits {
  json: number;
  upload: number;
}

/** Most parts of one call: the parser holds the server while it reads them, a second for 10 MiB of empty ones. */
const MAX_PARTS = 1_000;

function tooManyParts(type: string, body: Uint8Array): boolean {
  const boundary = /boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(type);
  if (!boundary) return false; // the parser refuses it
  const mark = `--${boundary[1] ?? boundary[2]}`;
  const bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  let marks = 0;
  for (let at = bytes.indexOf(mark); at !== -1; at = bytes.indexOf(mark, at + mark.length)) {
    if (++marks > MAX_PARTS + 1) return true; // the last one closes the body
  }
  return false;
}

const isMultipart = (req: Request): boolean =>
  (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() ===
    "multipart/form-data";

/**
 * `req` with its body read within the limit, and the parameters in it. A JSON body that does not parse gives no
 * parameters; a multipart one answers 107, and one past the limit 413 (116).
 */
export async function functionBody(
  req: Request,
  limits: FunctionBodyLimits,
): Promise<{ req: Request; params: Record<string, unknown> }> {
  if (!isMultipart(req)) {
    const bounded = await withBodyLimit(req, limits.json);
    return { req: bounded, params: await bounded.json().catch(() => ({})) };
  }
  // The whole of it is held in memory, so a server that takes huge files does not take them here.
  const bounded = await withBodyLimit(
    req,
    Math.max(limits.json, Math.min(limits.upload, MAX_BASE64_UPLOAD_BYTES)),
  );
  let form: FormData;
  try {
    const bytes = await bounded.clone().bytes();
    if (tooManyParts(req.headers.get("content-type")!, bytes)) {
      throw new Error(`more than ${MAX_PARTS} parts`);
    }
    form = await bounded.formData();
  } catch (e) {
    throw new ZenithError(
      ZenithErrorCode.INVALID_JSON,
      `Invalid multipart request: ${(e as Error).message}`,
      400,
    );
  }
  const fields = new Map<string, string | CloudFunctionFile>();
  for (const [name, value] of form) {
    fields.set(
      name,
      typeof value === "string" ? value : {
        filename: value.name,
        contentType: value.type.trim() || "application/octet-stream",
        data: Buffer.from(await value.arrayBuffer()),
      },
    );
  }
  // fromEntries defines each name, so a field called `__proto__` is only a field.
  return { req: bounded, params: Object.fromEntries(fields) };
}
