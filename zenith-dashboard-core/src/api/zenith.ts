/** One app's Zenith, through the dashboard's proxy, with Parse's routes. */
import type { ClassLevelPermissions, Field, ParseFile, ParseObject, Pointer, Schema } from "../parse/types";
import type { ImportRow } from "../parse/csv";
import { typeOf } from "../parse/values";
import { ApiError, base, type BrowsingAs, request, type RequestOptions, send } from "./client";

export interface Query {
  where?: Record<string, unknown>;
  order?: string;
  limit?: number;
  skip?: number;
  count?: boolean;
  keys?: string[];
  include?: string[];
}

export interface BatchResult {
  done: number;
  failed: { index: number; error: string }[];
}

export interface BatchOperation {
  method: "POST" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
}

/** Operations Zenith takes in one `/batch`. */
const BATCH = 50;
const PAGE = 1000;
/** Rows and characters Zenith takes in one import: 10 MiB, at up to three bytes a character. */
const IMPORT_ROWS = 1000;
const IMPORT_SIZE = 3_000_000;
/** Server classes every app has. Zenith may not describe them in `/schemas`: these are Parse's fields. */
const BASE: Record<string, Field> = {
  objectId: { type: "String" },
  createdAt: { type: "Date" },
  updatedAt: { type: "Date" },
  ACL: { type: "ACL" },
};
/** The classes with `_` that Parse defines. Any other is state of the engine: it has no rows for anyone to browse. */
const PARSE_CLASSES = new Set(
  "_User _Role _Session _Installation _Product _Audience _JobStatus _JobSchedule _PushStatus".split(" "),
);
const isBrowsable = (name: string): boolean =>
  (!name.startsWith("_") || PARSE_CLASSES.has(name)) && name !== "api_keys";

const SYSTEM: Record<string, Record<string, Field>> = {
  _User: {
    username: { type: "String" },
    email: { type: "String" },
    emailVerified: { type: "Boolean" },
    authData: { type: "Object" },
  },
  _Role: {
    name: { type: "String", required: true },
    users: { type: "Relation", targetClass: "_User" },
    roles: { type: "Relation", targetClass: "_Role" },
  },
  _Session: {
    user: { type: "Pointer", targetClass: "_User" },
    installationId: { type: "String" },
  },
  _Installation: {
    installationId: { type: "String" },
    deviceType: { type: "String" },
    deviceToken: { type: "String" },
    channels: { type: "Array" },
    pushType: { type: "String" },
    user: { type: "Pointer", targetClass: "_User" },
  },
};

export class Zenith {
  /** `asUser`: every request goes with the session of the user being browsed as, and no more than its access. */
  constructor(readonly slug: string, readonly asUser = false) {}

  get path(): string {
    return `/apps/${encodeURIComponent(this.slug)}`;
  }

