import type { ZenithConfig } from "./src/core/types.ts";
import { requireEnv, serviceURI, type ZenithAppDefinition } from "./config-loader.ts";

export type { ZenithAppDefinition };

/** The listening port: ZENITH_PORT (the Helm chart sets it from zenith.port), 1409 by default. */
const PORT = Number(Deno.env.get("ZENITH_PORT") ?? 1409);

/** `APPn_NAME` first, then `NAME`: one engine-auth for every app, or one per app. */
const envFor = (app: string, name: string): string | undefined =>
  Deno.env.get(`${app}_${name}`) || Deno.env.get(name) || undefined;

/**
 * engine-auth from the environment. Without ENGINE_AUTH_ISSUER the app boots without it (user routes
 * answer 503); with the issuer, a missing client id, audience or session key stops the boot.
 */
function engineAuthFromEnv(app: string): ZenithConfig["engineAuth"] {
  const issuer = envFor(app, "ENGINE_AUTH_ISSUER");
  if (!issuer) return undefined;
  const required = (name: string): string => {
    const value = envFor(app, name);
    if (!value) {
      throw new Error(`[Zenith] ${app}: ENGINE_AUTH_ISSUER is set but ${name} is missing.`);
    }
    return value;
  };
  return {
    issuer,
    url: envFor(app, "ENGINE_AUTH_URL"),
    clientId: required("ENGINE_AUTH_CLIENT_ID"),
    audience: required("ENGINE_AUTH_AUDIENCE"),
    sessionKey: required("ENGINE_AUTH_SESSION_KEY"),
    provider: envFor(app, "ENGINE_AUTH_PROVIDER"),
  };
}

/** Reverse proxies whose X-Forwarded-For is trusted (ZENITH_TRUSTED_PROXIES, comma-separated IPs or CIDR ranges). */
const TRUSTED_PROXIES = (Deno.env.get("ZENITH_TRUSTED_PROXIES") ?? "").split(",").map((s) =>
  s.trim()
)
  .filter(Boolean);

/**
/**
 * Optional services, never a fixed address: without SCYLLA_URI no app connects to ScyllaDB; without RUSTFS_URI
 * object storage points at a local RustFS (src/mod.ts).
 */
const SERVICE_URIS = {
  authDatabaseURI: serviceURI("SCYLLA_URI", undefined, { required: false }),
  mediaStorageURI: serviceURI("RUSTFS_URI", undefined, { required: false }),
  cacheURI: serviceURI("REDIS_URI", undefined, { required: false }),
};

/**
 * MongoDB URI of one app. `APPn_MONGO_URI` is used as given, database included. The shared `MONGO_URI` is a server
 * for every app: its database path is dropped so each app keeps its own database, named after its appId. Since the
 * engine uses the database named in the URI, two apps sharing a URI with a path would otherwise write into the same
 * database. In production, without either variable the boot stops (serviceURI).
 */
function mongoUriFor(app: string): string {
  const own = Deno.env.get(`${app}_MONGO_URI`);
  if (own) return own;
  return serviceURI("MONGO_URI", "mongodb://localhost:27017/").replace(
    /^(mongodb(?:\+srv)?:\/\/[^/?]*)\/[^?]*/,
    "$1/",
  );
}

export const apps: ZenithAppDefinition[] = [
  {
    mountPath: "/parse",
    config: {
      appId: "myAppId1",
      masterKey: requireEnv("APP1_MASTER_KEY", { minLength: 64 }),
      serverURL: Deno.env.get("APP1_SERVER_URL") ?? "http://localhost:1409/parse/app1",
      port: PORT,
      // Clients create classes only while you try it: in production, your schemas do.
      allowClientClassCreation: Deno.env.get("ZENITH_ENV") !== "production",
      cloudCodePath: "./cloud/main.ts",
      engineAuth: engineAuthFromEnv("APP1"),
      trustedProxies: TRUSTED_PROXIES,

      // One database per app: APP1_MONGO_URI, or the shared MONGO_URI with the appId as database.
      databaseURI: mongoUriFor("APP1"),
      ...SERVICE_URIS,

      // App 1: B2C E-Commerce & SaaS
      features: {
        // Billing needs Stripe's keys and in production the engine does not boot without them: on only when there is one.
        saas: Boolean(Deno.env.get("STRIPE_API_KEY") || Deno.env.get("STRIPE_WEBHOOK_SECRET")),
        ecommerce: true,
        ai: true,
        gdpr: true,
        e2ee_media: true,
        e2ee_mode: "strict_sframe",
      },
    } as any,
  },
  {
    mountPath: "/parse",
    config: {
      appId: "myAppId2",
      masterKey: requireEnv("APP2_MASTER_KEY", { minLength: 64 }),
      serverURL: Deno.env.get("APP2_SERVER_URL") ?? "http://localhost:1409/parse/app2",
      port: PORT,
      allowClientClassCreation: false, // Prod app
      engineAuth: engineAuthFromEnv("APP2"),
      trustedProxies: TRUSTED_PROXIES,

      // One database per app: APP2_MONGO_URI, or the shared MONGO_URI with the appId as database.
      databaseURI: mongoUriFor("APP2"),
      ...SERVICE_URIS,

      // App 2: Pura Infraestructura (Ataque Surface Reducida)
      features: {
        saas: false,
        ecommerce: false,
        ai: false,
        gdpr: false,
      },
    } as any,
  },
];
