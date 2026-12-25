import { RESTController } from "../rest/RESTController.js";
import type { RequestOptions } from "../rest/RESTController.js";
import { ZenithError, ZenithErrorCode } from "../core/ZenithError.js";

/** Options of {@link ZenithUpload}. */
export interface ZenithUploadOptions extends RequestOptions {
  /** The `id` of an upload started before (even in another visit): it goes on with it instead of starting again. */
  id?: string;
  /** Called when an upload starts or goes on, and after each piece the server confirms. */
  onProgress?: (progress: { loaded: number; total: number }) => void;
  /** Bytes per request, 8 MiB by default. A cut loses at most what the current request had not delivered. */
  chunkBytes?: number;
  /** Failures in a row, without a byte of progress, before giving up. 8 by default, about 2 minutes. */
  retries?: number;
}

/** Statuses worth another try: the server is busy, restarting, or has another idea of the offset. */
const RETRIABLE = new Set([408, 409, 423, 425, 429]);

/**
 * @class ZenithUpload
 * A large upload that survives a bad connection: it goes on from the last byte the server has, after a cut, a pause, a
 * restart of the server or a reload of the page. Speaks tus 1.0.0 to `/zen/uploads`; any other tus client works too.
 *
 * @example
 * const upload = new ZenithUpload("video.mp4", file, {
 *   onProgress: ({ loaded, total }) => bar.value = loaded / total,
 * });
 * pauseButton.onclick = () => upload.pause(); // resume(), cancel()
 * const { name, url } = await upload.start();
 * post.set("video", upload.toJSON());
 */
export class ZenithUpload {
  private uploadId: string | undefined;
  private offset = 0;
  private result: { name: string; url: string } | undefined;
  private running: Promise<{ name: string; url: string }> | undefined;
  private request: AbortController | undefined;
  private wake: (() => void) | undefined;
  private state: "active" | "paused" | "cancelled" = "active";

  constructor(
    private readonly name: string,
    private readonly data: Blob,
    private readonly options: ZenithUploadOptions = {},
  ) {
    this.uploadId = options.id;
  }

  /** What identifies this upload on the server, once it started. Store it to go on after a reload. */
  public get id(): string | undefined { return this.uploadId; }
  /** Bytes the server has confirmed. */
  public get loaded(): number { return this.offset; }
  public get paused(): boolean { return this.state === "paused"; }

  /**
   * Uploads, and resolves with the stored name and its URL. While paused it stays pending; after `cancel()`, or when the
   * server refuses the file, it rejects with a `ZenithError`.
   */
  public start(): Promise<{ name: string; url: string }> {
    return this.running ??= this.run();
  }

  /** Stops sending. What the server already has stays there until the upload expires. */
  public pause(): void {
    if (this.state !== "active") return;
    this.state = "paused";
    this.request?.abort();
  }

  public resume(): void {
    if (this.state !== "paused") return;
    this.state = "active";
    this.wake?.();
  }

  /** Gives up and deletes what arrived. */
  public async cancel(): Promise<void> {
    if (this.result || this.state === "cancelled") return;
    this.state = "cancelled";
    this.request?.abort();
    this.wake?.();
    await this.running?.catch(() => {});
    if (!this.uploadId) return;
    await this.send("DELETE", this.path()).catch((e) => {
      if (e?.status !== 404 && e?.status !== 410) throw e;
    });
  }

  /** The file as the value of a field, once it is uploaded. */
  public toJSON(): Record<string, string> {
    if (!this.result) throw new Error("ZenithUpload: the upload has not finished.");
    return { __type: "File", ...this.result };
  }

  private path(): string { return `/zen/uploads/${encodeURIComponent(this.uploadId!)}`; }

  private async send(method: string, path: string, headers: Record<string, string> = {}, body?: Blob): Promise<Response> {
    const { id: _i, onProgress: _p, chunkBytes: _c, retries: _r, ...auth } = this.options;
    this.request = this.state === "cancelled" ? undefined : new AbortController();
    return await RESTController.send(method, path, {
      ...auth,
      as: "response",
      headers: { "Tus-Resumable": "1.0.0", ...headers },
      ...(body ? { rawBody: body, contentType: "application/offset+octet-stream" } : {}),
      ...(this.request ? { signal: this.request.signal } : {}),
    });
  }

  /** Notes the offset an answer gives, and the file if the upload has finished. */
  private read(res: Response): void {
    const offset = Number(res.headers.get("Upload-Offset") ?? NaN);
    if (Number.isSafeInteger(offset)) this.offset = offset;
    const [name, url] = [res.headers.get("Zen-File-Name"), res.headers.get("Zen-File-Url")];
    if (name && url) this.result = { name, url };
    this.options.onProgress?.({ loaded: this.offset, total: this.data.size });
  }

  private async step(asked: boolean): Promise<void> {
    if (!this.uploadId) {
      const type = this.data.type || "application/octet-stream";
      const res = await this.send("POST", "/zen/uploads", {
        "Upload-Length": String(this.data.size),
        "Upload-Metadata": `filename ${base64(this.name)},filetype ${base64(type)}`,
      });
      this.uploadId = res.headers.get("Location")?.split("/").pop();
      if (!this.uploadId) throw new ZenithError(ZenithErrorCode.FILE_SAVE_ERROR, "The server gave no upload address.");
      this.read(res);
    } else if (!asked) {
      const res = await this.send("HEAD", this.path());
      if (Number(res.headers.get("Upload-Length")) !== this.data.size) {
        throw Object.assign(
          new ZenithError(ZenithErrorCode.INVALID_QUERY, "This is not the file the upload was started with."),
          { status: 400 },
        );
      }
      this.read(res);
    } else {
      const piece = this.data.slice(this.offset, this.offset + (this.options.chunkBytes ?? 8 * 1024 * 1024));
      this.read(await this.send("PATCH", this.path(), { "Upload-Offset": String(this.offset) }, piece));
    }
  }

  private async run(): Promise<{ name: string; url: string }> {
    let failures = 0;
    let asked = !this.uploadId; // whether `offset` is what the server has
    while (!this.result) {
      if (this.state === "paused") {
        await new Promise<void>((r) => this.wake = r);
        asked = !this.uploadId;
      }
      if (this.state === "cancelled") throw new ZenithError(ZenithErrorCode.FILE_SAVE_ERROR, "The upload was cancelled.");
      const before = this.offset;
      try {
        await this.step(asked);
        asked = true;
        if (this.offset > before) failures = 0;
      } catch (e) {
        if (this.state !== "active") continue;
        const status = (e as { status?: number }).status;
        if (status !== undefined && status < 500 && !RETRIABLE.has(status)) throw e;
        if (++failures > (this.options.retries ?? 8)) throw e;
        asked = !this.uploadId;
        // A pause or a cancellation does not wait for the next try.
        const wait = Math.min(1000 * 2 ** (failures - 1), 30_000) * (0.5 + Math.random() / 2);
        await new Promise<void>((r) => {
          const timer = setTimeout(r, wait);
          this.wake = () => { clearTimeout(timer); r(); };
        });
      }
    }
    return this.result;
  }
}

/** Base64 of the UTF-8 bytes of `text`. */
function base64(text: string): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(text)));
}
