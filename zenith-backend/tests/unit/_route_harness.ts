/**
 * Routes of a trait through the real router (declared access and scope included), on an in-memory db with
 * equality filters on dotted paths (`user.objectId`), `$or`/`$and` and comparison operators, as MongoDB.
 * Shared by the access tests of the business routes opened to users.
 */
import { ZenithRouter } from "../../src/core/router.ts";
import type { ZenithRequestContext } from "../../src/core/types.ts";

type Doc = Record<string, any>;

export function memDb() {
  const rows: Record<string, Doc[]> = {};
  let seq = 0;
  const t = (c: string) => (rows[c] ??= []);
  const get = (o: Doc, path: string) =>
    path.split(".").reduce<any>((x, k) => (x == null ? undefined : x[k]), o);
  const isOps = (v: unknown) =>
    !!v && typeof v === "object" && !Array.isArray(v) &&
    Object.keys(v).length > 0 && Object.keys(v).every((k) => k.startsWith("$"));
  const eq = (x: unknown, v: unknown) =>
    Array.isArray(x) && !Array.isArray(v)
      ? x.includes(v)
      // MongoDB compares whole documents by value, in the order of their fields.
      : x && v && typeof x === "object" && typeof v === "object"
      ? JSON.stringify(x) === JSON.stringify(v)
      : (x ?? null) === (v ?? null);
  const ops = (x: any, o: Doc) =>
    Object.entries(o).every(([op, v]) => {
      switch (op) {
        case "$in":
          return (v as unknown[]).some((y) => eq(x, y));
        case "$nin":
          return !(v as unknown[]).some((y) => eq(x, y));
        case "$ne":
          return !eq(x, v);
        case "$regex":
          return [x].flat().some((y) => typeof y === "string" && new RegExp(v as string).test(y));
        case "$exists":
          return (x !== undefined) === v;
        case "$gt":
          return x > (v as any);
        case "$gte":
          return x >= (v as any);
        case "$lt":
          return x < (v as any);
        case "$lte":
          return x <= (v as any);
        default:
          throw new Error(`memDb: unsupported operator ${op}`);
      }
    });
  // Equality on dotted paths, plus $or/$and and the comparison operators the business routes send.
  const match = (r: Doc, where: Doc): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === "$or") return (v as Doc[]).some((w) => match(r, w));
      if (k === "$and") return (v as Doc[]).every((w) => match(r, w));
      const x = get(r, k);
      return isOps(v) ? ops(x, v as Doc) : eq(x, v);
    });
  const sorted = (list: Doc[], order?: string) => {
    if (!order) return list;
    const keys = order.split(",").map((f) => [f.replace(/^-/, ""), f.startsWith("-") ? -1 : 1]);
    return [...list].sort((a, b) => {
      for (const [k, d] of keys as [string, number][]) {
        const x = get(a, k), y = get(b, k);
        if (x !== y) return (x < y ? -1 : 1) * d;
      }
      return 0;
    });
  };
  const write = (r: Doc, data: Doc) => {
    for (const [k, v] of Object.entries(structuredClone(data))) {
      if (v && typeof v === "object" && (v as Doc).__op === "Delete") delete r[k];
      else if (v && typeof v === "object" && (v as Doc).__op === "Increment") {
        r[k] = (r[k] ?? 0) + (v as Doc).amount;
      } else r[k] = v;
    }
  };
  const ids = (c: string, f: Doc | string) =>
    typeof f === "string" ? [f] : t(c).filter((r) => match(r, f)).map((r) => r.objectId);
  return {
    rows,
    find: async (
      c: string,
      where: Doc = {},
      opts: { limit?: number; skip?: number; order?: string } = {},
    ) => {
      const all = sorted(t(c).filter((r) => match(r, where)), opts.order);
      const skip = opts.skip ?? 0;
      return structuredClone(all.slice(skip, opts.limit ? skip + opts.limit : undefined));
    },
    count: async (c: string, where: Doc = {}) => t(c).filter((r) => match(r, where)).length,
    findOne: async (c: string, where: Doc = {}) =>
      structuredClone(t(c).find((r) => match(r, where)) ?? null),
    read: async (c: string, id: string) =>
      structuredClone(t(c).find((r) => r.objectId === id) ?? null),
    create: async (c: string, data: Doc) => {
      if (data.objectId && t(c).some((r) => r.objectId === data.objectId)) {
        throw new Error("E11000 duplicate key");
      }
      const row = {
        createdAt: new Date(Date.now() + seq).toISOString(),
        ...structuredClone(data),
        objectId: data.objectId ?? `${c[0]}${++seq}`,
      };
      t(c).push(row);
      return structuredClone(row);
    },
    update: async (c: string, f: Doc | string, data: Doc) => {
      const [id] = ids(c, f);
      const r = t(c).find((x) => x.objectId === id);
      if (r) write(r, data);
      return structuredClone(r ?? null);
    },
    updateIf: async (c: string, id: string, cond: Doc, data: Doc) => {
      const r = t(c).find((x) => x.objectId === id);
      if (!r || !match(r, cond)) return null;
      write(r, data);
      return structuredClone(r);
    },
    delete: async (c: string, f: Doc | string) => {
      const gone = new Set(ids(c, f));
      rows[c] = t(c).filter((r) => !gone.has(r.objectId));
    },
    /** Updates the first match, or creates it with the fields of `where` (its objectId included). */
    upsert: async (c: string, where: Doc, data: Doc) => {
      const r = t(c).find((x) => match(x, where));
      if (r) Object.assign(r, structuredClone(data));
      else t(c).push({ ...structuredClone(where), ...structuredClone(data) });
      return structuredClone(r ?? { ...where, ...data });
    },
  };
}

/** A router with `routes` mounted, and `call(ctx, method, path, body?)` that returns status and JSON body. */
export function routerFor(routes: any[]) {
  const router = new ZenithRouter();
  for (const r of routes) {
    router.on(r.method, r.path, r.handler, r.access ?? "master", r.scope, undefined, undefined, {
      ...(r.readOnly !== undefined ? { readOnly: r.readOnly } : {}),
    });
  }
  const dispatch = router.dispatch();
  return async (ctx: ZenithRequestContext, method: string, path: string, body?: unknown) => {
    const res = await dispatch(
      new Request(`http://x${path}`, {
        method,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      ctx,
    );
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
}

export const user = (id: string, roles: string[] = []): ZenithRequestContext => ({
  appId: "a",
  auth: { userId: id, roles },
});
export const master: ZenithRequestContext = { appId: "a", masterKey: true };
/** Read-only master access: a `readonly` token or `readOnlyMasterKey` (security/read-only.ts). */
export const readOnly: ZenithRequestContext = { appId: "a", masterKey: true, readOnly: true };
export const anon: ZenithRequestContext = { appId: "a" };
export const keyOnly: ZenithRequestContext = {
  appId: "a",
  apiKey: {
    id: "K",
    prefix: "sk",
    env: "live",
    appId: "a",
    name: "k",
    scopes: ["data:read", "data:write"],
    rateLimit: { requestsPerMinute: 0 },
  },
};
