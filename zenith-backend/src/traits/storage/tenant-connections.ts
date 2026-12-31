/**
 * The bucket each customer brings for its files (`files.tenantStorage`): where it is and its key, kept in
 * `_FileConnection` with the key encrypted (`ZENITH_CHANNEL_SECRETS_KEY`, traits/rest/channel-credentials.ts). What is
 * uploaded for that customer goes to its bucket from then on; what it had stays where it is.
 */
import { openFeature } from "@zuccadev-labs/syncbin-ffi";
import {
  type EngineStorageConnection,
  engineStorageStore,
  type StorageEngine,
  TenantStoreError,
} from "../../adapters/storage/engine-storage.adapter.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { inTurn } from "../../security/inbound-replay.ts";
import { TENANT_ID_PATTERN } from "../../security/tenant-acl.ts";
import { channelCredentials } from "../rest/channel-credentials.ts";
import { bytesOf, type ContentStore, ContentStoreError, streamOf } from "./content-store.ts";
import { UPLOAD_CLASS } from "./resumable.ts";

export const FILE_CONNECTION_CLASS = "_FileConnection";

/** `files.tenantStorage`. */
export interface TenantStorageConfig {
  /** Folder of engine-storage's library (default `$SYNCBIN_LIB_DIR`, then `$ZUTOOL_LIB_DIR`). */
  readonly libDir?: string;
  /** Exact origins that may be private or without TLS, such as `http://10.0.0.5:9000`. None by default. */
  readonly allowHosts?: readonly string[];
}

/** What a customer sets. */
export interface FileConnectionInput {
  bucket: string;
  /** `https://host[:port]` of an S3 server; without it, AWS S3. */
  endpoint?: string;
  /** Required on AWS; elsewhere `us-east-1` (Cloudflare R2 uses `auto`). */
  region?: string;
  /** `https://host/bucket/key`: by default, whenever there is an `endpoint`. */
  pathStyle?: boolean;
  /** Both kept when left out, as long as the bucket and the address do not change. */
  accessKeyId?: string;
  secretAccessKey?: string;
}

/** What anybody may see of it: never the key. */
export interface FileConnectionView {
  tenantId: string;
  bucket: string;
  endpoint?: string;
  region?: string;
  pathStyle?: boolean;
  hasKey: true;
  updatedAt?: string;
}

/** `storage.tenants`: the customers' own buckets. Whoever calls checks that the person may administer the customer. */
export interface FileTenantConnections {
  get(tenantId: string): Promise<FileConnectionView | null>;
  /** Writes, reads and deletes a small object there before saving it. */
  set(tenantId: string, input: FileConnectionInput): Promise<FileConnectionView>;
  /** Whether there was one. 409 while there are files in it. */
  remove(tenantId: string): Promise<boolean>;
  /** The same for a customer that is being deleted, whatever is left in its bucket. */
  forget(tenantId: string): Promise<boolean>;
}

export interface TenantFiles {
  api: FileTenantConnections;
  /** The customer's bucket. Its calls fail with a {@link ContentStoreError} if it has none. */
  store(tenantId: string): ContentStore;
  /** The same, or null if it has none. */
  current(tenantId: string): Promise<ContentStore | null>;
  /** Encrypts with the key of now what is in clear or has the key before. */
  sealStored(): Promise<number>;
}

type Key = { accessKeyId: string; secretAccessKey: string };
type Row = {
  objectId: string;
  tenantId: string;
  bucket: string;
  endpoint?: string | null;
  region?: string | null;
  pathStyle?: boolean | null;
  credentials?: unknown;
  updatedAt?: string;
};

const bad = (msg: string) => ZenithErrors.validationFailed(msg);
const FIELDS = ["bucket", "endpoint", "region", "pathStyle", "accessKeyId", "secretAccessKey"];
const WHY: Record<string, string> = {
  bad_key: "it refused the key, or the key may not list, write, read and delete there.",
  token_expired: "the key has expired.",
  request_refused: "that bucket does not exist, or it is in another region.",
  blocked_address: "its address is not a public https one.",
  bad_certificate: "its certificate is not valid.",
  timeout: "it took too long to answer.",
};

