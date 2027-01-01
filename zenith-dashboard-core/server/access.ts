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

/** Whether a path is the one of the pattern: `*` is one segment and a final `**`, any that follow. */
export const matches = (pattern: string, path: string[]): boolean => {
  const want = pattern.split("/").slice(1);
  if (want.at(-1) === "**") {
    return path.length >= want.length - 1 && want.slice(0, -1).every((p, i) => p === "*" || p === path[i]);
  }
  return want.length === path.length && want.every((p, i) => p === "*" || p === path[i]);
};

/**
 * GET and HEAD routes a read-only user may call. Nothing else, and no other method. The second barrier: the first is
 * the read-only credential, and what it cannot open (files, logs, views) is not here either.
 */
const READ_ONLY = [
  "/account/users/*/sessions",
  "/aggregate/*",
  "/classes/*",
  "/classes/*/*",
  "/cloud_code/jobs",
  "/cloud_code/jobs/**",
  "/compliance/audit",
  "/config",
  "/field-encryption/settings",
  "/field-encryption/status",
  "/functions",
  "/health",
  "/hooks/functions",
  "/hooks/functions/*",
  "/hooks/triggers",
  "/hooks/triggers/*/*",
  "/iot/devices",
  "/licenses",
  "/licenses/apps",
  "/metering/usage",
  "/metering/usage.csv",
  "/metrics",
  "/plans/*/*",
  "/push_audiences",
  "/push_audiences/*",
  "/push_statuses",
  "/push_statuses/*",
  "/queue/jobs",
  "/ratelimit/*",
  "/ready",
  "/schemas",
  "/schemas/*",
  "/schemas/*/indexes",
  "/security",
  "/segments",
  "/segments/*/evaluate",
  "/serverInfo",
  "/tenants",
  "/tenants/**",
  "/version",
  "/zen/automation/**",
  "/zen/cells",
  "/zen/cells/*",
  "/zen/cloud-code",
  "/zen/csv/export/*",
  "/zen/export/*",
  "/zen/features",
  "/zen/flags",
  "/zen/flags/*/evaluate",
  "/zen/metadata/**",
  "/zen/migrations/status",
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

/**
 * Classes where Zenith keeps its own state: the schema, the app's signing key and the rows of each relation. Nobody
 * reads or writes them as rows; the schema has its own route. It follows the engine's list (`crud.guard.ts`), which
 * `access.test.ts` reads: a name may be here before the engine has it, never after.
 */
const RESERVED = [
  "_SCHEMA",
  "_GlobalConfig",
  "_TenantKey",
  "_TenantKeyShred",
  "_AuditKey",
  "_AuditHead",
  "_SessionHandoff",
  "_DeviceAuthorization",
  "_FieldEncryptionState",
  "_FieldEncryptionSettings",
  "_Migration",
  "_ZenithFeature",
  "_InboundDelivery",
  "_SmsUsage",
  "_AiConnection",
  "_FileConnection",
  "_MediaSession",
  "_MediaRule",
  "_MediaRecording",
  "_MediaServer",
  "_IdempotencyRequest",
  "_RateLimit",
  "_AuthPurgeSync",
  "_AgentDefinition",
  "_SearchIndex",
  "_SearchDoc",
  "_FileUpload",
  "_FileVariant",
  "_CellObject",
  "_CellObjectUpload",
  "_CellData",
  "_CellCron",
];
/** Where the API keys are; an ordinary word, so only the name of a class counts. */
const API_KEYS = "api_keys";
export const isReserved = (name: string): boolean =>
  RESERVED.includes(name) || name === API_KEYS || name.startsWith("_Join:");
const NAMES_RESERVED = new RegExp(`(?<!\\w)(?:(?:${RESERVED.join("|")})(?!\\w)|_Join:)`);
/** Fields of `_Session` that hold a live credential or its digest. */
const NAMES_TOKEN = /(?<!\w)(sessionToken|_session_token|tokenHash|access|refresh)(?!\w)/;

/** Text as Zenith will read it, with its `\\uXXXX` escapes undone, twice for JSON inside JSON. */
const plain = (text: string): string => {
  const undo = (t: string) => t.replace(/\\+u([0-9a-f]{4})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  return undo(undo(text));
};

/** Why this query may not go to Zenith, or null. `className` is the class it is about, when there is one. */
function queryRefusal(text: string, className?: string): string | null {
  const said = plain(text);
  if (NAMES_RESERVED.test(said)) return "This class belongs to Zenith and is not available from the dashboard.";
  // Filtering or sorting by a token tells it bit by bit, also from another class through a subquery.
  if ((className === "_Session" || /(?<!\w)_Session(?!\w)/.test(said)) && NAMES_TOKEN.test(said)) {
    return "Session tokens are not available from the dashboard.";
  }
  return null;
}

/** Routes that copy, reshape or summarize a class: an answer from them no longer says which value was a token. */
const RESHAPES = (path: string[]): boolean =>
  path[0] === "aggregate" || (path[0] === "zen" && (path[1] === "export" || path[1] === "csv"));

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "DELETE"]);

export interface AccessRequest {
  method: string;
  path: string[];
  query?: URLSearchParams;
  readOnly: boolean;
  preventSchemaEdits?: boolean;
  preventDataExport?: boolean;
  /** The classes of `config.className` in this Zenith app: read as any other, and written only through `/settings`. */
  settingsClasses?: readonly string[];
}

