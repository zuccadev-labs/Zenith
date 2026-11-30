import type { ZenithConfig } from "./src/core/types.ts";
import { requireEnv, type ZenithAppDefinition } from "./config-loader.ts";

export type { ZenithAppDefinition };

/** The listening port: ZENITH_PORT (the Helm chart sets it from zenith.port), 1337 by default. */
const PORT = Number(Deno.env.get("ZENITH_PORT") ?? 1337);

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
    if (!value) throw new Error(`[Zenith] ${app}: ENGINE_AUTH_ISSUER is set but ${name} is missing.`);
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

/** Reverse proxies whose X-Forwarded-For is trusted (ZENITH_TRUSTED_PROXIES, comma-separated IPs). */
const TRUSTED_PROXIES = (Deno.env.get("ZENITH_TRUSTED_PROXIES") ?? "").split(",").map((s) => s.trim())
  .filter(Boolean);

export const apps: ZenithAppDefinition[] = [
  {
    mountPath: "/parse",
    config: {
      appId: "myAppId1",
      masterKey: requireEnv("APP1_MASTER_KEY", { minLength: 64 }),
      serverURL: "http://localhost:1337/parse/app1",
      port: PORT,
      allowClientClassCreation: true,
      enableAnonymousUsers: false,
      cloudCodePath: "./cloud/main.ts",
      engineAuth: engineAuthFromEnv("APP1"),
      trustedProxies: TRUSTED_PROXIES,
      
      // DB Segmentada para la App 1
      databaseURI: Deno.env.get("MONGO_URI") || "mongodb://192.168.14.50:53017/app1_db?directConnection=true",
      authDatabaseURI: Deno.env.get("SCYLLA_URI") || "192.168.14.50:53042",
      mediaStorageURI: Deno.env.get("RUSTFS_URI") || "http://192.168.14.50:8614",
      cacheURI: Deno.env.get("REDIS_URI") || "redis://192.168.14.50:53079",

      // App 1: B2C E-Commerce & SaaS
      features: {
        saas: true,
        ecommerce: true,
        ai: true,
        gdpr: true,
        e2ee_media: true,
        e2ee_mode: "strict_sframe"
      }
    } as any
  },
  {
    mountPath: "/parse",
    config: {
      appId: "myAppId2",
      masterKey: requireEnv("APP2_MASTER_KEY", { minLength: 64 }),
      serverURL: "http://localhost:1337/parse/app2",
      port: PORT,
      allowClientClassCreation: false, // Prod app
      enableAnonymousUsers: false,
      engineAuth: engineAuthFromEnv("APP2"),
      trustedProxies: TRUSTED_PROXIES,
      
      // DB Segmentada para la App 2
      databaseURI: Deno.env.get("MONGO_URI") || "mongodb://192.168.14.50:53017/app2_db?directConnection=true",
      authDatabaseURI: Deno.env.get("SCYLLA_URI") || "192.168.14.50:53042",
      mediaStorageURI: Deno.env.get("RUSTFS_URI") || "http://192.168.14.50:8614",
      cacheURI: Deno.env.get("REDIS_URI") || "redis://192.168.14.50:53079",

      // App 2: Pura Infraestructura (Ataque Surface Reducida)
      features: {
        saas: false,
        ecommerce: false,
        ai: false,
        gdpr: false
      }
    } as any
  }
];
