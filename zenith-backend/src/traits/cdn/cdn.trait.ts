/**
 * Zenith behind the customer's own CDN (`features.cdn`, off by default). It is not a CDN: it gives public files a
 * lasting URL on one, serves them with headers a shared cache can use, and purges what stops being public.
 *
 * - **Which files:** only those whose ACL gives `*` read. Any other keeps its signed URL, which no cache may store.
 * - **URL:** `<publicBaseURL>/cdn/files/<objectId>/<content id>/<name>`. The content id changes with the content, and
 *   content is written once, so what a URL serves never changes; it can only stop existing.
 * - **Purge:** a job of the durable queue (`cdn.purge`), recorded before the file is deleted or closed, so a crash in
 *   between loses nothing. It runs {@link PURGE_DELAY_MS} later, once the change is in the database: purging first
 *   would let the CDN fetch the file again.
 */
import { content, describeAnswers, object } from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import { bodyObject } from "../../core/fields.ts";
import { errRes, jsonObject, jsonRes } from "../../core/trait-utils.ts";
import { INLINE_FILE_TYPES } from "../../core/pipeline.ts";
import { webhookOutboundPolicy } from "../../security/outbound-http.ts";
import {
  contentId,
  isPublicFile,
  type PublicFileUrls,
  publicServerUrl,
} from "../storage/storage.trait.ts";
import {
  type CdnProviderDeps,
  type CdnPurgeConfig,
  type CdnPurgeProvider,
  createCdnProvider,
} from "./providers.ts";

export const CDN_PURGE_JOB = "cdn.purge";
/** Wait between recording the purge of a file and running it. */
export const PURGE_DELAY_MS = 5_000;
/** 2, 4, 8… seconds between attempts: about 17 minutes in all before the job is left as failed. */
const PURGE_ATTEMPTS = 10;
/** URLs or tags in one job: every provider takes them in one go, and a retry repeats at most these. */
const JOB_ITEMS = 100;
/** URLs plus tags in one purge call. */
export const MAX_PURGE_ITEMS = 1000;
const YEAR = 31_536_000;

/** The `cdn` section of `zen.config.ts`. */
export interface CdnConfig {
  /** Where the CDN serves this app: its origin is the app's URL, mount path included. `https://cdn.example.com`. */
  readonly publicBaseURL: string;
  /**
   * Seconds a cache may keep a public file. By default a year with `purge`, and an hour without it: nothing else would
   * take a deleted file out of the CDN.
   */
  readonly maxAgeSeconds?: number;
  /** How to purge the CDN. Without it nothing is purged. */
  readonly purge?: CdnPurgeConfig | CdnPurgeProvider;
  /** Other hosts the same CDN serves (`www.example.com`) whose URLs may be purged. */
  readonly hosts?: readonly string[];
}

/** What to purge from the CDN. */
export interface CdnPurge {
  /** Absolute URLs on `publicBaseURL`'s host or one of `cdn.hosts`. */
  readonly urls?: readonly string[];
  /** Tags the content was served with; only if the provider supports them. */
  readonly tags?: readonly string[];
}

/** The `cdn` capability, for other pieces and for `Zen.CDN`. */
export interface CdnApi {
  /** Whether a provider is configured, and whether it purges by tag. */
  capabilities(): { purge: boolean; tags: boolean };
  /** Records the purge as durable jobs and returns their ids; 142 if it cannot be done. */
  purge(what: CdnPurge): Promise<{ jobs: string[] }>;
  /** The headers that tag a public response for a later purge; none if the CDN has no tags. */
  tagHeaders(tags: readonly string[]): Record<string, string>;
}

interface Settings {
  base: string;
  hosts: ReadonlySet<string>;
  maxAge: number;
  provider?: CdnPurgeProvider;
}

const invalid = (why: string) => ZenithErrors.validationFailed(why);

/** Lowercase: Fastly tells cases apart and the others do not. */
function tagOf(raw: unknown): string {
  // ASCII without spaces, commas (separators) or `*` (a wildcard elsewhere); 256 is CloudFront's limit.
  if (typeof raw !== "string" || !/^[\x21-\x29\x2B\x2D-\x7E]{1,256}$/.test(raw)) {
    throw invalid("tags: 1 to 256 printable ASCII characters, without spaces, commas or *.");
  }
  return raw.toLowerCase();
}

const list = (name: string, raw: unknown): unknown[] => {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw invalid(`${name} must be an array.`);
  return raw;
};

