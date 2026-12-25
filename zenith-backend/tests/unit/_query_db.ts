/**
 * In-memory db that evaluates the subset of MongoDB filters the CRUD produces (`$or`, `$and`, `$nor`, `$in`,
 * `$nin`, `$exists`, `$eq`, `$ne`, `$regex` with `$options`, dotted paths such as `ACL.u1.r`), with limit and skip.
 * Shared by the tests of the routes that read through the CRUD (search, csv, graphql). An unexpected operator
 * throws, so a test cannot pass by ignoring a condition.
 */
type Doc = Record<string, any>;

const get = (o: Doc, path: string): unknown =>
  path.split(".").reduce<any>((x, k) => (x == null ? undefined : x[k]), o);

function cond(v: unknown, c: unknown): boolean {
  if (
    !c || typeof c !== "object" || Array.isArray(c) || !Object.keys(c).some((k) => k[0] === "$")
  ) {
    return Array.isArray(v) && !Array.isArray(c)
      ? v.includes(c)
      : JSON.stringify(v ?? null) === JSON.stringify(c ?? null);
  }
  const ops = c as Doc;
  return Object.entries(ops).every(([op, x]) => {
    switch (op) {
      case "$in":
        return (x as unknown[]).some((y) => Array.isArray(v) ? v.includes(y) : v === y);
      case "$nin":
        return !(x as unknown[]).some((y) => Array.isArray(v) ? v.includes(y) : v === y);
      case "$all": // pointers only, as the pointer permissions of a CLP ask
        return (x as Doc[]).every((y) =>
          Array.isArray(v) &&
          v.some((z) => z?.className === y.className && z?.objectId === y.objectId)
        );
      case "$exists":
        return (v !== undefined) === x;
      case "$eq":
        return v === x;
      case "$ne":
        return v !== x;
      case "$regex":
        return typeof v === "string" && new RegExp(x as string, ops.$options ?? "").test(v);
      case "$options":
        return true;
      default:
        throw new Error(`query db: unexpected operator ${op}`);
    }
  });
}

export function matches(o: Doc, where: Doc): boolean {
  return Object.entries(where).every(([k, c]) => {
    if (k === "$or") return (c as Doc[]).some((w) => matches(o, w));
    if (k === "$and") return (c as Doc[]).every((w) => matches(o, w));
    if (k === "$nor") return !(c as Doc[]).some((w) => matches(o, w));
    if (k.startsWith("$")) throw new Error(`query db: unexpected operator ${k}`);
    return cond(get(o, k), c);
  });
}

export function queryDb(seed: Record<string, Doc[]> = {}) {
  const rows: Record<string, Doc[]> = structuredClone(seed);
  let seq = 0;
  const t = (c: string) => (rows[c] ??= []);
  const seen: Array<{ className: string; where: Doc }> = [];
  const db = {
    rows,
    seen,
    find: async (c: string, where: Doc = {}, opts: { limit?: number; skip?: number } = {}) => {
      seen.push({ className: c, where });
      const all = t(c).filter((r) => matches(r, where));
      const skip = opts.skip ?? 0;
      return structuredClone(
        all.slice(skip, opts.limit === undefined ? undefined : skip + opts.limit),
      );
    },
    findOne: async (c: string, where: Doc = {}) =>
      structuredClone(t(c).find((r) => matches(r, where)) ?? null),
    read: async (c: string, id: string) =>
      structuredClone(t(c).find((r) => r.objectId === id) ?? null),
    insert: async (c: string, data: Doc) => {
      const row = { ...structuredClone(data), objectId: `x${++seq}` };
      t(c).push(row);
      return structuredClone(row);
    },
    create: async (c: string, data: Doc) => {
      const row = {
        createdAt: new Date().toISOString(),
        ...structuredClone(data),
        objectId: typeof data.objectId === "string" ? data.objectId : `x${++seq}`,
      };
      t(c).push(row);
      return structuredClone(row);
    },
    update: async (c: string, f: Doc | string, data: Doc) => {
      const r = t(c).find((x) => typeof f === "string" ? x.objectId === f : matches(x, f));
      if (r) {
        for (const [k, v] of Object.entries(structuredClone(data))) {
          if (v && typeof v === "object" && (v as Doc).__op === "Delete") delete r[k];
          else r[k] = v;
        }
      }
      return structuredClone(r ?? null);
    },
    delete: async (c: string, f: Doc | string) => {
      rows[c] = t(c).filter((x) => !(typeof f === "string" ? x.objectId === f : matches(x, f)));
    },
    listClasses: async () => Object.keys(rows),
  };
  return db;
}

/** A schema trait stand-in: `classes` maps each defined class to its definition (`clp`, `fields`). */
export function schemaOf(classes: Record<string, Doc>) {
  return {
    resolve: async (c: string) => (classes[c] ? { className: c, ...classes[c] } : null),
    validate: () => ({ valid: true, errors: [] }),
  };
}

/** Cloud hooks that do nothing, or record what they see. */
export function cloudStub(log: string[] = []) {
  const hook = (name: string) => async (className: string) => void log.push(`${name}:${className}`);
  return {
    log,
    runBeforeFind: hook("beforeFind"),
    runAfterFind: hook("afterFind"),
    runBeforeSave: hook("beforeSave"),
    runAfterSave: hook("afterSave"),
    runBeforeDelete: hook("beforeDelete"),
    runAfterDelete: hook("afterDelete"),
  };
}

/** The CLP that closes a class to everyone but the master key (a trait's own collection). */
export const CLOSED = {
  find: {},
  count: {},
  get: {},
  create: {},
  update: {},
  delete: {},
  addField: {},
};