  #options(o: RequestOptions = {}): RequestOptions {
    return this.asUser ? { ...o, headers: { ...o.headers, "x-dashboard-as-user": "1" } } : o;
  }

  call<T>(route: string, o?: RequestOptions): Promise<T> {
    return request<T>(`${this.path}/z${route}`, this.#options(o));
  }

  /** Every class, with the system ones. Read with the operator's access also while browsing as a user. */
  async schemas(signal?: AbortSignal): Promise<{ schemas: Schema[]; assumed: ReadonlySet<string> }> {
    const answer = await request<{ results: Schema[] }>(`${this.path}/z/schemas`, { signal });
    const results = answer.results.filter((s) => isBrowsable(s.className));
    const known = new Set(results.map((s) => s.className));
    const missing = Object.keys(SYSTEM).filter((name) => !known.has(name));
    const assumed = await Promise.all(missing.map(async (className): Promise<Schema> => {
      const fields: Record<string, Field> = { ...BASE, ...SYSTEM[className] };
      // Zenith and the app add fields of their own to these classes: a sample of rows tells which.
      const rows = await request<{ results: ParseObject[] }>(`${this.path}/z/classes/${className}`, {
        query: { limit: 100, order: "-createdAt" },
        signal,
      }).catch(() => ({ results: [] }));
      for (const row of rows.results) {
        for (const [name, value] of Object.entries(row)) {
          const type = typeOf(value);
          if (type && !fields[name]) {
            fields[name] = type === "Pointer" ? { type, targetClass: (value as Pointer).className } : { type };
          }
        }
      }
      return { className, fields };
    }));
    return { schemas: [...results, ...assumed], assumed: new Set(missing) };
  }

  find(className: string, q: Query, signal?: AbortSignal): Promise<{ results: ParseObject[]; count?: number }> {
    return this.call(`/classes/${className}`, {
      signal,
      query: {
        where: q.where && Object.keys(q.where).length ? JSON.stringify(q.where) : undefined,
        order: q.order,
        limit: q.limit,
        skip: q.skip || undefined,
        count: q.count ? 1 : undefined,
        keys: q.keys?.join(",") || undefined,
        include: q.include?.join(",") || undefined,
      },
    });
  }

  async count(className: string, signal?: AbortSignal): Promise<number> {
    return (await this.find(className, { count: true, limit: 0 }, signal)).count ?? 0;
  }

  /** Every object that matches, page by page: by id, so what changes meanwhile neither repeats nor hides a row. */
  async *each(
    className: string,
    where: Record<string, unknown>,
    signal?: AbortSignal,
  ): AsyncGenerator<ParseObject[]> {
    let last: string | undefined;
    for (;;) {
      const after = last ? { objectId: { $gt: last } } : undefined;
      const { results } = await this.find(className, {
        where: after ? (Object.keys(where).length ? { $and: [where, after] } : after) : where,
        order: "objectId",
        limit: PAGE,
      }, signal);
      if (results.length) yield results;
      if (results.length < PAGE) return;
      last = results.at(-1)!.objectId;
    }
  }

  get(className: string, objectId: string, signal?: AbortSignal): Promise<ParseObject> {
    return this.call(`/classes/${className}/${encodeURIComponent(objectId)}`, { signal });
  }

  create(className: string, body: Record<string, unknown>): Promise<ParseObject> {
    return this.call(`/classes/${className}`, { method: "POST", body });
  }

  update(className: string, objectId: string, body: Record<string, unknown>): Promise<ParseObject> {
    return this.call(`/classes/${className}/${encodeURIComponent(objectId)}`, { method: "PUT", body });
  }

  destroy(className: string, objectId: string): Promise<unknown> {
    return this.call(`/classes/${className}/${encodeURIComponent(objectId)}`, { method: "DELETE" });
  }

  /** Any number of operations, in batches. One that fails does not stop the rest, unless asked, and says which it was. */
  async batch(operations: BatchOperation[], progress?: (done: number) => void, stop = false): Promise<BatchResult> {
    const out: BatchResult = { done: 0, failed: [] };
    for (let i = 0; i < operations.length; i += BATCH) {
      const answers = await this.call<{ success?: unknown; error?: { error: string } }[]>("/batch", {
        method: "POST",
        body: { requests: operations.slice(i, i + BATCH) },
      });
      answers.forEach((a, j) => {
        if (a.error) out.failed.push({ index: i + j, error: a.error.error });
        else out.done++;
      });
      progress?.(Math.min(i + BATCH, operations.length));
      if (stop && out.failed.length) break;
    }
    return out;
  }

  /**
   * Imports rows with their ids and dates: one whose id exists is changed or, with `insert`, fails; the others are
   * added. As in Parse, no trigger runs unless asked. With `stop`, nothing goes after the group of 50 with a failure.
   * Needs master access and `schemas.exportClass` in `/serverInfo`.
   */
  async import(
    className: string,
    rows: readonly ImportRow[],
    { triggers, insert, stop }: { triggers?: boolean; insert?: boolean; stop?: boolean } = {},
    progress?: (done: number) => void,
  ): Promise<BatchResult> {
    const out: BatchResult = { done: 0, failed: [] };
    const most = stop ? BATCH : IMPORT_ROWS;
    const lines = rows.map((r) => JSON.stringify({ ...r.data, ...r.dates, objectId: r.objectId }));
    for (let i = 0; i < lines.length && !(stop && out.failed.length);) {
      let end = i, size = 0;
      while (end < lines.length && end - i < most && (end === i || size + lines[end]!.length < IMPORT_SIZE)) {
        size += lines[end++]!.length;
      }
      const { results } = await this.call<{ results: { success?: unknown; error?: { error: string } }[] }>(
        `/zen/import/${className}`,
        {
          method: "POST",
          query: { mode: insert ? "insert" : "overwrite", triggers: triggers ? "true" : undefined },
          body: new Blob([lines.slice(i, end).join("\n")], { type: "application/x-ndjson" }),
        },
      );
      results.forEach((a, j) => a.error ? out.failed.push({ index: i + j, error: a.error.error }) : out.done++);
      i = end;
      progress?.(i);
    }
    return out;
  }

  /** The ids of a list that are already in the class. */
  async existing(className: string, ids: readonly string[]): Promise<Set<string>> {
    const found = new Set<string>();
    for (let i = 0; i < ids.length; i += BATCH) {
      const some = ids.slice(i, i + BATCH);
      const { results } = await this.find(className, { where: { objectId: { $in: some } }, keys: ["objectId"], limit: some.length });
      for (const r of results) found.add(r.objectId);
    }
    return found;
  }

  /** Creates an account: Zenith keeps passwords in engine-auth, so a user is signed up, not written as a row. */
  async createUser(user: { username: string; email: string; password: string }): Promise<string> {
    return (await this.call<{ objectId: string }>("/users", { method: "POST", body: user })).objectId;
  }

  createClass(className: string, fields: Record<string, Field> = {}): Promise<Schema> {
    return this.call(`/schemas/${className}`, { method: "POST", body: { fields } });
  }

  deleteClass(className: string): Promise<unknown> {
    return this.call(`/schemas/${className}`, { method: "DELETE" });
  }

  editFields(className: string, fields: Record<string, Field | { __op: "Delete" }>): Promise<Schema> {
    return this.call(`/schemas/${className}`, { method: "PUT", body: { fields } });
  }

  setPermissions(className: string, classLevelPermissions: ClassLevelPermissions): Promise<Schema> {
    return this.call(`/schemas/${className}`, { method: "PUT", body: { classLevelPermissions } });
  }

  /** The indexes the database has, and the names of those the schema has and it does not. */
  indexes(className: string, signal?: AbortSignal): Promise<{
    results: { name: string; fields: Record<string, unknown>; unique?: boolean; expireAfterSeconds?: number; declared: boolean }[];
    missing: string[];
  }> {
    return this.call(`/schemas/${className}/indexes`, { signal });
  }

  editIndexes(className: string, indexes: Record<string, Record<string, unknown>>): Promise<Schema> {
    return this.call(`/schemas/${className}`, { method: "PUT", body: { indexes } });
  }

  purge(className: string): Promise<unknown> {
    return this.call(`/purge/${className}`, { method: "DELETE" });
  }

  async upload(file: File): Promise<ParseFile> {
    // Zenith takes plain names; the extension is what tells it the type.
    const name = file.name.normalize("NFKD").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-.]+/, "") || "file";
    const saved = await this.call<{ name: string }>(`/files/${encodeURIComponent(name)}`, { method: "POST", body: file });
    return { __type: "File", name: saved.name };
  }

  /** Same-origin address of a stored file: the page's policy lets no other origin in. */
  fileUrl(name: string): string {
    return `${base()}${this.path}/z/files/${encodeURIComponent(name)}`;
  }

  /** The frame of the CAPTCHA that sign-in may ask for. */
  get captchaPage(): string {
    return `${base()}${this.path}/captcha`;
  }

  /** Signs in to Zenith as one of its users. Throws an ApiError with `mfaToken` in its detail when a code is needed. */
  browseAs(body: { username: string; password: string; captcha?: string } | { mfaToken: string; code: string }): Promise<BrowsingAs> {
    return request(`${this.path}/as-user`, { method: "POST", body });
  }

  async stopBrowsingAs(): Promise<void> {
    await send(`${this.path}/as-user`, { method: "DELETE" });
  }
}

/** Whether an error says that Zenith lacks the route: the piece is off, or this version does not have it. */
export const isMissing = (e: unknown): boolean => e instanceof ApiError && e.status === 404 && e.code !== 101;