/** Checks the configuration; throws, so the app does not boot with an invalid one. */
export function cdnSettings(config: CdnConfig, deps: CdnProviderDeps = {}): Settings {
  let base: string | undefined;
  try {
    base = publicServerUrl(config?.publicBaseURL);
  } catch { /* the error below says what is expected */ }
  if (!base) {
    throw new Error("cdn.publicBaseURL: the CDN's absolute URL, such as https://cdn.example.com.");
  }
  const maxAge = config.maxAgeSeconds ?? (config.purge ? YEAR : 3600);
  if (!Number.isInteger(maxAge) || maxAge < 0 || maxAge > YEAR) {
    throw new Error(`cdn.maxAgeSeconds: an integer from 0 to ${YEAR}.`);
  }
  const hosts = new Set([new URL(base).host]);
  for (const h of config.hosts ?? []) {
    const url = typeof h === "string" && URL.canParse(`https://${h}`) ? new URL(`https://${h}`) : 0;
    if (!url || url.host !== h.toLowerCase()) {
      throw new Error(`cdn.hosts: ${JSON.stringify(h)} is not a host.`);
    }
    hosts.add(url.host);
  }
  return {
    base,
    hosts,
    maxAge,
    ...(config.purge ? { provider: createCdnProvider(config.purge, deps) } : {}),
  };
}

