/**
 * File contents in a bucket of any S3 server (AWS S3, Cloudflare R2, MinIO, RustFS…): `files.s3` in the configuration,
 * or `ZENITH_FILES_S3_*` in the environment. Credentials only come from the environment and never reach a log or an
 * error.
 *
 * @module
 */
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { type ContentStore, ContentStoreError } from "../../traits/storage/content-store.ts";
import { objectStore } from "../../traits/storage/object-store.ts";

/** Where the bucket is (`files.s3`). */
export interface S3FilesConfig {
  /** The bucket. Zenith does not create it. */
  readonly bucket: string;
  /**
   * The server's URL: `https://<account>.r2.cloudflarestorage.com`, `http://minio:9000`… Without it, AWS S3.
   */
  readonly endpoint?: string;
  /** The bucket's region: required on AWS; with an `endpoint`, `us-east-1` by default (R2 uses `auto`). */
  readonly region?: string;
  /** What every key starts with. Default `<appId>/`, so several apps can share a bucket. */
  readonly prefix?: string;
  /**
   * Path style (`https://host/bucket/key`) instead of virtual host (`https://bucket.host/key`). By default, path style
   * with an `endpoint` and virtual host on AWS.
   */
  readonly forcePathStyle?: boolean;
  /**
   * Start of the variables with the credentials: `<env>_ACCESS_KEY_ID`, `<env>_SECRET_ACCESS_KEY` and, for temporary
   * ones, `<env>_SESSION_TOKEN`. Default `ZENITH_FILES_S3`. On AWS they may be missing: the SDK's own chain is used
   * (`AWS_*`, the role of the machine or of the pod).
   */
  readonly credentials?: { readonly env: string };
}

/** The configuration once checked. */
export interface S3FilesSettings {
  readonly client: S3Client;
  readonly endpoint?: string;
  readonly bucket: string;
  readonly prefix: string;
}

type Env = (name: string) => string | undefined;
const processEnv: Env = (name) => Deno.env.get(name);
const ENV = "ZENITH_FILES_S3";

/** `files.s3` from the environment (`ZENITH_FILES_S3_BUCKET` and the rest), or undefined without a bucket. */
export function s3FilesFromEnv(env: Env = processEnv): S3FilesConfig | undefined {
  const bucket = env(`${ENV}_BUCKET`);
  if (!bucket) return undefined;
  const style = env(`${ENV}_PATH_STYLE`)?.trim().toLowerCase();
  if (style && !["true", "false"].includes(style)) {
    throw new Error(`${ENV}_PATH_STYLE: true or false.`);
  }
  const [endpoint, region, prefix] = ["ENDPOINT", "REGION", "PREFIX"].map((n) =>
    env(`${ENV}_${n}`) || undefined
  );
  return {
    bucket,
    ...(endpoint ? { endpoint } : {}),
    ...(region ? { region } : {}),
    ...(prefix ? { prefix } : {}),
    ...(style ? { forcePathStyle: style === "true" } : {}),
  };
}

/** Checks `files.s3` and builds its client; throws, so the app does not boot with an invalid one. */
export function s3FilesSettings(
  config: S3FilesConfig,
  appId: string,
  env: Env = processEnv,
): S3FilesSettings {
  const { bucket, endpoint } = config;
  if (typeof bucket !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{1,61}[A-Za-z0-9]$/.test(bucket)) {
    throw new Error("files.s3.bucket: the name of the bucket.");
  }
  if (endpoint !== undefined) {
    const u = URL.canParse(endpoint) ? new URL(endpoint) : null;
    // The value is not repeated: someone may have written credentials in it.
    if (!u || !/^https?:$/.test(u.protocol) || u.username || u.password || u.search || u.hash) {
      throw new Error("files.s3.endpoint: an http(s) URL without credentials, query or fragment.");
    }
  }
  const region = config.region ?? (endpoint ? "us-east-1" : undefined);
  if (!region || !/^[a-z0-9-]{1,40}$/.test(region)) {
    throw new Error("files.s3.region: the bucket's region, such as eu-west-1.");
  }
  const prefix = config.prefix ?? `${encodeURIComponent(appId)}/`;
  if (!/^[A-Za-z0-9._%/-]{0,200}$/.test(prefix) || /^\/|\/\/|(^|\/)\.\.?(\/|$)/.test(prefix)) {
    throw new Error("files.s3.prefix: letters, digits, ., _, - and /, without a leading slash.");
  }
  const vars = config.credentials?.env ?? ENV;
  if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(vars)) {
    throw new Error("files.s3.credentials.env: the start of the variables, such as SHOP_S3.");
  }
  const accessKeyId = env(`${vars}_ACCESS_KEY_ID`);
  const secretAccessKey = env(`${vars}_SECRET_ACCESS_KEY`);
  const sessionToken = env(`${vars}_SESSION_TOKEN`);
  const own = accessKeyId && secretAccessKey;
  if (!own && (endpoint || accessKeyId || secretAccessKey || config.credentials)) {
    throw new Error(`files.s3: set ${vars}_ACCESS_KEY_ID and ${vars}_SECRET_ACCESS_KEY.`);
  }
  return {
    bucket,
    prefix,
    ...(endpoint ? { endpoint } : {}),
    client: new S3Client({
      region,
      ...(endpoint ? { endpoint } : {}),
      forcePathStyle: config.forcePathStyle ?? endpoint !== undefined,
      ...(own
        ? {
          credentials: { accessKeyId, secretAccessKey, ...(sessionToken ? { sessionToken } : {}) },
        }
        : {}),
      // The SDK's default checksums are an AWS addition other servers refuse.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      requestHandler: {
        connectionTimeout: 5_000,
        requestTimeout: 120_000,
        throwOnRequestTimeout: true,
      },
    }),
  };
}

