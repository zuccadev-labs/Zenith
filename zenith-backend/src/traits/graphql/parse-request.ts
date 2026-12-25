/**
 * The typed schema of one project (parse-schema.ts) and its requests: which classes each caller sees, when the schema
 * is built again, and how a request reaches the REST routes and becomes a GraphQL document (multipart uploads too).
 */
import type { DocumentNode, GraphQLSchema, OperationDefinitionNode } from "graphql";
import { ZenithError, ZenithErrors } from "../../core/errors.ts";
import { denied } from "../../core/router.ts";
import { withBodyLimit } from "../../core/body-limit.ts";
import { MAX_BASE64_UPLOAD_BYTES } from "../../core/parse-js-body.ts";
import { dataScope, functionScope, missingKeyScope } from "../../security/api-keys/scopes.ts";
import { MODE_HEADER } from "../auth/cookie-session.ts";
import { functionAccess } from "../cloud/validator.ts";
import { clpAllows, isReservedClass, isServerClass } from "../rest/crud.guard.ts";
import { callerOf } from "../rest/crud.trait.ts";
import {
  buildParseSchema,
  type ClassNames,
  classNames,
  isGraphQLName,
  SIGN_IN_MUTATIONS,
} from "./parse-schema.ts";
import type { ClassMap, ParseClass } from "./parse-values.ts";

type Doc = Record<string, any>;

/** How long a replica may serve a schema after a class changed on another one. */
export const SCHEMA_REFRESH_MS = 5_000;
/** Built schemas kept: one per set of classes that some caller sees. */
const MAX_SCHEMAS = 16;

/** The `graphql` part of the configuration. */
export interface GraphQLConfig {
  /**
   * Serve Parse Server's typed schema (a type, queries and mutations per class) next to the generic operations. On
   * by default; `false` leaves only `get`, `find`, `create`, `update` and `delete`.
   */
  parseSchema?: boolean;
  /**
   * Let a signed-in user introspect the typed schema, with the classes it may use. Off by default, as Parse Server's
   * `graphQLPublicIntrospection`: without the master key introspection shows the generic schema only.
   */
  publicIntrospection?: boolean;
}

/** What the server gives `/graphql` to reach the other routes (core/server.trait.ts). */
export interface GraphQLServer {
  /** The router, after the per-address limit of the route the request goes to. */
  dispatch: (req: Request, ctx: any) => Promise<Response>;
  /** Resolves the session of `req`, as for any request. */
  authenticate: (req: Request, ctx: any) => Promise<any>;
  /** The body limit in force for the routes that declare none. */
  maxBodyBytes: number;
}

// ─── Schemas ─────────────────────────────────────────────────────────────────

interface Snapshot {
  at: number;
  revision: unknown;
  /** What the types depend on, to build again only when it changes. */
  print: string;
  version: number;
  classes: Map<string, ParseClass & { clp?: Doc }>;
  names: Map<string, ClassNames>;
  hidden: Map<string, Set<string>>;
}

/** A schema and the classes its types come from. */
export interface CallerSchema {
  schema: GraphQLSchema;
  classes: ClassMap;
}

/** The fields that some callers do not get although the class requires them: they cannot be non-null. */
function mayBeMissing(def: Doc): Set<string> {
  const out = new Set<string>();
  for (const list of Object.values<any>(def.clp?.protectedFields ?? {})) {
    for (const f of Array.isArray(list) ? list : []) out.add(String(f));
  }
  for (const [f, d] of Object.entries<any>(def.fields ?? {})) if (d?.sensitive) out.add(f);
  return out;
}

/** The typed schemas of the project, by the classes their caller sees. */
export class ParseSchemas {
  #now?: Snapshot;
  #loading?: Promise<Snapshot>;
  readonly #built = new Map<string, CallerSchema>();
  readonly #warned = new Set<string>();
  /** How many schemas have been built, and the time of the last one: for tests and measurements. */
  readonly stats: { builds: number; lastMs: number } = { builds: 0, lastMs: 0 };