/**
 * The `cdn` piece: lasting URLs, cache headers and durable purges for public files behind the customer's CDN.
 *
 * @barrits-trait ZenithCdn
 * @barrits-summary ZenithCdn
 * @barrits-provides cdn_routes, cdn
 * @barrits-consumes db, storage, queue
 * @barrits-tags uses:events, uses:runtime-features
 * @barrits-state settings
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const CdnTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithCdn",
  provides: ["cdn_routes", "cdn"],
  consumes: ["db", "storage", "queue"],
  tags: ["uses:events", "uses:runtime-features"],
  state: ["settings"],
  runtimes: ["deno"],
  summary:
    "Public files behind the customer's CDN: lasting URLs, cache headers and durable purges (webhook, Cloudflare, Fastly, CloudFront).",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const queue = deps.traits["queue"];
    const features = deps.traits["runtime-features"];
    let settings: Settings | null = null;

    const enabled = () => !features?.isEnabled || features.isEnabled("cdn");
    const pathOf = (file: any) =>
      `/cdn/files/${encodeURIComponent(file.objectId)}/${encodeURIComponent(contentId(file))}/${
        // CloudFront reads a final * of a path as a wildcard.
        encodeURIComponent(file.name).replaceAll("*", "%2A")}`;
    const fileTag = (file: any) => `zenith-file-${String(file.objectId).toLowerCase()}`;
    const tagsSupported = () => settings?.provider?.supportsTags === true;

    const enqueue = async (
      urls: string[],
      tags: string[],
      delayMs = 0,
    ): Promise<{ jobs: string[] }> => {
      const jobs: string[] = [];
      const add = async (part: { urls: string[]; tags: string[] }) => {
        const id = crypto.randomUUID();
        const job = await queue.enqueue(CDN_PURGE_JOB, { id, ...part }, {
          maxAttempts: PURGE_ATTEMPTS,
          delayMs,
        });
        jobs.push(job.jobId);
      };
      const batches = Math.ceil(Math.max(urls.length, tags.length) / JOB_ITEMS);
      for (let i = 0; i < batches; i++) {
        const slice = (l: string[]) => l.slice(i * JOB_ITEMS, (i + 1) * JOB_ITEMS);
        await add({ urls: slice(urls), tags: slice(tags) });
      }
      return { jobs };
    };

    const api = {
      /** Reads the `cdn` configuration (createZenithApp, at boot); throws if it is invalid. */
      configure: (config: CdnConfig, d: CdnProviderDeps & { production?: boolean } = {}) => {
        settings = cdnSettings(config, {
          webhookPolicy: webhookOutboundPolicy(d.production ?? true),
          ...d,
        });
      },

      capabilities: () => ({ purge: !!settings?.provider, tags: tagsSupported() }),

      purge: async (what: CdnPurge): Promise<{ jobs: string[] }> => {
        const s = settings;
        if (!s?.provider) throw invalid("No purge provider is configured (cdn.purge).");
        const urls = [...new Set(list("urls", what?.urls).map((raw) => purgeUrl(raw, s)))];
        const tags = [...new Set(list("tags", what?.tags).map(tagOf))];
        const total = urls.length + tags.length;
        if (total < 1 || total > MAX_PURGE_ITEMS) {
          throw invalid(`urls and tags: 1 to ${MAX_PURGE_ITEMS} in all.`);
        }
        if (tags.length && !tagsSupported()) {
          throw invalid(`The ${s.provider.name} provider does not purge by tag as configured.`);
        }
        return await enqueue(urls, tags);
      },

      tagHeaders: (tags: readonly string[]): Record<string, string> =>
        tagsSupported() ? settings!.provider!.tagHeaders?.(tags.map(tagOf)) ?? {} : {},
    };

    /** An absolute http(s) URL of this CDN, normalized (percent-encoded, without fragment). */
    function purgeUrl(raw: unknown, s: Settings): string {
      let u: URL;
      try {
        if (typeof raw !== "string" || raw.length > 4000) throw 0;
        u = new URL(raw);
      } catch {
        throw invalid("urls: absolute URLs of at most 4000 characters.");
      }
      // Only this CDN's hosts: a provider may send its credential to the URL itself (Fastly).
      if (!/^https?:$/.test(u.protocol) || u.username || u.password || !s.hosts.has(u.host)) {
        throw invalid(`urls: ${u.host || "that URL"} is not a host of this CDN (cdn.hosts).`);
      }
      if (u.pathname.includes("*")) throw invalid("urls: wildcards are not supported.");
      u.hash = "";
      return u.href;
    }

    /** Purges everything a file was served as. Does nothing without a provider. */
    const purgeFile = async (file: any): Promise<void> => {
      if (!settings?.provider) return;
      // Both: some caches keep a copy per Origin that only the tag reaches, and some have no tags.
      const url = `${settings.base}${pathOf(file)}`;
      const variants = await deps.traits["storage"].variantQueries?.(file) ?? [];
      await enqueue(
        [url, ...variants.map((query: string) => `${url}?${query}`)],
        tagsSupported() ? [fileTag(file)] : [],
        PURGE_DELAY_MS,
      );
    };

    queue.registerWorker(
      CDN_PURGE_JOB,
      async (data: { id: string; urls: string[]; tags: string[] }) => {
        // Still runs with the piece turned off at runtime: what the CDN holds is still out there.
        if (!settings?.provider) throw new Error("cdn: no purge provider is configured");
        await settings.provider.purge(data);
      },
    );

    const publicUrls: PublicFileUrls = {
      url: (file) => settings && enabled() ? `${settings.base}${pathOf(file)}` : undefined,
      retire: purgeFile,
    };
    deps.traits["storage"].usePublicUrls(publicUrls);
    // The master key and Cloud Code can also change _File through the CRUD, which announces it afterwards.
    for (const change of ["_File.updated", "_File.deleted"]) {
      deps.traits["events"]?.on?.(
        change,
        (file: any) => file?.objectId && file?.name ? purgeFile(file) : undefined,
      );
    }

    const notFound = () => jsonRes({ code: 101, error: "file not found" }, 404);
    const serve = async (req: Request, ctx: any): Promise<Response> => {
      if (!settings) return notFound();
      const { objectId, version, filename } = ctx.params;
      let name: string, content: string, id: string;
      try {
        [id, content, name] = [objectId, version, filename].map(decodeURIComponent);
      } catch {
        return notFound();
      }
      // Who asks does not matter: the same answer for everyone, or none. A private, deleted or replaced file and one
      // that never existed look the same.
      const file = await db.read("_File", id);
      if (!isPublicFile(file) || file.name !== name || contentId(file) !== content) {
        return notFound();
      }
      const type = String(file.contentType ?? "").toLowerCase();
      const res = await deps.traits["storage"].respond(req, file, {
        "cache-control": `public, max-age=${settings.maxAge}, immutable`,
        "x-content-type-options": "nosniff",
        // For a browser page of another origin that isolates itself (COEP): the file is public anyway.
        "cross-origin-resource-policy": "cross-origin",
        "content-disposition": INLINE_FILE_TYPES.has(type) ? "inline" : "attachment",
        ...api.tagHeaders([fileTag(file)]),
      });
      return res ?? notFound();
    };

    const fileRoute = (method: "GET" | "HEAD", summary: string) => ({
      method,
      path: "/cdn/files/:objectId/:version/:filename",
      readOnly: false,
      access: "public" as const,
      // The CDN sends no app header (nor does whoever opens the URL).
      appIdOptional: true,
      _openapi: {
        summary,
        description:
          "Solo archivos cuyo ACL deja leer a cualquiera; los demás responden 404. Admite If-None-Match, If-Modified-Since y Range.",
        tags: ["CDN"],
      },
      handler: serve,
    });

    const cdn_routes = [
      fileRoute("GET", "Sirve un archivo público para la CDN"),
      fileRoute("HEAD", "Cabeceras de un archivo público para la CDN"),
      {
        method: "POST" as const,
        path: "/zen/cdn/purge",
        access: "master" as const,
        _openapi: {
          summary: "Purga URL o etiquetas de la CDN",
          description:
            "Cuerpo {urls?, tags?}. Responde 202 con los trabajos encolados; su resultado se ve en /queue/jobs.",
          tags: ["CDN"],
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    urls: { type: "array", items: { type: "string" } },
                    tags: { type: "array", items: { type: "string" } },
                  },
                },
              },
            },
          },
        },
        handler: async (req: Request) => {
          try {
            const { urls, tags, ...rest } = bodyObject(await jsonObject(req));
            const extra = Object.keys(rest);
            if (extra.length) throw invalid(`Unknown fields: ${extra.join(", ")}.`);
            return jsonRes(await api.purge({ urls, tags }), 202);
          } catch (e) {
            return errRes(e);
          }
        },
      },
    ];

    const file = content("*/*", { type: "string", format: "binary" });
    describeAnswers(cdn_routes, {
      "GET /cdn/files/:objectId/:version/:filename": { 200: file, 206: file, 304: null },
      "HEAD /cdn/files/:objectId/:version/:filename": { 200: null, 304: null },
      "POST /zen/cdn/purge": { 202: object({ jobs: "string[]! Los trabajos, en /queue/jobs" }) },
    });

    return { cdn_routes, cdn: api };
  },
});
