/**
 * Resumable uploads: the tus 1.0.0 protocol (https://tus.io/protocols/resumable-upload) with its creation, expiration
 * and termination extensions, at `/zen/uploads`. What has arrived is in the storage and how much of it, in
 * `_FileUpload`, so an upload goes on after a cut, a restart or on another replica.
 *
 * One request writes to an upload at a time, by a lease on its record. A client that lost its connection comes back
 * while the server still waits on the old one: the new request asks for the lease and the old one lets go of it.
 *
 * @module
 */
import { denied } from "../../core/router.ts";
import { ZenithError, ZenithErrors } from "../../core/errors.ts";
import { hmacSha256Hex, signingKey } from "../../core/crypto.ts";
import { TENANT_ID_PATTERN } from "../../security/tenant-acl.ts";
import { type ContentStore, ContentStoreError, type Progress } from "./content-store.ts";
import {
  contentRefusal,
  declaredType,
  type FileUploadPolicy,
  openUpload,
  storedFileName,
  TooLargeError,
} from "./upload-policy.ts";

export const TUS_VERSION = "1.0.0";
export const UPLOADS_PATH = "/zen/uploads";
export const UPLOAD_CLASS = "_FileUpload";
/** Life of a lease nobody renews: how long an upload waits after its replica dies. */
const LEASE_MS = 30_000;
/** How often the holder of a lease renews it and looks for someone asking for it. */
const HEARTBEAT_MS = 2_000;
/** How long a request waits for the one before it to let go. */
const WAIT_MS = 10_000;
/** Without a byte for this long, the connection is taken for dead. */
const IDLE_MS = 60_000;
const SWEEP_MS = 10 * 60_000;
const MAX_METADATA = 4096;

type Doc = Record<string, any>;

/** A record of {@link UPLOAD_CLASS}. */
interface UploadRecord {
  objectId: string;
  uploadId: string;
  /** `user:<id>`, `key:<id>`, `master` or `anonymous`: who may go on with it. */
  owner: string;
  /** Who its place in the limit of unfinished uploads belongs to. */
  quota: string;
  tenantId?: string;
  /** The `_File` it becomes, without its content. */
  file: { name: string; contentType: string; storageKey: string; metadata: Doc; ACL: Doc };
  store: ContentStore["kind"];
  length: number;
  offset: number;
  state: Progress["state"];
  uploadMetadata: string;
  done: boolean;
  /** Milliseconds, as `leaseUntil`. */
  expiresAt: number;
  lease: string | null;
  leaseUntil: number;
  wanted: string | null;
}

/** What the file storage lends to resumable uploads. */
export interface ResumableDeps {
  db: any;
  policy(): FileUploadPolicy;
  /** Where new contents of a customer go; without one, the project's. */
  store(tenantId?: string): Promise<ContentStore>;
  /** Where a recorded content is; throws if that storage is not configured. */
  storeOf(file: { store?: string; tenantId?: string }): ContentStore;
  /** Triggers and `_File` of a content already stored; if a trigger refuses it, the content is gone. */
  register(store: ContentStore, file: Doc, acl: Doc, caller: any): Promise<Doc>;
  /** The ACL, customer and metadata a new file of this request gets. */
  ownership(ctx: any, originalName: string): { acl: Doc; metadata: Doc; tenantId?: string };
  callerOf(ctx: any): any;
  /** The URL a client gets for a file. */
  fileUrl(req: Request, ctx: any, file: Doc): Promise<string>;
  urlBase(req: Request): string;
  /** Deletes a finished file if the caller may write it; false otherwise. */
  deleteFile(ctx: any, name: string): Promise<boolean>;
}

class Interrupted extends Error {}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const count = (raw: string | null): number | null =>
  raw !== null && /^\d{1,15}$/.test(raw) ? Number(raw) : null;

/** `Upload-Metadata` as decoded pairs; null if it does not follow the protocol. */
export function parseUploadMetadata(raw: string | null): Record<string, string> | null {
  if (!raw?.trim()) return {};
  if (raw.length > MAX_METADATA) return null;
  const out: Record<string, string> = Object.create(null);
  for (const pair of raw.split(",")) {
    const [key, value = "", ...rest] = pair.trim().split(" ");
    if (!/^[\x21-\x7E]+$/.test(key) || rest.length || key in out) return null;
    try {
      out[key] = new TextDecoder().decode(Uint8Array.from(atob(value), (c) => c.charCodeAt(0)));
    } catch {
      return null;
    }
  }
  return out;
}

