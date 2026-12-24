/**
 * Purge providers of the `cdn` piece: how to tell each CDN to forget a URL or a tag. Written against each service's
 * public documentation (linked at each one) and tested against a local HTTP server, not against the real services.
 *
 * A provider throws when the purge was not accepted, so the job queue retries it. What it throws says the HTTP status
 * and nothing else: a response body or a credential must not reach a job record or a log.
 *
 * @module
 */
import { type OutboundPolicy, outboundRequest } from "../../security/outbound-http.ts";
import { webhookHeaders, webhookKeyBytes } from "../../security/webhook-signature.ts";
import { signAwsRequest } from "./sigv4.ts";

/** What to purge. */
export interface CdnPurgeRequest {
  /** The same on every retry of the same purge. */
  readonly id: string;
  /** Absolute URLs, as the CDN serves them. */
  readonly urls: readonly string[];
  /** Lowercase tags (`supportsTags`). */
  readonly tags: readonly string[];
}

/** A CDN's purge API. A project can pass its own in `cdn.purge`. */
export interface CdnPurgeProvider {
  /** Shown in error messages. */
  readonly name: string;
  /** Whether `purge` honours `tags`. Without it the piece never passes any. */
  readonly supportsTags: boolean;
  /** Purges, or throws so that the job is retried. Purging twice must do no harm. */
  purge(request: CdnPurgeRequest): Promise<void>;
  /** The response header this CDN reads an object's tags from; the origin sends it with public content. */
  tagHeaders?(tags: readonly string[]): Record<string, string>;
}

/**
 * Where a provider's credentials are: environment variables that start with `env` (default `ZENITH_CDN`), or a KV v2
 * secret of Vault, read at each purge so that a rotation needs no restart. Never the credentials themselves.
 */
export type CdnCredentialsRef = { readonly env: string } | { readonly vault: string };

/** The purge provider of `zen.config.ts`. Identifiers go here; credentials, in the environment or Vault. */
export type CdnPurgeConfig =
  & { readonly credentials?: CdnCredentialsRef }
  & (
    | { readonly provider: "webhook"; readonly url: string }
    | { readonly provider: "cloudflare"; readonly zoneId: string }
    | { readonly provider: "fastly"; readonly serviceId: string }
    | {
      readonly provider: "cloudfront";
      readonly distributionId: string;
      /** `CacheTagConfig.HeaderName` of the distribution. Without it CloudFront ignores tags. */
      readonly tagHeader?: string;
    }
  );

/** Credential fields, and the end of the environment variable of each one. */
const FIELDS = {
  token: "TOKEN",
  secret: "SECRET",
  accessKeyId: "ACCESS_KEY_ID",
  secretAccessKey: "SECRET_ACCESS_KEY",
  sessionToken: "SESSION_TOKEN",
} as const;
export type CdnCredentials = { readonly [K in keyof typeof FIELDS]?: string };

const NEEDS: Record<CdnPurgeConfig["provider"], readonly (keyof typeof FIELDS)[]> = {
  webhook: ["secret"],
  cloudflare: ["token"],
  fastly: ["token"],
  cloudfront: ["accessKeyId", "secretAccessKey"],
};

export interface CdnProviderDeps {
  readonly env?: (name: string) => string | undefined;
  /** Reads a KV v2 secret's fields. */
  readonly vault?: (path: string) => Promise<Record<string, unknown> | null>;
  /** Policy for the webhook's URL, which the operator chooses. */
  readonly webhookPolicy?: OutboundPolicy;
  /** The base URL and policy of the provider's API, for tests against a local server. */
  readonly api?: { readonly url: string; readonly policy: OutboundPolicy };
}

/**
 * How to get the credentials, and what is known of them already. A missing variable is an error now, at boot; a
 * missing Vault field, when purging.
 */
function credentialsOf(
  config: CdnPurgeConfig,
  deps: CdnProviderDeps,
): { get: () => Promise<CdnCredentials>; known?: CdnCredentials } {
  const ref = config.credentials ?? { env: "ZENITH_CDN" };
  const needs = NEEDS[config.provider];
  if ("vault" in ref) {
    if (typeof ref.vault !== "string" || !ref.vault) {
      throw new Error("cdn.purge.credentials.vault: the path of a KV v2 secret.");
    }
    if (!deps.vault) {
      throw new Error("cdn.purge.credentials: Vault is not configured (VAULT_ADDR).");
    }
    const read = deps.vault;
    const get = async () => {
      const data = await read(ref.vault);
      const missing = needs.filter((f) => typeof data?.[f] !== "string" || !data[f]);
      if (missing.length) {
        throw new Error(`cdn: the Vault secret ${ref.vault} lacks ${missing.join(", ")}.`);
      }
      return data as CdnCredentials;
    };
    return { get };
  }
  if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(ref.env)) {
    throw new Error("cdn.purge.credentials.env: the prefix of the variables, such as SHOP_CDN.");
  }
  const env = deps.env ?? ((name: string) => Deno.env.get(name));
  const found = Object.fromEntries(
    Object.entries(FIELDS).map(([f, end]) => [f, env(`${ref.env}_${end}`) || undefined]),
  ) as CdnCredentials;
  const missing = needs.filter((f) => !found[f]).map((f) => `${ref.env}_${FIELDS[f]}`);
  if (missing.length) throw new Error(`cdn.purge: set ${missing.join(" and ")}.`);
  return { get: () => Promise.resolve(found), known: found };
}

