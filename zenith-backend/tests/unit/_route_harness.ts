/**
 * Routes of a trait through the real router (declared access and scope included), on an in-memory db with
 * equality filters on dotted paths (`user.objectId`), as MongoDB. Shared by the access tests of the business
 * routes opened to users.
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
  const match = (r: Doc, where: Doc) =>
    Object.entries(where).every(([k, v]) => {
      const x = get(r, k);
      return Array.isArray(x) && !Array.isArray(v) ? x.includes(v) : (x ?? null) === (v ?? null);
    });
  const ids = (c: string, f: Doc | string) =>
    typeof f === "string" ? [f] : t(c).filter((r) => match(r, f)).map((r) => r.objectId);
  return {
    rows,
    find: async (c: string, where: Doc = {}) =>
      structuredClone(t(c).filter((r) => match(r, where))),
    findOne: async (c: string, where: Doc = {}) =>
      structuredClone(t(c).find((r) => match(r, where)) ?? null),
    read: async (c: string, id: string) =>
      structuredClone(t(c).find((r) => r.objectId === id) ?? null),
    create: async (c: string, data: Doc) => {
      const row = {
        createdAt: new Date(Date.now() + seq).toISOString(),
        ...structuredClone(data),
        objectId: `${c[0]}${++seq}`,
      };
      t(c).push(row);
      return structuredClone(row);
    },
    update: async (c: string, f: Doc | string, data: Doc) => {
      const [id] = ids(c, f);
      const r = t(c).find((x) => x.objectId === id);
      if (r) Object.assign(r, structuredClone(data));
      return structuredClone(r ?? null);
    },
    delete: async (c: string, f: Doc | string) => {
      const gone = new Set(ids(c, f));
      rows[c] = t(c).filter((r) => !gone.has(r.objectId));
    },
  };
}

/** A router with `routes` mounted, and `call(ctx, method, path, body?)` that returns status and JSON body. */
export function routerFor(routes: any[]) {
  const router = new ZenithRouter();
  for (const r of routes) router.on(r.method, r.path, r.handler, r.access ?? "master", r.scope);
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