  /** `traits`: the live capabilities. `refreshMs`: see SCHEMA_REFRESH_MS. */
  constructor(private readonly traits: Doc, public refreshMs: number = SCHEMA_REFRESH_MS) {}

  /** Whether the composition can describe its classes. */
  get available(): boolean {
    return typeof this.traits["schema"]?.readSchemas === "function";
  }

  /**
   * The classes as they are now: at once after a change made by this replica (`schema.revision`), and within
   * `refreshMs` after one made by another. While the database does not answer, the last ones known.
   */
  async #snapshot(): Promise<Snapshot> {
    const schema = this.traits["schema"];
    const now = this.#now;
    if (now && now.revision === schema.revision() && Date.now() - now.at < this.refreshMs) {
      return now;
    }
    this.#loading ??= this.#load().finally(() => this.#loading = undefined);
    try {
      return await this.#loading;
    } catch (e) {
      if (!now) throw e;
      console.error("[ZenithGraphQL] reading the classes failed; serving the last ones:", e);
      return now;
    }
  }

  async #load(): Promise<Snapshot> {
    const schema = this.traits["schema"];
    const revision = schema.revision();
    const at = Date.now();
    const classes: Snapshot["classes"] = new Map();
    for (const s of await schema.readSchemas()) {
      if (!isReservedClass(s.className)) classes.set(s.className, s);
    }
    const hidden = new Map([...classes].map(([c, def]) => [c, mayBeMissing(def)]));
    const print = JSON.stringify(
      [...classes.values()].map((c) => [
        c.className,
        Object.entries(c.fields ?? {}).map((
          [f, d],
        ) => [f, d.type, d.targetClass, d.required === true])
          .sort(([a], [b]) => (a! < b! ? -1 : 1)),
        [...hidden.get(c.className)!].sort(),
      ]).sort(([a], [b]) => (a < b ? -1 : 1)),
    );
    const old = this.#now;
    if (old?.print === print) return this.#now = { ...old, at, revision, classes };
    this.#built.clear();
    const { names, left } = classNames(classes.keys());
    for (const why of left) {
      if (this.#warned.has(why)) continue;
      this.#warned.add(why);
      console.warn(`[ZenithGraphQL] left out of the typed schema: ${why}.`);
    }
    return this.#now = {
      at,
      revision,
      print,
      version: (old?.version ?? 0) + 1,
      classes,
      names,
      hidden,
    };
  }

  /** The schema of `ctx`: every class for the master key; for the others, the ones REST lets them use. */
  async for(ctx: any): Promise<CallerSchema> {
    const g = await import("graphql");
    const now = await this.#snapshot();
    const caller = callerOf(ctx);
    const { master } = caller;
    const may = (op: "read" | "create" | "write" | "delete", className: string) =>
      !missingKeyScope(ctx ?? {}, dataScope(op, className));
    const sees = ({ className, clp }: { className: string; clp?: Doc }): boolean => {
      if (master) return true;
      // Its own profile and installation; an anonymous caller only signs in, and that needs the type.
      if (className === "_User") return !!caller.user || caller.anonymous === true;
      if (className === "_Installation") return !!caller.user;
      if (isServerClass(className)) return false;
      const can = (op: "find" | "get" | "count" | "create" | "update" | "delete") =>
        clpAllows(clp, op, caller);
      return (may("read", className) && (can("find") || can("get") || can("count"))) ||
        (may("create", className) && can("create")) ||
        (may("write", className) && can("update")) ||
        (may("delete", className) && can("delete"));
    };
    const visible = [...now.classes.values()].filter((c) => now.names.has(c.className) && sees(c));
    const functions = this.#functions(ctx, master);
    const key = JSON.stringify([
      now.version,
      master ? "*" : visible.map((c) => c.className).sort(),
      functions,
    ]);
    const hit = this.#built.get(key);
    if (hit) {
      // The last used goes to the end: the first one is the one to forget.
      this.#built.delete(key);
      this.#built.set(key, hit);
      return hit;
    }
    const started = performance.now();
    const open = new Set(visible.map((c) => c.className));
    const closed = new Set<string>();
    for (const c of visible) {
      for (const f of Object.values(c.fields ?? {})) {
        const t = f.targetClass;
        if (t && !open.has(t) && now.classes.has(t)) closed.add(t);
      }
    }
    // A class the caller may not use has no fields here, not even for what reads the class map.
    const classes = [
      ...visible,
      ...[...closed].map((className) => ({ className, fields: {}, closed: true as const })),
    ];
    const made: CallerSchema = {
      schema: buildParseSchema(g, {
        classes,
        names: now.names,
        functions,
        protectedFields: master && !ctx?.readOnly ? undefined : now.hidden,
      }),
      classes: new Map(
        classes.filter((c) => now.names.has(c.className)).map((c) => [c.className, c]),
      ),
    };
    this.stats.builds++;
    this.stats.lastMs = performance.now() - started;
    this.#built.set(key, made);
    if (this.#built.size > MAX_SCHEMAS) this.#built.delete(this.#built.keys().next().value!);
    return made;
  }

  /** The Cloud Code functions `ctx` may call, as `POST /functions/:name` decides it. */
  #functions(ctx: any, master: boolean): string[] {
    const cloud = this.traits["cloud"];
    const names: string[] = cloud?.listFunctions?.() ?? [];
    return names.filter((name) =>
      isGraphQLName(name) &&
      (master ||
        !denied(functionAccess(cloud.entry?.(name)?.validator), ctx ?? {}, functionScope(name)))
    ).sort();
  }
}