const TIMEOUT_MS = 15_000;
const MAX_ANSWER = 256 * 1024;

/** Sends a purge call; anything but a 2xx is a failure to retry. */
async function call(
  what: string,
  url: string,
  init: RequestInit,
  policy: OutboundPolicy = {},
): Promise<Uint8Array> {
  const res = await outboundRequest(url, init, {
    timeoutMs: TIMEOUT_MS,
    ...policy,
    maxResponseBytes: MAX_ANSWER,
  });
  if (res.status < 200 || res.status > 299) throw new Error(`${what}: HTTP ${res.status}`);
  return res.body;
}

function chunks<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const idOf = (name: string, value: unknown): string => {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    throw new Error(`cdn.purge.${name}: the id the CDN gives, letters and digits.`);
  }
  return value;
};

/** A signed POST (Standard Webhooks) to the operator's URL: for any other CDN, or a script of one's own. */
function webhook(url: string, creds: () => Promise<CdnCredentials>, deps: CdnProviderDeps) {
  if (!URL.canParse(url)) throw new Error("cdn.purge.url: an absolute URL.");
  return {
    name: "webhook",
    supportsTags: true,
    tagHeaders: (tags: readonly string[]) => ({ "cache-tag": tags.join(",") }),
    async purge({ id, urls, tags }: CdnPurgeRequest) {
      const body = JSON.stringify({
        type: "cdn.purge",
        timestamp: new Date().toISOString(),
        data: { urls, tags },
      });
      await call("cdn webhook", url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...await webhookHeaders([(await creds()).secret!], id, body),
        },
        body,
      }, deps.webhookPolicy);
    },
  };
}

/**
 * Cloudflare: `POST /zones/{zone_id}/purge_cache` with `files` or `tags`, one field and at most 100 operations per
 * request; a token with the Cache Purge permission. Purge by tag is on every plan. The default cache key includes
 * the visitor's `Origin`, so a purge by URL can leave the copies of cross-origin requests; one by tag does not.
 * https://developers.cloudflare.com/api/resources/cache/methods/purge/
 * https://developers.cloudflare.com/cache/how-to/purge-cache/
 * https://developers.cloudflare.com/cache/how-to/purge-cache/purge-by-tags/
 * https://developers.cloudflare.com/cache/how-to/cache-keys/
 */
function cloudflare(zoneId: string, creds: () => Promise<CdnCredentials>, deps: CdnProviderDeps) {
  const base = deps.api?.url ?? "https://api.cloudflare.com";
  const endpoint = `${base}/client/v4/zones/${idOf("zoneId", zoneId)}/purge_cache`;
  return {
    name: "cloudflare",
    supportsTags: true,
    tagHeaders: (tags: readonly string[]) => ({ "cache-tag": tags.join(",") }),
    async purge({ urls, tags }: CdnPurgeRequest) {
      const { token } = await creds();
      const bodies = [
        ...chunks(tags, 100).map((t) => ({ tags: t })),
        ...chunks(urls, 100).map((f) => ({ files: f })),
      ];
      for (const body of bodies) {
        const answer = await call("cloudflare", endpoint, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(body),
        }, deps.api?.policy);
        // A partial failure can come with a 200: `success` is what says it was accepted.
        let ok = false;
        try {
          ok = JSON.parse(new TextDecoder().decode(answer))?.success === true;
        } catch { /* not the documented answer */ }
        if (!ok) throw new Error("cloudflare: the purge was not accepted");
      }
    },
  };
}

/**
 * Fastly: a `PURGE` request to the URL itself, and `POST /service/{service_id}/purge` with up to 256 keys in
 * `Surrogate-Key` (at most 16,384 bytes); a token with the `purge_select` scope. The token travels to the CDN's own
 * host, so only to one the configuration lists and always over https.
 * https://www.fastly.com/documentation/guides/full-site-delivery/purging/authenticating-api-purge-requests/
 * https://www.fastly.com/documentation/reference/api/purging/
 * https://www.fastly.com/documentation/reference/http/http-headers/Surrogate-Key/
 * https://www.fastly.com/documentation/reference/api/auth-tokens/
 */
