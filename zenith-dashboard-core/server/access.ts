/**
 * What a dashboard user may ask Zenith through the proxy. The browser never holds the credential, so this is the only
 * gate between a read-only user and a write with master access: an allowlist of route and method, where anything not
 * named is refused. The engine's own read-only access, when it has it, comes on top.
 */

/** A path safe to forward: decoded once, without tricks that Zenith and this list could read differently. */
export function proxyPath(raw: string): string[] | null {
  if (!raw.startsWith("/") || raw.includes("\\") || /%(2f|5c|00)/i.test(raw)) return null;
  const out: string[] = [];
  for (const part of raw.slice(1).split("/")) {
    let name: string;
    try {
      name = decodeURIComponent(part);
    } catch {
      return null;
    }
    // deno-lint-ignore no-control-regex
    if (!name || name === "." || name === ".." || /[\u0000-\u001f\u007f]/.test(name)) return null;
    out.push(name);
  }
  return out.length ? out : null;
}

const matches = (pattern: string, path: string[]): boolean => {
  const want = pattern.split("/").slice(1);
  if (want.at(-1) === "**") {
    return path.length >= want.length - 1 && want.slice(0, -1).every((p, i) => p === "*" || p === path[i]);
  }
  return want.length === path.length && want.every((p, i) => p === "*" || p === path[i]);
};

/** GET and HEAD routes a read-only user may call. Nothing else, and no other method. */
const READ_ONLY = [
  "/account/users/*/sessions",
  "/admin/**",
  "/aggregate/*",
  "/classes/*",
  "/classes/*/*",
  "/compliance/audit",
  "/config",
  "/field-encryption/settings",
  "/field-encryption/status",
  "/files/*",
  "/functions",
  "/health",
  "/hooks/functions",
  "/hooks/functions/*",
  "/hooks/triggers",
  "/hooks/triggers/*/*",
  "/licenses",
  "/licenses/apps",
  "/metering/usage",
  "/metering/usage.csv",
  "/metrics",
  "/plans/*/*",
  "/queue/jobs",
  "/ratelimit/*",
  "/ready",
  "/schemas",
  "/schemas/*",
  "/serverInfo",
  "/tenants",
  "/tenants/**",
  "/version",
  "/zen/api-keys",
  "/zen/automation/**",
  "/zen/cells",
  "/zen/cells/*",
  "/zen/csv/export/*",
  "/zen/features",
  "/zen/logs",
  "/zen/logs/stream",
  "/zen/migrations/status",
  "/zen/views",
  "/zen/views/*",
  "/zen/webhooks",
  "/zen/webhooks/**",
];

/**
 * Routes nobody reaches through the dashboard, whoever they are: they run commands on Zenith's machine, or answer
 * with a session or device token, which the browser must not receive.
 */
const NEVER = [
  "/account/**",
  "/device/**",
  "/login",
  "/login/**",
  "/logout",
  "/runner/**",
  "/session/**",
  "/shell/**",
];
/** The operator's view of a user's sessions: the part of `/account` the dashboard does use. */
const EXCEPT = ["/account/users/**"];

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "DELETE"]);

export interface AccessRequest {
  method: string;
  path: string[];
  readOnly: boolean;
  preventSchemaEdits?: boolean;
  preventDataExport?: boolean;
}

/** Why the proxy refuses the request, or null to let it through. */
export function refusal(r: AccessRequest): string | null {
  if (!METHODS.has(r.method)) return "Method not allowed.";
  if (NEVER.some((p) => matches(p, r.path)) && !EXCEPT.some((p) => matches(p, r.path))) {
    return "This route is not available from the dashboard.";
  }
  const read = r.method === "GET" || r.method === "HEAD";
  if (r.readOnly && !(read && READ_ONLY.some((p) => matches(p, r.path)))) {
    return "Your dashboard user is read-only.";
  }
  if (r.preventSchemaEdits && !read && (r.path[0] === "schemas" || (r.path[0] === "zen" && r.path[1] === "metadata"))) {
    return "Schema edits are turned off for this app.";
  }
  if (r.preventDataExport && r.path[0] === "zen" && r.path[1] === "csv" && r.path[2] === "export") {
    return "Data export is turned off for this app.";
  }
  return null;
}
