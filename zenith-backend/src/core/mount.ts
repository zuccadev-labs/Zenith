/**
 * @module @zenith/core/mount
 *
 * Several apps behind one port, each under its path (`/prod`, `/dev`): which one a request is for, and the request as
 * that app sees it, without the mount path. `serveZenith` and `mountZenith` (mod.ts) compose the apps and use this.
 */
import { corsHeadersFor, DEFAULT_CACHE_CONTROL, requestLogEnabled } from "./pipeline.ts";
import { mongoDatabaseName } from "./mongo-uri.ts";
import { DEFAULT_DATABASE_URI } from "./defaults.ts";

type Info = Pick<Deno.ServeHandlerInfo, "remoteAddr">;

/** An app that is running, under its path (`""` for the root). */
export interface MountedApp {
  path: string;
  appId: string;
  /** Null for an app without HTTP routes. */
  handler: ((req: Request, info?: Info) => Promise<Response>) | null;
  /** Its readiness checks (observability piece). */
  ready?: () => Promise<{ status?: string }>;
}

/** The path as requests carry it: `/prod`, or `""` for the root. Throws on anything that is not a plain path. */
export function mountPath(path: string): string {
  const clean = String(path).replace(/\/+$/, "");
  if (typeof path !== "string" || !path || !/^(\/[A-Za-z0-9._~-]+)*$/.test(clean)) {
    throw new Error(
      `path: ${JSON.stringify(path)} is not a mount path such as "/prod", or "/" for the root.`,
    );
  }
  return clean;
}

/**
 * Refuses two apps with one id: the id is what chooses the app on a path, and what `Zen` finds its data by. Two apps
 * on one database are only warned of: it can be meant (the same data with other pieces).
 */
export function checkMounts(
  apps: ReadonlyArray<{ config: { appId: string; databaseURI?: string } }>,
  warn: (m: string) => void = console.warn,
): void {
  const ids = new Set<string>();
  const databases = new Map<string, string>();
  for (const { config } of apps) {
    if (ids.has(config.appId)) {
      throw new Error(`Two apps have the application id "${config.appId}": each needs its own.`);
    }
    ids.add(config.appId);
    const uri = config.databaseURI || DEFAULT_DATABASE_URI;
    const hosts = uri.replace(/^[a-z+]+:\/\//, "").split(/[/?]/)[0].replace(/^.*@/, "");
    const database = `${hosts.split(",").sort().join(",")}/${mongoDatabaseName(uri, config.appId)}`;
    const other = databases.get(database);
    if (other) {
      warn(
        `[Zenith] ⚠️ Apps "${other}" and "${config.appId}" use the same database (${database}): they share every ` +
          "object, user, session and job. Give each its own databaseURI unless you mean it.",
      );
    }
    databases.set(database, config.appId);
  }
}

const json = (status: number, body: unknown, headers: Record<string, string>) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": DEFAULT_CACHE_CONTROL, ...headers },
  });

/**
 * The handler of the whole server. The longest path that holds the request wins (`/prod` holds `/prod` and
 * `/prod/…`, not `/production`); apps that share a path are told apart by the application id.
 */
export function createMountHandler(
  apps: readonly MountedApp[],
): (req: Request, info?: Info) => Promise<Response> {
  const byPath = new Map<string, Map<string, NonNullable<MountedApp["handler"]>>>();
  for (const { path, appId, handler } of apps) {
    if (!handler) continue;
    if (!byPath.has(path)) byPath.set(path, new Map());
    byPath.get(path)!.set(appId, handler);
  }
  const mounts = [...byPath].sort(([a], [b]) => b.length - a.length);
  const logRequests = requestLogEnabled();

  return async (req, info) => {
    const url = new URL(req.url);
    // Process health for Kubernetes probes and load balancers: no Application ID, no mount path. The server only
    // listens once every app is composed, so answering means it is up.
    if ((url.pathname === "/health" || url.pathname === "/healthz") && req.method === "GET") {
      return json(200, { status: "ok", apps: apps.length }, {});
    }
    // Readiness for the Kubernetes readinessProbe: every app's database (and external cache) answers. 503 with each
    // app's checks when one does not, so the pod leaves the Service.
    if ((url.pathname === "/ready" || url.pathname === "/readyz") && req.method === "GET") {
      const reports = await Promise.all(
        apps.flatMap((a) => a.ready ? [a.ready().then((r) => [a.appId, r] as const)] : []),
      );
      const ready = reports.every(([, report]) => report.status === "ready");
      return json(ready ? 200 : 503, {
        status: ready ? "ready" : "unavailable",
        apps: Object.fromEntries(reports),
      }, {});
    }
    const appId = req.headers.get("Zen-Application-Id") ??
      req.headers.get("X-Parse-Application-Id") ?? url.searchParams.get("appId");
    if (logRequests && req.method !== "OPTIONS") {
      console.log(`[request] ${req.method} ${url.pathname} - appId: ${appId}`);
    }

    const mount = mounts.find(([path]) =>
      url.pathname === path || url.pathname.startsWith(`${path}/`)
    );
    if (!mount) {
      return json(404, { code: 101, error: "No Zenith App mounted at this path." }, {
        "Access-Control-Allow-Origin": "*",
      });
    }
    const [path, handlers] = mount;
    const handler = (appId ? handlers.get(appId) : undefined) ??
      (handlers.size === 1 ? handlers.values().next().value : undefined);
    if (!handler) {
      // A preflight carries no Application ID.
      if (req.method === "OPTIONS") {
        return new Response(null, { status: 204, headers: corsHeadersFor(req) });
      }
      return json(403, {
        code: 212,
        error: "Invalid or missing Application ID for this mount path.",
      }, corsHeadersFor(req));
    }

    // Set as a path, not parsed again: `//host/x` after the mount would name another host.
    url.pathname = url.pathname.slice(path.length) || "/";
    // The app sees paths without its mount: X-Forwarded-Prefix tells it (absolute URLs it returns, such as signed
    // file URLs). Set here, overwriting any value from the client.
    const headers = new Headers(req.headers);
    if (path) headers.set("x-forwarded-prefix", path);
    else headers.delete("x-forwarded-prefix");
    const inner = new Request(
      url.href,
      { method: req.method, headers, body: req.body, duplex: "half" } as RequestInit,
    );
    // A WebSocket route upgrades the request the server received, not this rewritten copy (core/ws.ts).
    if ((req.headers.get("upgrade") ?? "").toLowerCase() === "websocket") {
      (inner as unknown as { __upgradeSource: Request }).__upgradeSource = req;
    }
    // The app reads the client address from `info` (master key only from localhost, limits per client).
    return await handler(inner, info);
  };
}