/** An object for another service to write by itself, with the credentials to do it: only for that service. */
export interface S3Upload {
  readonly bucket: string;
  readonly path: string;
  readonly region: string;
  readonly endpoint?: string;
  readonly forcePathStyle: boolean;
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
}

/** Where `key` goes, for a service that writes it by itself. */
export async function s3Upload(
  { client, bucket, prefix, endpoint }: S3FilesSettings,
  key: string,
): Promise<S3Upload> {
  const { accessKeyId, secretAccessKey, sessionToken } = await client.config.credentials().catch(
    (e) => {
      throw failure("credentials", e);
    },
  );
  return {
    bucket,
    path: prefix + key,
    region: await client.config.region(),
    ...(endpoint ? { endpoint } : {}),
    forcePathStyle: client.config.forcePathStyle === true,
    accessKeyId,
    secretAccessKey,
    ...(sessionToken ? { sessionToken } : {}),
  };
}

/** What went wrong, without the SDK's error: it carries the request, and its signature with it. */
function failure(what: string, e: unknown): ContentStoreError {
  const err = e as { name?: string; code?: string; $metadata?: { httpStatusCode?: number } };
  const status = err?.$metadata?.httpStatusCode;
  return new ContentStoreError(
    `S3 ${what}: ${err?.code ?? err?.name ?? "error"}${status ? ` (HTTP ${status})` : ""}`,
  );
}

const missing = (e: unknown) =>
  (e as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode === 404 &&
  (e as { name?: string }).name !== "NoSuchBucket";

/** The bucket as a place for file contents. */
export function s3Store({ client, bucket, prefix }: S3FilesSettings): ContentStore {
  const at = (key: string) => ({ Bucket: bucket, Key: prefix + key });

  return objectStore("s3", {
    putObject: async (key, Body, ContentType) => {
      await client.send(new PutObjectCommand({ ...at(key), Body, ContentType })).catch((e) => {
        throw failure("upload", e);
      });
    },
    createUpload: async (key, contentType) => {
      const { UploadId } = await client.send(
        new CreateMultipartUploadCommand({ ...at(key), ContentType: contentType }),
      ).catch((e) => {
        throw failure("upload", e);
      });
      return UploadId!;
    },
    uploadPart: async (key, UploadId, PartNumber, Body) => {
      const { ETag } = await client.send(
        new UploadPartCommand({ ...at(key), UploadId, PartNumber, Body }),
      ).catch((e) => {
        throw failure("upload", e);
      });
      return ETag ?? "";
    },
    completeUpload: async (key, UploadId, etags) => {
      const Parts = etags.map((ETag, i) => ({ PartNumber: i + 1, ETag }));
      await client.send(
        new CompleteMultipartUploadCommand({ ...at(key), UploadId, MultipartUpload: { Parts } }),
      ).catch((e) => {
        throw failure("upload", e);
      });
    },
    abortUpload: async (key, UploadId) => {
      try {
        await client.send(new AbortMultipartUploadCommand({ ...at(key), UploadId }));
      } catch (e) {
        if (!missing(e)) throw failure("abort", e);
      }
    },
    size,
    read,
    remove,
  });

  async function size(key: string): Promise<number | null> {
    try {
      return (await client.send(new HeadObjectCommand(at(key)))).ContentLength ?? null;
    } catch (e) {
      if (missing(e)) return null;
      throw failure("head", e);
    }
  }
  async function read(key: string, start: number, length: number) {
    if (length === 0) return new Blob([]).stream();
    try {
      const { Body } = await client.send(
        new GetObjectCommand({ ...at(key), Range: `bytes=${start}-${start + length - 1}` }),
      );
      return Body!.transformToWebStream() as ReadableStream<Uint8Array>;
    } catch (e) {
      if (missing(e)) return null;
      throw failure("download", e);
    }
  }
  async function remove(key: string): Promise<void> {
    try {
      await client.send(new DeleteObjectCommand(at(key)));
    } catch (e) {
      if (!missing(e)) throw failure("delete", e);
    }
  }
}