function fastly(serviceId: string, creds: () => Promise<CdnCredentials>, deps: CdnProviderDeps) {
  const base = deps.api?.url ?? "https://api.fastly.com";
  const endpoint = `${base}/service/${idOf("serviceId", serviceId)}/purge`;
  return {
    name: "fastly",
    supportsTags: true,
    tagHeaders: (tags: readonly string[]) => ({ "surrogate-key": tags.join(" ") }),
    async purge({ urls, tags }: CdnPurgeRequest) {
      const auth = { "fastly-key": (await creds()).token! };
      // 63 tags of 256 characters and their spaces stay under the header's 16,384 bytes.
      for (const keys of chunks(tags, 63)) {
        await call("fastly", endpoint, {
          method: "POST",
          headers: { ...auth, accept: "application/json", "surrogate-key": keys.join(" ") },
        }, deps.api?.policy);
      }
      for (const url of urls) {
        await call("fastly", url, { method: "PURGE", headers: auth }, deps.api?.policy);
      }
    },
  };
}

const xml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * CloudFront: `CreateInvalidation` (API 2020-05-31), signed with SigV4 for `us-east-1`; needs
 * `cloudfront:CreateInvalidation` on the distribution. A path carries its query string. A tag is a path that starts
 * with `#`, and only works if the distribution has `CacheTagConfig`. The same `CallerReference` with the same paths
 * returns the invalidation already created, so a retry does not create another.
 * https://docs.aws.amazon.com/cloudfront/latest/APIReference/API_CreateInvalidation.html
 * https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/invalidation-specifying-objects.html
 * https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/invalidation-specifying-tags.html
 * https://docs.aws.amazon.com/general/latest/gr/cf_region.html
 * https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazoncloudfront.html
 */
function cloudfront(
  distributionId: string,
  tagHeader: string | undefined,
  creds: () => Promise<CdnCredentials>,
  deps: CdnProviderDeps,
) {
  const base = deps.api?.url ?? "https://cloudfront.amazonaws.com";
  const endpoint = new URL(
    `${base}/2020-05-31/distribution/${idOf("distributionId", distributionId)}/invalidation`,
  );
  if (tagHeader !== undefined && !/^[A-Za-z0-9-]{1,64}$/.test(tagHeader)) {
    throw new Error("cdn.purge.tagHeader: a header name.");
  }
  return {
    name: "cloudfront",
    supportsTags: tagHeader !== undefined,
    ...(tagHeader
      ? { tagHeaders: (tags: readonly string[]) => ({ [tagHeader]: tags.join(",") }) }
      : {}),
    async purge({ id, urls, tags }: CdnPurgeRequest) {
      const c = await creds();
      const paths = [
        ...urls.map((u) => new URL(u)).map((u) => u.pathname + u.search),
        ...tags.map((t) => `#${t}`),
      ];
      const items = [...new Set(paths)];
      const body = '<?xml version="1.0" encoding="UTF-8"?>' +
        '<InvalidationBatch xmlns="http://cloudfront.amazonaws.com/doc/2020-05-31/">' +
        `<CallerReference>${xml(id)}</CallerReference><Paths><Items>` +
        items.map((p) => `<Path>${xml(p)}</Path>`).join("") +
        `</Items><Quantity>${items.length}</Quantity></Paths></InvalidationBatch>`;
      const signed = await signAwsRequest({
        method: "POST",
        url: endpoint,
        body,
        region: "us-east-1",
        service: "cloudfront",
      }, {
        accessKeyId: c.accessKeyId!,
        secretAccessKey: c.secretAccessKey!,
        ...(c.sessionToken ? { sessionToken: c.sessionToken } : {}),
      });
      await call("cloudfront", endpoint.href, {
        method: "POST",
        headers: { ...signed, "content-type": "application/xml" },
        body,
      }, deps.api?.policy);
    },
  };
}

/** The provider of a configuration. Throws, naming what is wrong, so that the app does not boot with it. */
export function createCdnProvider(
  config: CdnPurgeConfig | CdnPurgeProvider,
  deps: CdnProviderDeps = {},
): CdnPurgeProvider {
  if ("purge" in config) {
    if (typeof config.purge !== "function" || typeof config.name !== "string") {
      throw new Error("cdn.purge: a provider of one's own needs a name and a purge function.");
    }
    return config;
  }
  if (!Object.hasOwn(NEEDS, config.provider)) {
    throw new Error(
      `cdn.purge.provider: ${JSON.stringify(config.provider)} is not one of ${
        Object.keys(NEEDS).join(", ")
      }.`,
    );
  }
  const { get: creds, known } = credentialsOf(config, deps);
  switch (config.provider) {
    case "webhook":
      // A malformed secret in the environment is found at boot, not at the first purge.
      if (known) webhookKeyBytes(known.secret!);
      return webhook(config.url, creds, deps);
    case "cloudflare":
      return cloudflare(config.zoneId, creds, deps);
    case "fastly":
      return fastly(config.serviceId, creds, deps);
    case "cloudfront":
      return cloudfront(config.distributionId, config.tagHeader, creds, deps);
  }
}
