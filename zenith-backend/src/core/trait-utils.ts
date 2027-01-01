/**
 * @module @zenith/core/trait-utils
 *
 * Utilidades compartidas para todos los Traits de Zenith.
 * Fuente de verdad única — elimina duplicación entre traits.
 *
 * Principio: Ningún Trait debe re-implementar parseo de URLs,
 * serialización de respuestas ni lógica de paginación.
 */

import { sha256Hex } from "./crypto.ts";
import { ZenithError, ZenithErrorCode } from "./errors.ts";

// ─── Respuestas HTTP estandarizadas (Parse Server compat) ─────────────────────

// ─── Wire format ──────────────────────────────────────────────────────────────

const ACL_PERMS: Record<string, "read" | "write"> = {
  r: "read",
  w: "write",
  read: "read",
  write: "write",
};

/**
 * An ACL as Parse sends it (`{"*": {"read": true}}`) from the stored shape (`{"*": {"r": true}}`). Anything that
 * is not an ACL of either shape is returned unchanged, so a Cloud Code result with its own `ACL` field survives.
 */
export function wireAcl(acl: unknown): unknown {
  if (!acl || typeof acl !== "object" || Array.isArray(acl)) return acl;
  const out: Record<string, Record<string, boolean>> = {};
  for (const [who, perm] of Object.entries(acl)) {
    if (!perm || typeof perm !== "object" || Array.isArray(perm)) return acl;
    const e: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(perm)) {
      if (!Object.hasOwn(ACL_PERMS, k) || typeof v !== "boolean") return acl;
      if (v) e[ACL_PERMS[k]] = true;
    }
    out[who] = e;
  }
  return out;
}

/** `JSON.stringify` replacer that writes every `ACL` field in the Parse shape. */
export function wireReplacer(key: string, value: unknown): unknown {
  return key === "ACL" ? wireAcl(value) : value;
}

/** A body as the client reads it: JSON, with ACLs in the Parse shape. */
export const wireJson = (body: unknown): string => JSON.stringify(body, wireReplacer);