const keyPart = (v: unknown, name: string): string => {
  if (typeof v !== "string" || !/^[\x21-\x7e]{1,512}$/.test(v.trim())) {
    throw bad(`${name}: up to 512 characters, without spaces.`);
  }
  return v.trim();
};

/** An address a customer may write. That it is a public one is checked by the engine, on every call. */
function address(v: unknown, allowed: readonly string[]): string {
  const u = typeof v === "string" && v.length <= 300 && URL.canParse(v.trim())
    ? new URL(v.trim())
    : null;
  if (
    !u || (u.protocol !== "https:" && !allowed.includes(u.origin)) || u.username || u.password ||
    u.pathname !== "/" || u.search || u.hash
  ) throw bad("endpoint: https://host, without path, user or parameters.");
  return u.origin;
}

const view = (r: Row): FileConnectionView => ({
  tenantId: r.tenantId,
  bucket: r.bucket,
  ...(r.endpoint ? { endpoint: r.endpoint } : {}),
  ...(r.region ? { region: r.region } : {}),
  ...(typeof r.pathStyle === "boolean" ? { pathStyle: r.pathStyle } : {}),
  hasKey: true,
  ...(r.updatedAt ? { updatedAt: r.updatedAt } : {}),
});

/** Checks the configuration and opens the engine; throws, so the app does not boot, if it cannot. */
export function openTenantStorage(config: TenantStorageConfig): StorageEngine {
  for (const o of config.allowHosts ?? []) {
    if (!URL.canParse(o) || new URL(o).origin !== o) {
      throw new Error("files.tenantStorage.allowHosts: origins, such as http://10.0.0.5:9000.");
    }
  }
  return openFeature("storage", config.libDir ? { dir: config.libDir } : {});
}