/** Why the proxy refuses the request, or null to let it through. */
export function refusal(r: AccessRequest): string | null {
  if (!METHODS.has(r.method)) return "Method not allowed.";
  if (NEVER.some((p) => matches(p, r.path)) && !EXCEPT.some((p) => matches(p, r.path))) {
    return "This route is not available from the dashboard.";
  }
  if (r.path.some(isReserved)) return "This class belongs to Zenith and is not available from the dashboard.";
  if (RESHAPES(r.path) && r.path.includes("_Session")) return "Sessions can only be read as rows.";
  const className = r.path[0] === "classes" ? r.path[1] : undefined;
  for (const [key, value] of r.query ?? []) {
    if (r.path[0] === "aggregate" && plain(value).includes(`"${API_KEYS}"`)) {
      return "This class belongs to Zenith and is not available from the dashboard.";
    }
    if (r.path[0] === "aggregate" && /(?<!\w)_Session(?!\w)/.test(plain(value))) {
      return "Sessions can only be read as rows.";
    }
    if (className === "_Session" && key === "distinct") return "Sessions can only be read as rows.";
    const why = queryRefusal(value, className);
    if (why) return why;
  }
  const read = r.method === "GET" || r.method === "HEAD";
  if (r.readOnly && !(read && READ_ONLY.some((p) => matches(p, r.path)))) {
    return "Your dashboard user is read-only.";
  }
  // Its schema too: with its permissions open, the app's clients would reach it.
  if (!read && r.settingsClasses?.some((c) => r.path.includes(c))) {
    return "The dashboard keeps its settings in this class: change them where they are used.";
  }
  if (r.preventSchemaEdits && !read && (r.path[0] === "schemas" || (r.path[0] === "zen" && r.path[1] === "metadata"))) {
    return "Schema edits are turned off for this app.";
  }
  const [zen, a, b] = r.path;
  if (r.preventDataExport && zen === "zen" && (a === "export" || (a === "csv" && b === "export"))) {
    return "Data export is turned off for this app.";
  }
  return null;
}

/** Routes whose body says what to do and to which class: it is read before it is forwarded. */
export const hasOperations = (method: string, path: string[]): boolean =>
  method !== "GET" && method !== "HEAD" && path.length === 1 && (path[0] === "batch" || path[0] === "graphql");

/** Every text in a JSON value, names of fields included. */
function* texts(value: unknown): Generator<string> {
  if (typeof value === "string") yield value;
  else if (Array.isArray(value)) { for (const v of value) yield* texts(v); }
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      yield k;
      yield* texts(v);
    }
  }
}

/** Mutations of Parse's typed schema that answer with a session: what `/login` is among the routes. */
const SIGNS_IN = /(?<!\w)(logIn|logInWith|signUp)(?!\w)/;
const EDITS_SCHEMA = /(?<!\w)(create|update|delete)Class(?!\w)/;
/** {@link NAMES_TOKEN}, also as the value of an `order`. */
const ORDERS_TOKEN = /(?<!\w)(sessionToken|_session_token|tokenHash|access|refresh)(_ASC|_DESC)?(?!\w)/;

/** The typed schema has names of its own: `sessions` for `_Session`, `createClass` for a `POST /schemas`. */
function graphqlRefusal(r: AccessRequest, said: string): string | null {
  const text = plain(said);
  if (SIGNS_IN.test(text)) return "Signing in is not available from the dashboard's GraphQL console.";
  if (/session/i.test(text) && ORDERS_TOKEN.test(text)) return "Session tokens are not available from the dashboard.";
  if (r.preventSchemaEdits && EDITS_SCHEMA.test(text)) return "Schema edits are turned off for this app.";
  return null;
}

/** {@link refusal} for each operation of `/batch`, and for what a GraphQL document names. */
export function bodyRefusal(r: AccessRequest, body: unknown): string | null {
  if (r.path[0] === "graphql") {
    const said = [...texts(body)].join("\n");
    if (r.settingsClasses?.some((c) => plain(said).toLowerCase().includes(c.toLowerCase()))) {
      return "The dashboard keeps its settings in this class: it is not available here.";
    }
    return graphqlRefusal(r, said) ?? queryRefusal(said);
  }
  const requests = (body as { requests?: unknown } | null)?.requests;
  if (!Array.isArray(requests)) return "The body of /batch needs requests[].";
  for (const op of requests as ({ method?: unknown; path?: unknown; body?: unknown } | null)[]) {
    if (typeof op?.path !== "string") return "Each operation of /batch needs a path.";
    const [address = "", search = ""] = op.path.split(/\?(.*)/s);
    const path = proxyPath(address);
    // As in Parse, a path may start with the server's own: only the CRUD of /classes runs inside a batch.
    const at = path?.indexOf("classes") ?? -1;
    if (!path || at < 0 || path.length > at + 3) return "/batch only takes operations on /classes.";
    const query = new URLSearchParams(search);
    const method = String(op.method ?? "GET").toUpperCase();
    const why = refusal({ ...r, method, path: path.slice(at), query }) ??
      (method === "GET" && path[at + 1] === "_Session" && (op.body as Record<string, unknown> | null)?.distinct
        ? "Sessions can only be read as rows."
        : null) ??
      (method === "GET" ? queryRefusal([...texts(op.body)].join("\n"), path[at + 1]) : null);
    if (why) return why;
  }
  return null;
}