/** 200/201/204 con JSON body */
export function jsonRes(body: unknown, status = 200): Response {
  return new Response(wireJson(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Whether the client hung up before sending its whole body: not a failure of the server. */
export const isClientGone = (e: unknown): boolean =>
  e instanceof Deno.errors.BadResource && /read (request )?body/.test(e.message);

/**
 * An error as a Parse-style response. An error the code meant for the client (a ZenithError, or any error with a
 * numeric `httpStatus`) goes back with its code, its message and the fields it adds (`extra`). Anything else is logged and answered with a generic
 * 500: before, the message of any failure (a driver error, a host, a stack detail) reached the client.
 */
export function errRes(err: any): Response {
  if (isClientGone(err)) return new Response(null, { status: 499 }); // nobody reads it; 499 is nginx's code for this
  if (typeof err?.httpStatus === "number") {
    return new Response(
      JSON.stringify({
        ...err.extra,
        code: err.code ?? 1,
        error: err.message ?? "Internal Server Error",
      }),
      { status: err.httpStatus, headers: { "content-type": "application/json" } },
    );
  }
  console.error("[Zenith] request failed:", err);
  return new Response(
    JSON.stringify({ code: 1, error: "Internal server error." }),
    { status: 500, headers: { "content-type": "application/json" } },
  );
}

/** Whether the database refused a write because its id, or a value of a unique index, is taken. */
export const isDuplicate = (e: unknown): boolean =>
  (e as { code?: unknown })?.code === 11000 ||
  /\bE11000\b/.test(String((e as Error)?.message ?? ""));

/**
 * Creates the one `cls` row there is for `key`, whose id comes from it: of two requests at once the database refuses
 * the second, which gets the row of the first. Rows from before keep their own id, so look for one first. It needs no
 * unique index, that a project with duplicates could not build.
 */
export async function createOnce(
  db: any,
  cls: string,
  key: unknown[],
  doc: Record<string, any>,
): Promise<{ row: any; created: boolean }> {
  const objectId = (await sha256Hex(JSON.stringify(key))).slice(0, 24);
  try {
    return { row: await db.create(cls, { ...doc, objectId }), created: true };
  } catch (e) {
    const row = isDuplicate(e) && await db.read(cls, objectId);
    if (!row) throw e;
    return { row, created: false };
  }
}

/** The request's body as a JSON object; anything else is Parse's 107 (400), not a 500. */
export async function jsonObject(req: Request): Promise<Record<string, any>> {
  let body: unknown;
  try {
    body = await req.json();
  } catch (e) {
    if (typeof (e as { httpStatus?: unknown })?.httpStatus === "number") throw e; // the body limit's 413
    throw new ZenithError(ZenithErrorCode.INVALID_JSON, "The body must be JSON.", 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ZenithError(ZenithErrorCode.INVALID_JSON, "The body must be a JSON object.", 400);
  }
  return body as Record<string, any>;
}

/** 204 No Content (para DELETE) */
export const NO_CONTENT = new Response(null, { status: 204 });

// ─── URL / Path ───────────────────────────────────────────────────────────────

/** Extrae path params de una URL usando URLPattern */
export function pathParams(pattern: string, url: string): Record<string, string> | null {
  const m = new URLPattern({ pathname: pattern }).exec(url);
  return m ? (m.pathname.groups as Record<string, string>) : null;
}

/** Parsea querystring; el param `where` se deserializa como JSON */
export function queryParams(url: URL): Record<string, any> {
  const q: Record<string, any> = {};
  url.searchParams.forEach((v, k) => {
    try {
      q[k] = k === "where" ? JSON.parse(v) : v;
    } catch {
      q[k] = v;
    }
  });
  return q;
}

// ─── Paginación ───────────────────────────────────────────────────────────────

export interface PageOpts {
  limit: number;
  skip: number;
  order?: string;
  count: boolean;
}

export function parsePage(q: Record<string, any>): PageOpts {
  return {
    limit: Math.max(Math.min(parseInt(q.limit ?? "100", 10), 1000), 0),
    skip: Math.max(parseInt(q.skip ?? "0", 10), 0),
    order: q.order,
    count: q.count === "1",
  };
}

/**
 * One page of `cls` and how many rows match, both answered by the database: only the page is read. `objectId` breaks
 * ties, so the pages of one list never repeat or lose a row.
 */
export async function findPage(
  db: any,
  cls: string,
  where: Record<string, unknown>,
  order: string,
  { limit, skip }: { limit: number; skip: number },
): Promise<{ results: any[]; total: number }> {
  const n = Number.isFinite(limit) ? limit : 100;
  const from = Number.isFinite(skip) && skip > 0 ? skip : 0;
  const [results, total] = await Promise.all([
    n > 0 ? db.find(cls, where, { order: `${order},objectId`, limit: n, skip: from }) : [],
    db.count(cls, where),
  ]);
  return { results, total };
}

// ─── Filter Engine Avanzado ───────────────────────────────────────────────────
// Operadores soportados: eq, neq, gt, gte, lt, lte, in, notIn, like, ilike,
//                        is (null check), startsWith, endsWith

type FilterOp =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "in"
  | "notIn"
  | "like"
  | "ilike"
  | "is"
  | "isNot"
  | "startsWith"
  | "endsWith";

export interface FilterCondition {
  field: string;
  op: FilterOp;
  value: unknown;
}

export interface FilterGroup {
  and?: Array<FilterCondition | FilterGroup>;
  or?: Array<FilterCondition | FilterGroup>;
}

/**
 * Evalúa un FilterGroup contra un objeto de datos en memoria.
 * Para DBs reales, convertir a la query nativa del adaptador.
 */
export function applyFilter(
  item: Record<string, any>,
  filter: FilterGroup | FilterCondition,
): boolean {
  if ("and" in filter && filter.and) return filter.and.every((f) => applyFilter(item, f));
  if ("or" in filter && filter.or) return filter.or.some((f) => applyFilter(item, f));
  const { field, op, value } = filter as FilterCondition;
  const v = item[field];
  switch (op) {
    case "eq":
      return v === value;
    case "neq":
      return v !== value;
    case "gt":
      return v > (value as any);
    case "gte":
      return v >= (value as any);
    case "lt":
      return v < (value as any);
    case "lte":
      return v <= (value as any);
    case "in":
      return Array.isArray(value) && value.includes(v);
    case "notIn":
      return Array.isArray(value) && !value.includes(v);
    case "like":
      return typeof v === "string" && typeof value === "string" && v.includes(value);
    case "ilike":
      return typeof v === "string" && typeof value === "string" &&
        v.toLowerCase().includes((value as string).toLowerCase());
    case "is":
      return v === null || v === undefined;
    case "isNot":
      return v !== null && v !== undefined;
    case "startsWith":
      return typeof v === "string" && v.startsWith(value as string);
    case "endsWith":
      return typeof v === "string" && v.endsWith(value as string);
    default:
      return true;
  }
}

/**
 * Parsea el querystring `filter` (JSON) en un FilterGroup.
 * Ejemplo: filter={"and":[{"field":"stage","op":"eq","value":"won"}]}
 */
export function parseFilterParam(raw?: string): FilterGroup | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as FilterGroup;
  } catch {
    return null;
  }
}

// ─── Ordenamiento ─────────────────────────────────────────────────────────────

/** Ordena un array según el param `order` (ej. "-createdAt" desc, "name" asc) */
export function sortResults(results: any[], order?: string): any[] {
  if (!order) return results;
  const key = order.replace(/^-/, "");
  const desc = order.startsWith("-");
  return [...results].sort((a, b) => {
    const av = a[key], bv = b[key];
    if (av === bv) return 0;
    return desc ? (av < bv ? 1 : -1) : (av < bv ? -1 : 1);
  });
}

// ─── Parse Pointer ─────────────────────────────────────────────────────────────

/** Construye un Parse Pointer estándar */
export function ptr(className: string, objectId: string): Record<string, string> {
  return { __type: "Pointer", className, objectId };
}

/** Construye un puntero polimórfico Target (para Note/Task/Attachment) */
export function targetPtr(className: string, objectId: string) {
  return { targetClassName: className, target: ptr(className, objectId) };
}

// ─── Audit helper ─────────────────────────────────────────────────────────────

/** Fire-and-forget: escribe en ERP_Audit (ScyllaDB) sin bloquear la respuesta */
export function fireAudit(
  db: any,
  action: string,
  refClass: string,
  refId: string,
  user: any,
  prev?: unknown,
  next?: unknown,
): void {
  db.create("ERP_Audit", {
    action,
    referenceClass: refClass,
    referenceId: refId,
    user: user ? ptr("_User", user.objectId) : null,
    timestamp: new Date().toISOString(),
    previous_state: prev ?? null,
    new_state: next ?? null,
  }).catch(() => {/* silent - audit never breaks the main flow */});
}

// ─── Now helper ───────────────────────────────────────────────────────────────
export const now = (): string => new Date().toISOString();

// ─── Trait classes ────────────────────────────────────────────────────────────

/** `["userId,-createdAt"]` as `{ userId_createdAt: { userId: 1, createdAt: -1 } }`. */
const indexesOf = (specs: string[]): Record<string, Record<string, 1 | -1>> =>
  Object.fromEntries(specs.map((spec) => [
    spec.replaceAll("-", "").replaceAll(/[.,]/g, "_"),
    Object.fromEntries(
      spec.split(",").map((f) => [f.replace(/^-/, ""), f.startsWith("-") ? -1 : 1]),
    ),
  ]));

/**
 * Registers the classes a trait keeps its data in with the schema capability (`defineTraitSchema`,
 * traits/schema/schema.trait.ts): they appear in `/schemas` as `trait:<trait>` and are closed through `/classes`
 * unless their options open them. `classes` maps each class to its fields, or to `{ fields, options }`. A trait built
 * alone (a unit test without the schema capability) registers nothing. A class another trait, Cloud Code or a plugin
 * already defines throws, which stops the boot.
 *
 * `indexes` lists, per class, what the trait asks of it, written as an `order`: `"userId,-createdAt"` is an index on
 * `userId` and then `createdAt`, newest first. They are created in the background once the server is up.
 */
export function defineTraitClasses(
  deps: { traits?: Record<string, any> },
  trait: string,
  classes: Record<string, Record<string, any>>,
  indexes: Record<string, string[]> = {},
): void {
  const schema = deps.traits?.["schema"];
  if (typeof schema?.defineTraitSchema !== "function") return;
  for (const [className, def] of Object.entries(classes)) {
    // `{ fields, options }`, unless "fields" is just a field of the class (it then has a `type`).
    const wrapped = typeof def?.fields === "object" && def.fields !== null &&
      typeof def.fields.type !== "string";
    // `name: "String"` is short for `{ type: "String" }`, what /schemas and GraphQL read.
    const fields = Object.fromEntries(
      Object.entries<any>(wrapped ? def.fields : def)
        .map(([name, f]) => [name, typeof f === "string" ? { type: f } : f]),
    );
    schema.defineTraitSchema(
      trait,
      className,
      fields,
      {
        ...(wrapped ? def.options : {}),
        ...(indexes[className] ? { indexes: indexesOf(indexes[className]) } : {}),
      },
    );
  }
}

/** The mount prefix a trusted front sends (`X-Forwarded-Prefix`); only a plain path prefix is accepted. */
export function mountPrefix(req: Request): string {
  const prefix = req.headers.get("x-forwarded-prefix") ?? "";
  return /^(\/[A-Za-z0-9._~-]+)+$/.test(prefix) ? prefix : "";
}