// ─── Documents ───────────────────────────────────────────────────────────────

/** The names of the root fields `op` selects, one per field, with fragments expanded. */
export function rootFields(doc: DocumentNode, op: OperationDefinitionNode): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const walk = (set: OperationDefinitionNode["selectionSet"]) => {
    for (const s of set.selections) {
      if (s.kind === "Field") out.push(s.name.value);
      else if (s.kind === "InlineFragment") walk(s.selectionSet);
      else if (seen.has(s.name.value)) out.push("..."); // spread twice: more than one, whatever it holds
      else {
        seen.add(s.name.value);
        const f = doc.definitions.find((d) =>
          d.kind === "FragmentDefinition" && d.name.value === s.name.value
        );
        if (f?.kind === "FragmentDefinition") walk(f.selectionSet);
      }
    }
  };
  walk(op.selectionSet);
  return out;
}

/** Whether `op` is one sign-in mutation and nothing else: all that a caller without a session may send. */
export const onlySignsIn = (op: OperationDefinitionNode, roots: string[]): boolean =>
  op.operation === "mutation" && roots.length === 1 && SIGN_IN_MUTATIONS.has(roots[0]);

// ─── Requests ────────────────────────────────────────────────────────────────

/** Set on the context of the internal `GET /graphql` that a new session makes: receives its context past the gates. */
export const ENTERED: unique symbol = Symbol("zenith.graphql.entered");

/** Headers of the GraphQL request that say nothing about the one to a REST route. */
const OWN_HEADERS = [
  "content-length",
  "content-type",
  "content-encoding",
  "transfer-encoding",
  // One id for several writes would turn the second into a duplicate.
  "x-parse-request-id",
];

function routeRequest(
  req: Request,
  method: string,
  path: string,
  body?: BodyInit,
  type?: string,
): Request {
  const headers = new Headers(req.headers);
  for (const h of OWN_HEADERS) headers.delete(h);
  if (body !== undefined && type) headers.set("content-type", type);
  const sub = new Request(new URL(path, req.url), {
    method,
    headers,
    body,
    signal: req.signal,
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  } as RequestInit);
  // What the server put on the request (`__socketAddr`), as body-limit.ts does.
  for (const key of Object.keys(req)) {
    (sub as unknown as Doc)[key] = (req as unknown as Doc)[key];
  }
  return sub;
}

