/**
 * In-memory db with the calls of the common `db` layer that the outbox, the queue, webhooks and hooks
 * use: find/findOne/read/create/update/updateIf/upsert/delete/count, with top-level filters: equality (a missing field
 * equals null, as in MongoDB), `$gt`, `$gte`, `$lt`, `$lte`, `$ne`, `$in` and `$nin`; `find` takes `order`, `skip` and `limit`. Shared by the unit tests.
 */
export function fakeDb() {
  const rows: Record<string, Record<string, any>[]> = {};
  let seq = 0;
  const eq = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);
  // Like Mongo, a scalar matches an array field that contains it.
  const op = (x: unknown, v: Record<string, any>) =>
    Object.entries(v).every(([o, w]) =>
      o === "$gte"
        ? x !== undefined && x !== null && (x as any) >= w
        : o === "$lte"
        ? x !== undefined && x !== null && (x as any) <= w
        : o === "$lt"
        ? x !== undefined && x !== null && (x as any) < w
        : o === "$gt"
        ? x !== undefined && x !== null && (x as any) > w
        : o === "$ne"
        ? !eq(x, w)
        : o === "$in"
        ? (w as unknown[]).some((y) => Array.isArray(x) ? x.includes(y) : eq(x, y))
        : o === "$nin"
        ? !(w as unknown[]).some((y) => Array.isArray(x) ? x.includes(y) : eq(x, y))
        : false
    );
  const isOp = (v: unknown) =>
    !!v && typeof v === "object" && !Array.isArray(v) &&
    Object.keys(v).some((k) => k.startsWith("$"));
  // Dotted paths, through arrays as MongoDB does; a literal key with that name wins.
  const get = (r: any, path: string): any => {
    if (path in r) return r[path];
    let xs: any[] = [r];
    let many = false;
    for (const k of path.split(".")) {
      xs = xs.flatMap((x) => {
        if (Array.isArray(x)) many = true;
        return Array.isArray(x) ? x.map((y) => y?.[k]) : [x?.[k]];
      });
    }
    return many ? xs : xs[0];
  };
  const match = (r: Record<string, any>, where: Record<string, unknown>): boolean =>
    Object.entries(where).every(([k, v]) => {
      if (k === "$or") return (v as Record<string, unknown>[]).some((w) => match(r, w));
      if (k === "$and") return (v as Record<string, unknown>[]).every((w) => match(r, w));
      const x = get(r, k);
      if (isOp(v)) return op(x, v as Record<string, any>);
      return Array.isArray(x) && !Array.isArray(v) ? x.includes(v) : eq(x, v);
    });
  const table = (c: string) => (rows[c] ??= []);
  // Parse's Increment and Add, as the db layer applies them.
  const apply = (r: Record<string, any>, data: Record<string, any>) => {
    for (const [k, v] of Object.entries(structuredClone(data))) {
      r[k] = v && typeof v === "object" && (v as any).__op === "Increment"
        ? (r[k] ?? 0) + (v as any).amount
        : v && typeof v === "object" && (v as any).__op === "Add"
        ? [...(r[k] ?? []), ...(v as any).objects]
        : v;
    }
  };
  const db = {
    rows,
    find: async (
      c: string,
      where: Record<string, unknown> = {},
      opts: { order?: string; skip?: number; limit?: number } = {},
    ) => {
      const found = table(c).filter((r) => match(r, where));
      const keys = (opts.order ?? "").split(",").filter(Boolean);
      found.sort((a, b) => {
        for (const k of keys) {
          const f = k.replace(/^-/, "");
          const x = a[f] ?? "", y = b[f] ?? "";
          if (x !== y) return (x < y ? -1 : 1) * (k.startsWith("-") ? -1 : 1);
        }
        return 0;
      });
      const skip = opts.skip ?? 0;
      return structuredClone(found.slice(skip, opts.limit ? skip + opts.limit : undefined));
    },
    count: async (c: string, where: Record<string, unknown> = {}) =>
      table(c).filter((r) => match(r, where)).length,
    findOne: async (c: string, where: Record<string, unknown> = {}) =>
      structuredClone(table(c).find((r) => match(r, where)) ?? null),
    read: async (c: string, id: string) =>
      structuredClone(table(c).find((r) => r.objectId === id) ?? null),
    create: async (c: string, data: Record<string, any>) => {
      if (data.objectId && table(c).some((r) => r.objectId === data.objectId)) {
        throw new Error("E11000 duplicate key");
      }
      const row = {
        ...structuredClone(data),
        objectId: data.objectId ?? `o${++seq}`,
        createdAt: new Date(Date.now() + seq).toISOString(),
      };
      table(c).push(row);
      return structuredClone(row);
    },
    update: async (
      c: string,
      where: Record<string, unknown> | string,
      data: Record<string, any>,
    ) => {
      const filter = typeof where === "string" ? { objectId: where } : where;
      const r = table(c).find((x) => match(x, filter));
      if (r) apply(r, data);
      return structuredClone(r);
    },
    updateIf: async (
      c: string,
      id: string,
      cond: Record<string, unknown>,
      data: Record<string, any>,
    ) => {
      const r = table(c).find((x) => x.objectId === id);
      if (!r || !match(r, cond)) return null;
      apply(r, data);
      return structuredClone(r);
    },
    upsert: async (c: string, where: Record<string, unknown>, data: Record<string, any>) => {
      const r = table(c).find((x) => match(x, where));
      if (r) return Object.assign(r, structuredClone(data));
      return await db.create(c, { ...where, ...data });
    },
    supports: (name: string) => typeof (db as Record<string, unknown>)[name] === "function",
    deleteIf: async (c: string, id: string, cond: Record<string, unknown>) => {
      const before = table(c).length;
      rows[c] = table(c).filter((r) => r.objectId !== id || !match(r, cond));
      return rows[c].length < before;
    },
    // By id or by filter, as the db layer's delete(class, {objectId} | where).
    delete: async (c: string, where: Record<string, unknown> | string) => {
      const filter = typeof where === "string" ? { objectId: where } : where;
      rows[c] = table(c).filter((r) => !match(r, filter));
    },
  };
  return db;
}