/** The body, given up when `signal` aborts or nothing arrives for {@link IDLE_MS}. */
function interruptible(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  idleMs = IDLE_MS,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(c) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let stop = () => {};
      try {
        const given = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) => {
            stop = () => reject(new Interrupted("another request goes on with this upload"));
            if (signal.aborted) stop();
            signal.addEventListener("abort", stop);
            timer = setTimeout(() => reject(new Interrupted("no data arrives")), idleMs);
          }),
        ]);
        if (given.done) c.close();
        else c.enqueue(given.value);
      } catch (e) {
        void reader.cancel(e).catch(() => {});
        throw e;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener("abort", stop);
      }
    },
    cancel: (why) => reader.cancel(why),
  }, { highWaterMark: 0 });
}

export function createResumableUploads(deps: ResumableDeps) {
  const { db } = deps;
  const limits = () => deps.policy().resumable;

  const find = async (uploadId: string): Promise<UploadRecord | null> =>
    (await db.find(UPLOAD_CLASS, { uploadId }, { limit: 1 }))[0] ?? null;

  /** Headers every answer carries. */
  const headers = (more: Record<string, string> = {}) => ({
    "tus-resumable": TUS_VERSION,
    "cache-control": "no-store",
    ...more,
  });
  const answer = (status: number, more: Record<string, string> = {}) =>
    new Response(null, { status, headers: headers(more) });
  const refuse = (status: number, code: number, error: string, more: Record<string, string> = {}) =>
    new Response(JSON.stringify({ code, error }), {
      status,
      headers: headers({ "content-type": "application/json", ...more }),
    });
  const gone = () => refuse(404, 101, "upload not found");
  const expires = (rec: UploadRecord) => ({
    "upload-expires": new Date(rec.expiresAt).toUTCString(),
  });

  // ── The lease ──────────────────────────────────────────────────────────────

  /** What a request does while it holds an upload. */
  interface Held {
    /** Aborts when another request asks for the upload, or the lease was lost. */
    signal: AbortSignal;
    /** Changes the record, only while the lease is held; throws {@link Interrupted} otherwise. */
    save(data: Partial<UploadRecord>): Promise<void>;
  }

  /**
   * Runs `work` with the upload to itself, on its record as it is then. Null if the upload is gone, "busy" if the
   * request that has it does not let go within `waitMs`.
   */
  async function hold<T>(
    uploadId: string,
    waitMs: number,
    work: (rec: UploadRecord, held: Held) => Promise<T>,
  ): Promise<T | null | "busy"> {
    const me = crypto.randomUUID();
    const until = Date.now() + waitMs;
    let rec: UploadRecord | null;
    for (;;) {
      rec = await find(uploadId);
      if (!rec) return null;
      const free = rec.leaseUntil <= Date.now();
      const same = { lease: rec.lease, leaseUntil: rec.leaseUntil };
      const change = free
        ? { lease: me, leaseUntil: Date.now() + LEASE_MS, wanted: null }
        : { wanted: me };
      const changed = await db.updateIf(
        UPLOAD_CLASS,
        rec.objectId,
        free ? same : { lease: rec.lease },
        change,
      );
      if (free && changed) break;
      if (Date.now() >= until) return "busy";
      await sleep(200);
    }
    const { objectId } = rec;
    const lost = new AbortController();
    const save = async (data: Partial<UploadRecord>) => {
      const ok = await db.updateIf(UPLOAD_CLASS, objectId, { lease: me }, {
        ...data,
        leaseUntil: Date.now() + LEASE_MS,
      });
      if (!ok) {
        lost.abort();
        throw new Interrupted("another request goes on with this upload");
      }
    };
    const heartbeat = setInterval(async () => {
      try {
        const now = await find(uploadId);
        if (!now || now.lease !== me || now.wanted) lost.abort();
        else if (now.leaseUntil - Date.now() < LEASE_MS / 2) await save({});
      } catch { /* the next beat, or the lease ends */ }
    }, HEARTBEAT_MS);
    try {
      // Read again: the holder before may have saved between our read and our lease.
      rec = await find(uploadId);
      return rec ? await work(rec, { signal: lost.signal, save }) : null;
    } finally {
      clearInterval(heartbeat);
      await db.updateIf(UPLOAD_CLASS, objectId, { lease: me }, {
        lease: null,
        leaseUntil: 0,
        wanted: null,
      }).catch(() => {/* it ends by itself */});
    }
  }

  // ── What happens to an upload ──────────────────────────────────────────────

  const discard = async (rec: UploadRecord): Promise<void> => {
    if (!rec.done) {
      await deps.storeOf(rec).pieces.abort(rec.file.storageKey, rec.state).catch((e) => {
        // A customer that takes back its key must not keep the record of an upload here for ever.
        if (rec.store !== "tenant") throw e;
        console.warn(`[Files] An unfinished upload stays in a bucket: ${(e as Error).message}`);
      });
    }
    await db.delete(UPLOAD_CLASS, rec.objectId);
  };

  /**
   * Turns an upload whose bytes have all arrived into a `_File`. Every step can be repeated: a replica that stops
   * halfway leaves the rest to the next request.
   */
  const complete = async (
    rec: UploadRecord,
    held: Held,
    ctx: any,
  ): Promise<Doc | Response> => {
    const { ACL, ...content } = rec.file;
    let [file] = await db.find("_File", { name: content.name }, { limit: 1 });
    if (!file) {
      const store = deps.storeOf(rec);
      const key = content.storageKey;
      await store.pieces.finish(key, rec.state, rec.length);
      const start = await store.read(key, 0, Math.min(512, rec.length));
      if (!start) throw new ContentStoreError("an upload's content is missing");
      const { head } = await openUpload(start, 512);
      const why = contentRefusal(content.contentType, head, deps.policy());
      if (why) {
        await discard(rec);
        return refuse(415, 130, why);
      }
      try {
        file = await deps.register(
          store,
          { ...content, size: rec.length, ...(rec.tenantId ? { tenantId: rec.tenantId } : {}) },
          ACL,
          deps.callerOf(ctx),
        );
      } catch (e) {
        // Refused by a trigger: the content is gone already. Any other failure keeps the upload, to try again.
        if (await store.size(key) === null) await db.delete(UPLOAD_CLASS, rec.objectId);
        throw e;
      }
    }
    await held.save({ done: true, state: {} });
    return file;
  };

  const finished = async (req: Request, ctx: any, rec: UploadRecord, file: Doc) => ({
    "upload-offset": String(rec.length),
    "zen-file-name": file.name as string,
    "zen-file-url": await deps.fileUrl(req, ctx, file),
    ...expires(rec),
  });

  // ── Who may ────────────────────────────────────────────────────────────────

  const ownerOf = (ctx: any): string =>
    ctx?.auth?.userId
      ? `user:${ctx.auth.userId}`
      : ctx?.apiKey
      ? `key:${ctx.apiKey.id}`
      : ctx?.masterKey
      ? "master"
      : "anonymous";
  const tenantOf = (ctx: any): string | undefined =>
    typeof ctx?.tenantId === "string" && TENANT_ID_PATTERN.test(ctx.tenantId)
      ? ctx.tenantId
      : undefined;

  /** The refusal of a request that may not upload at all, or of another version of the protocol. */
  const refusal = (req: Request, ctx: any): Response | null => {
    if (!limits()) return gone();
    if (!deps.policy().allowAnonymous || ownerOf(ctx) !== "anonymous") {
      const no = denied("user", ctx ?? {}, "files:write");
      if (no) return no;
    }
    if (req.headers.get("tus-resumable") !== TUS_VERSION) {
      return refuse(412, 102, `Send Tus-Resumable: ${TUS_VERSION}.`, {
        "tus-version": TUS_VERSION,
      });
    }
    return null;
  };

  /** The upload if this caller started it (an anonymous one: whoever knows its id); null otherwise. */
  const own = async (ctx: any): Promise<UploadRecord | null> => {
    const id = String(ctx?.params?.uploadId ?? "");
    const rec = /^[0-9a-f-]{36}$/.test(id) ? await find(id) : null;
    if (!rec) return null;
    if (deps.callerOf(ctx).master) return rec;
    return rec.owner === ownerOf(ctx) && rec.tenantId === tenantOf(ctx) ? rec : null;
  };

  const unfinished = (quota: string) => db.count(UPLOAD_CLASS, { quota, done: false });

  // ── Requests ───────────────────────────────────────────────────────────────

  const create = async (req: Request, ctx: any): Promise<Response> => {
    const { maxBytes, maxUnfinished, expiresMs } = limits()!;
    const length = count(req.headers.get("upload-length"));
    if (length === null) {
      return refuse(400, 102, "Send Upload-Length: the size of the whole file, in bytes.");
    }
    if (length > maxBytes) {
      return refuse(413, 130, `The file is larger than ${maxBytes} bytes.`);
    }
    const raw = req.headers.get("upload-metadata") ?? "";
    const metadata = parseUploadMetadata(raw);
    if (!metadata) return refuse(400, 102, "Upload-Metadata is not valid.");
    const original = metadata.filename ?? metadata.name ?? "";
    const name = storedFileName(original);
    if (!name) {
      return refuse(400, 122, "Invalid file name: send it as `filename` in Upload-Metadata.");
    }
    const type = declaredType(metadata.filetype ?? metadata.type ?? null, original);
    const why = contentRefusal(type, new Uint8Array(0), deps.policy());
    if (why) return refuse(415, 130, why);

    const owner = ownerOf(ctx);
    // An address is personal data: only a keyed digest of it is kept.
    const quota = owner === "anonymous"
      ? `ip:${await hmacSha256Hex(signingKey("FILE_SIGNING_KEY"), String(ctx?.clientIp))}`
      : owner;
    const tooMany = () =>
      refuse(429, 155, `At most ${maxUnfinished} unfinished uploads: finish or cancel one.`);
    if (owner !== "master" && await unfinished(quota) >= maxUnfinished) return tooMany();

    const tenantId = tenantOf(ctx);
    const store = await deps.store(tenantId);
    const storageKey = crypto.randomUUID();
    const { acl, metadata: about } = deps.ownership(ctx, original);
    const progress = await store.pieces.start(storageKey, type!, length);
    let rec: UploadRecord;
    try {
      rec = await db.create(UPLOAD_CLASS, {
        uploadId: crypto.randomUUID(),
        owner,
        quota,
        ...(tenantId ? { tenantId } : {}),
        file: { name, contentType: type, storageKey, metadata: about, ACL: acl },
        store: store.kind,
        length,
        ...progress,
        uploadMetadata: raw,
        done: false,
        expiresAt: Date.now() + expiresMs,
        lease: null,
        leaseUntil: 0,
        wanted: null,
      });
    } catch (e) {
      await store.pieces.abort(storageKey, progress.state).catch(() => {});
      throw e;
    }
    // Counted again with this one in: many requests at once do not slip past the limit.
    if (owner !== "master" && await unfinished(quota) > maxUnfinished) {
      await discard(rec);
      return tooMany();
    }
    let more: Record<string, string> = {
      location: `${deps.urlBase(req)}${UPLOADS_PATH}/${rec.uploadId}`,
      "zen-file-name": name,
      ...expires(rec),
    };
    if (length === 0) {
      const done = await hold(rec.uploadId, 0, async (now, held) => {
        const file = await complete(now, held, ctx);
        return file instanceof Response ? file : await finished(req, ctx, now, file);
      });
      if (done instanceof Response) return done;
      if (done && done !== "busy") more = { ...more, ...done };
    }
    return answer(201, more);
  };

  const status = async (req: Request, ctx: any): Promise<Response> => {
    const mine = await own(ctx);
    if (!mine) return gone();
    if (mine.expiresAt <= Date.now()) return answer(410);
    const describe = (rec: UploadRecord) => ({
      "upload-offset": String(rec.offset),
      "upload-length": String(rec.length),
      ...(rec.uploadMetadata ? { "upload-metadata": rec.uploadMetadata } : {}),
      ...expires(rec),
    });
    // Taking the lease makes a request still open on a dead connection save what it has: the offset is the last one.
    const res = await hold(mine.uploadId, WAIT_MS, async (rec, held) => {
      if (rec.offset < rec.length) return answer(200, describe(rec));
      const file = await complete(rec, held, ctx);
      if (file instanceof Response) return file;
      return answer(200, { ...describe(rec), ...await finished(req, ctx, rec, file) });
    });
    if (res === "busy") return answer(200, describe(await find(mine.uploadId) ?? mine));
    return res ?? gone();
  };

  const append = async (req: Request, ctx: any): Promise<Response> => {
    const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "application/offset+octet-stream") {
      return refuse(415, 102, "Send Content-Type: application/offset+octet-stream.");
    }
    const offset = count(req.headers.get("upload-offset"));
    if (offset === null) return refuse(400, 102, "Send Upload-Offset.");
    const mine = await own(ctx);
    if (!mine) return gone();
    if (mine.expiresAt <= Date.now()) return refuse(410, 101, "The upload has expired.");
    const res = await hold(mine.uploadId, WAIT_MS, async (rec, held) => {
      if (rec.offset !== offset) {
        return refuse(409, 102, "Upload-Offset is not the upload's offset: ask for it with HEAD.");
      }
      const left = rec.length - offset;
      const tooLong = () => refuse(413, 130, `The upload has ${left} bytes left.`);
      const declared = Number(req.headers.get("content-length") ?? NaN);
      if (declared > left) return tooLong();
      let now = rec;
      if (left > 0 && req.body) {
        try {
          const { head, body } = await openUpload(interruptible(req.body, held.signal), left);
          if (offset === 0 && (head.byteLength >= 512 || head.byteLength === rec.length)) {
            const why = contentRefusal(rec.file.contentType, head, deps.policy());
            if (why) {
              await body.cancel().catch(() => {});
              await discard(rec);
              return refuse(415, 130, why);
            }
          }
          await deps.storeOf(rec).pieces.append(
            rec.file.storageKey,
            rec,
            rec.length,
            body,
            async (p) => {
              const data = { ...p, expiresAt: Date.now() + limits()!.expiresMs };
              await held.save(data);
              now = { ...now, ...data };
            },
          );
        } catch (e) {
          if (e instanceof TooLargeError) return tooLong();
          if (e instanceof ContentStoreError || e instanceof ZenithError) throw e;
          // The connection was cut, or another request took over: what arrived is saved.
          return refuse(423, 102, "The upload was interrupted: ask for its offset with HEAD.");
        }
      }
      if (now.offset < now.length) {
        return answer(204, { "upload-offset": String(now.offset), ...expires(now) });
      }
      const file = await complete(now, held, ctx);
      return file instanceof Response ? file : answer(204, await finished(req, ctx, now, file));
    });
    if (res === "busy") return refuse(423, 102, "Another request is writing to this upload.");
    return res ?? gone();
  };

  const cancel = async (_req: Request, ctx: any): Promise<Response> => {
    const mine = await own(ctx);
    if (!mine) return gone();
    const res = await hold(mine.uploadId, WAIT_MS, async (rec) => {
      if (rec.done && !(await deps.deleteFile(ctx, rec.file.name))) return gone();
      await discard(rec);
      return answer(204);
    });
    if (res === "busy") return refuse(423, 102, "Another request is writing to this upload.");
    return res ?? gone();
  };

  /** Every answer, refusals included, carries the protocol's header. */
  const route = (work: (req: Request, ctx: any) => Promise<Response>) =>
  async (
    req: Request,
    ctx: any,
  ): Promise<Response> => {
    let res = refusal(req, ctx);
    if (!res) {
      try {
        res = await work(req, ctx);
      } catch (e) {
        if (e instanceof Interrupted) {
          return refuse(423, 102, "Another request is writing to this upload.");
        }
        const known = e instanceof ZenithError
          ? e
          : e instanceof ContentStoreError
          ? new ZenithError(130, "The file storage is not available. Try again later.", 503)
          : ZenithErrors.internal("An internal server error occurred. Please try again later.");
        if (known !== e) console.error(`[Files] ${(e as Error).message}`);
        res = refuse(known.httpStatus, known.code, known.message);
      }
    }
    res.headers.set("tus-resumable", TUS_VERSION);
    return res;
  };

  /**
   * Deletes the uploads that match, content first. One that fails stays for the next time. `still` is asked again once
   * the upload is held: it may have gone on after it was found.
   */
  const remove = async (
    where: Doc,
    strict: boolean,
    still: (rec: UploadRecord) => boolean = () => true,
  ): Promise<void> => {
    for (;;) {
      const rows: UploadRecord[] = await db.find(UPLOAD_CLASS, where, { limit: 100 });
      let done = 0;
      for (const { uploadId } of rows) {
        try {
          const held = await hold(uploadId, 0, async (rec) => still(rec) && await discard(rec));
          if (held !== "busy") done++;
        } catch (e) {
          if (strict) throw e;
          console.warn(`[Files] An upload was not cleaned: ${(e as Error).message}`);
        }
      }
      if (strict && done < rows.length) await sleep(200);
      else if (!done) return;
    }
  };
  const sweep = () => {
    const now = Date.now();
    return remove({ expiresAt: { $lte: now } }, false, (rec) => rec.expiresAt <= now);
  };

  let timer: ReturnType<typeof setInterval> | undefined;

  const doc = (summary: string, description: string, tusHeaders: string[] = []) => ({
    summary,
    description,
    tags: ["Files"],
    parameters: ["Tus-Resumable", ...tusHeaders].map((name) => ({
      name,
      in: "header",
      required: name !== "Upload-Metadata",
      schema: { type: "string" },
    })),
  });
  const PATCH_DOC = doc(
    "Añade bytes a una subida reanudable",
    "Protocolo tus 1.0.0. El cuerpo va desde Upload-Offset, que tiene que ser el de la subida (409 si no). Al llegar el último byte crea el archivo y responde su nombre en Zen-File-Name y su URL en Zen-File-Url.",
    ["Upload-Offset"],
  );
  const one = `${UPLOADS_PATH}/:uploadId`;
  const access = "public" as const;
  const byMethod: Record<string, ReturnType<typeof route>> = {
    PATCH: route(append),
    HEAD: route(status),
    DELETE: route(cancel),
  };

  return {
    routes: [
      {
        method: "POST" as const,
        path: UPLOADS_PATH,
        access,
        _openapi: doc(
          "Empieza una subida reanudable",
          "Protocolo tus 1.0.0. Quien puede subir archivos puede empezar una. Upload-Length es el tamaño total y Upload-Metadata lleva filename y filetype en base64. Responde 201 con la URL de la subida en Location.",
          ["Upload-Length", "Upload-Metadata"],
        ),
        handler: route(create),
      },
      {
        method: "HEAD" as const,
        path: one,
        access,
        _openapi: doc(
          "Dice por dónde va una subida reanudable",
          "Responde Upload-Offset y Upload-Length, y el archivo si ya terminó. Solo para quien la empezó; para los demás no existe (404).",
        ),
        handler: byMethod.HEAD,
      },
      {
        method: "PATCH" as const,
        path: one,
        access,
        maxBodyBytes: "own" as const,
        _openapi: PATCH_DOC,
        handler: byMethod.PATCH,
      },
      {
        method: "DELETE" as const,
        path: one,
        access,
        _openapi: doc(
          "Cancela una subida reanudable",
          "Borra lo que haya llegado. Si ya terminó, borra el archivo, si la ACL deja a quien la empezó.",
        ),
        handler: byMethod.DELETE,
      },
      {
        method: "POST" as const,
        path: one,
        access,
        maxBodyBytes: "own" as const,
        _openapi: doc(
          "PATCH, HEAD o DELETE de una subida para quien no puede mandarlos",
          "El método va en X-HTTP-Method-Override, como permite el protocolo tus.",
          ["X-HTTP-Method-Override"],
        ),
        handler: (req: Request, ctx: any) =>
          (byMethod[(req.headers.get("x-http-method-override") ?? "").toUpperCase()] ??
            route(() => Promise.resolve(refuse(405, 102, "Send X-HTTP-Method-Override."))))(
              req,
              ctx,
            ),
      },
    ],
    /** The headers of an answer to OPTIONS on the uploads, which tell a client what the server does. */
    options: (pathname: string): Record<string, string> => {
      const on = limits();
      if (!on || !pathname.startsWith(UPLOADS_PATH)) return {};
      return {
        "tus-resumable": TUS_VERSION,
        "tus-version": TUS_VERSION,
        "tus-extension": "creation,expiration,termination",
        "tus-max-size": String(on.maxBytes),
      };
    },
    sweep,
    eraseTenant: (tenantId: string) => remove({ tenantId }, true),
    eraseUser: (userId: string) => remove({ owner: `user:${userId}` }, true),
    start: () => {
      const run = () => void sweep().catch((e) => console.warn(`[Files] ${(e as Error).message}`));
      run();
      timer ??= setInterval(run, SWEEP_MS);
      Deno.unrefTimer(timer as unknown as number);
    },
    stop: () => {
      clearInterval(timer);
      timer = undefined;
    },
  };
}