/** Sends requests to the REST routes as the caller of `req`: their access, gates, limits and handlers run. */
export function routeSender(server: GraphQLServer | undefined, req: Request | undefined, ctx: any) {
  return async (method: string, path: string, body?: BodyInit, type?: string) => {
    if (!server || !req) {
      throw ZenithErrors.internal("this operation needs the HTTP server");
    }
    if (
      req.headers.get(MODE_HEADER)?.toLowerCase() === "cookie" && /^\/(users|login)$/.test(path)
    ) {
      throw ZenithErrors.forbidden(
        "A cookie session starts with POST /login or POST /users, not through /graphql.",
      );
    }
    return await server.dispatch(routeRequest(req, method, path, body, type), ctx);
  };
}

/**
 * The context of the user whose session has just been created, or null when `/graphql` would not serve them: the
 * session is resolved as in any request, and an empty query passes the route's access and its gates.
 */
export async function enterAs(
  server: GraphQLServer | undefined,
  req: Request | undefined,
  ctx: any,
  sessionToken: string,
): Promise<any> {
  if (!server || !req) return null;
  const sub = routeRequest(req, "GET", "/graphql?query=%7Bhealth%7D");
  sub.headers.delete("authorization");
  sub.headers.set("X-Parse-Session-Token", sessionToken);
  sub.headers.set("Zen-Session-Token", sessionToken);
  // Only what the request says of itself: nothing of who sent it, the master key included.
  const base = Object.fromEntries(
    ["appId", "clientIp", "clientIpSource", "clientVersion", "installationId", "workspaceId"]
      .concat(["requestedTenantId", "apiKey"]).map((k) => [k, ctx?.[k]]),
  );
  const own = await server.authenticate(sub, { ...base, sessionToken });
  if (!own?.auth?.userId) return null;
  let entered: any = null;
  try {
    const res = await server.dispatch(sub, { ...own, [ENTERED]: (c: any) => entered = c });
    await res.body?.cancel();
    return res.ok ? entered : null;
  } catch (e) {
    if (e instanceof ZenithError && e.httpStatus < 500) return null;
    throw e;
  }
}

/**
 * The body of a GraphQL request: JSON, or a multipart form with files (graphql-multipart-request-spec: `operations`,
 * `map` and the files). The files are held in memory: at most `uploadBytes` for the whole form, or the ordinary limit
 * of a body. Throws on a body that is neither.
 */
export async function readGraphQLBody(
  req: Request,
  maxBodyBytes: number,
  uploadBytes: number,
): Promise<Doc> {
  const multipart = /^multipart\/form-data\b/i.test(req.headers.get("content-type") ?? "");
  const limit = multipart
    ? Math.max(maxBodyBytes, Math.min(uploadBytes + maxBodyBytes, MAX_BASE64_UPLOAD_BYTES))
    : maxBodyBytes;
  const bounded = await withBodyLimit(req, limit);
  if (!multipart) return await bounded.json();
  const form = await bounded.formData();
  const text = (name: string) => {
    const v = form.get(name);
    if (typeof v !== "string") throw new TypeError(`The form needs ${name}.`);
    return JSON.parse(v);
  };
  const body = text("operations");
  for (const [name, paths] of Object.entries(text("map") ?? {})) {
    const file = form.get(name);
    if (!(file instanceof File) || !Array.isArray(paths)) {
      throw new TypeError("Each entry of map names a file of the form and its paths.");
    }
    for (const path of paths) {
      const keys = String(path).split(".");
      const last = keys.pop()!;
      let at: any = keys[0] === "variables" ? body : undefined;
      for (const k of keys) {
        at = at && typeof at === "object" && Object.hasOwn(at, k) ? at[k] : undefined;
      }
      if (!at || typeof at !== "object" || !Object.hasOwn(at, last) || at[last] !== null) {
        throw new TypeError("Each path of map names a null inside variables.");
      }
      at[last] = file;
    }
  }
  return body;
}