export function tenantFiles(
  // deno-lint-ignore no-explicit-any
  db: any,
  engine: StorageEngine,
  config: TenantStorageConfig,
  appId: string,
): TenantFiles {
  const allowHosts = [...config.allowHosts ?? []];
  const prefix = `${appId.replace(/[^A-Za-z0-9_-]/g, "_")}/`;
  const secrets = channelCredentials(db, FILE_CONNECTION_CLASS);
  let indexed: Promise<unknown> | undefined;
  const idOf = (v: unknown): string => {
    if (typeof v !== "string" || !TENANT_ID_PATTERN.test(v)) throw bad("tenantId: not valid.");
    return v;
  };
  const find = async (tenantId: string): Promise<Row | null> => {
    const row: Row | null = await db.findOne(FILE_CONNECTION_CLASS, { tenantId });
    return row?.credentials ? row : null;
  };
  const connection = (row: Omit<Row, "objectId" | "tenantId">, key: Key) => ({
    bucket: row.bucket,
    ...(row.endpoint ? { endpoint: row.endpoint } : {}),
    ...(row.region ? { region: row.region } : {}),
    ...(typeof row.pathStyle === "boolean" ? { pathStyle: row.pathStyle } : {}),
    ...key,
    prefix,
    ...(allowHosts.length ? { allowHosts } : {}),
  } satisfies EngineStorageConnection);
  const store = (tenantId: string): ContentStore =>
    engineStorageStore(engine, tenantId, async () => {
      const row = await find(tenantId);
      if (!row) throw new ContentStoreError(`customer ${tenantId} has files and no bucket set`);
      return connection(row, (await secrets.open(row)).credentials as Key);
    });
  const turn = <T>(tenantId: string, fn: () => Promise<T>) =>
    inTurn(db, `file-bucket:${tenantId}`, "Its bucket is being changed: try again.", fn);
  /**
   * shortcut: an upload that is arriving while the bucket is changed is not seen here, and its content stays in the
   * former one; have uploads take the turn if customers change buckets often.
   */
  const refuseWithFiles = async (tenantId: string) => {
    const there = { tenantId, store: "tenant" };
    if (
      await db.findOne("_File", there) || await db.findOne(UPLOAD_CLASS, { ...there, done: false })
    ) {
      throw new ZenithError(
        ZenithErrorCode.OPERATION_FORBIDDEN,
        "There are files in this bucket: delete them before changing it or removing it.",
        409,
        { reason: "bucket_in_use" },
      );
    }
  };
  /** Whether everything files need can be done there. */
  const tryOut = async (tenantId: string, at: EngineStorageConnection) => {
    const there = engineStorageStore(engine, tenantId, () => Promise.resolve(at));
    const key = `test-${crypto.randomUUID()}`;
    const sent = new TextEncoder().encode(key);
    try {
      await there.put(key, streamOf(sent), "text/plain", sent.byteLength);
      const got = await there.read(key, 0, sent.byteLength);
      await there.remove(key);
      if (!got || new TextDecoder().decode(await bytesOf(got)) !== key) {
        throw new TenantStoreError("what is read is not what was written", "bad_answer");
      }
    } catch (e) {
      if (!(e instanceof ContentStoreError)) throw e;
      console.warn(`[Files] ${e.message}`);
      const said = (e instanceof TenantStoreError && e.reason) || "";
      throw new ZenithError(
        ZenithErrorCode.VALIDATION_ERROR,
        `The bucket does not work: ${WHY[said] ?? "it did not answer as an S3 server."}`,
        400,
        { reason: said in WHY ? `bucket_${said}` : "bucket_unusable" },
      );
    }
  };
  const drop = async (row: Row | null): Promise<boolean> => {
    if (row) await db.delete(FILE_CONNECTION_CLASS, row.objectId);
    return !!row;
  };

  const api: FileTenantConnections = {
    get: async (tenantId) => {
      const row = await find(idOf(tenantId));
      return row && view(row);
    },
    set: async (tenantId, input) => {
      const id = idOf(tenantId);
      const extra = Object.keys(input ?? {}).find((k) => !FIELDS.includes(k));
      if (!input || typeof input !== "object" || extra) {
        throw bad(`${extra ?? "body"}: only ${FIELDS.join(", ")}.`);
      }
      const { bucket, region, pathStyle } = input;
      if (typeof bucket !== "string" || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
        throw bad("bucket: 3 to 63 lowercase letters, digits, dots and hyphens.");
      }
      const endpoint = input.endpoint ? address(input.endpoint, allowHosts) : null;
      if (region ? !/^[a-z0-9-]{1,40}$/.test(String(region)) : !endpoint) {
        throw bad("region: the bucket's, such as eu-west-1. Only AWS requires it.");
      }
      if (pathStyle !== undefined && typeof pathStyle !== "boolean") {
        throw bad("pathStyle: true or false.");
      }
      const fresh = input.accessKeyId !== undefined || input.secretAccessKey !== undefined
        ? {
          accessKeyId: keyPart(input.accessKeyId, "accessKeyId"),
          secretAccessKey: keyPart(input.secretAccessKey, "secretAccessKey"),
        }
        : undefined;
      return await turn(id, async () => {
        const before = await find(id);
        const same = !!before && before.bucket === bucket && (before.endpoint ?? null) === endpoint;
        if (before && !same) await refuseWithFiles(id);
        // Another address with the stored key would send it to whoever is there.
        if (!fresh && !same) throw bad("accessKeyId and secretAccessKey are required.");
        const fields = { bucket, endpoint, region: region ?? null, pathStyle: pathStyle ?? null };
        await tryOut(
          id,
          connection(fields, fresh ?? (await secrets.open(before!)).credentials as Key),
        );
        await (indexed ??= Promise.resolve(
          ensureIndexes(db, "files", [[FILE_CONNECTION_CLASS, { tenantId: 1 }, { unique: true }]]),
        ));
        const row: Row = before ??
          await db.findOne(FILE_CONNECTION_CLASS, { tenantId: id }) ??
          await db.create(FILE_CONNECTION_CLASS, { tenantId: id, ACL: {} });
        // The key goes in with what it is for, in one write.
        await db.update(FILE_CONNECTION_CLASS, row.objectId, {
          ...fields,
          ...(fresh ? { credentials: await secrets.protect(row.objectId, fresh) } : {}),
        });
        return view((await find(id))!);
      });
    },
    remove: (tenantId) =>
      turn(idOf(tenantId), async () => {
        const row = await find(tenantId);
        if (row) await refuseWithFiles(tenantId);
        return await drop(row);
      }),
    forget: async (tenantId) => await drop(await find(idOf(tenantId))),
  };
  return {
    api,
    sealStored: () => secrets.sealStored(),
    store,
    current: async (tenantId) => await find(tenantId) ? store(tenantId) : null,
  };
}
