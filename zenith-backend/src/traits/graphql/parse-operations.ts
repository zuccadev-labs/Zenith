/**
 * What the typed GraphQL schema (parse-schema.ts) does in one request. Objects go through the CRUD with the caller's
 * context, and every other operation through its REST route (`send`: the router, with its gates and its limits), so
 * GraphQL gives a caller nothing that REST would not. There is no database access here.
 */
import type { FieldNode, GraphQLResolveInfo, SelectionSetNode } from "graphql";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import {
  type ClassMap,
  fromGlobalId,
  localId,
  type PageArgs,
  pageOf,
  restFields,
  restWhere,
  toCursor,
} from "./parse-values.ts";
import { NODE_CLASS } from "./parse-schema.ts";

type Doc = Record<string, any>;

/** Connections one request may read, nested ones included: each one is a query, or two with its count. */
export const MAX_CONNECTIONS = 200;
/** Objects that the connections nested in other objects may return in one request. */
export const MAX_NESTED_OBJECTS = 10_000;
/** Reads that a request runs at the same time. */
const PARALLEL_READS = 8;

/** What an operation needs from its request. */
export interface OperationDeps {
  crud: any;
  classes: ClassMap;
  /** The caller, as the CRUD takes it; null for an anonymous one, who may only sign in. */
  ctx: any;
  /** Objects this request may write, nested ones included. */
  maxWrites: number;
  /** Sends a request to a REST route as the caller; the whole router answers it. */
  send: (method: string, path: string, body?: BodyInit, type?: string) => Promise<Response>;
  /** The context of the user who has just signed in, once the gates of `/graphql` let them in. */
  enter: (sessionToken: string) => Promise<any>;
}

/** The fields a selection asks for, by name, with fragments merged and aliases undone. */
type Selection = Map<string, Selection>;

function selectionOf(sets: Array<SelectionSetNode | undefined>, info: GraphQLResolveInfo) {
  const out: Selection = new Map();
  const pending: Array<[Selection, SelectionSetNode]> = [];
  for (const s of sets) if (s) pending.push([out, s]);
  for (let next = pending.pop(); next; next = pending.pop()) {
    const [into, set] = next;
    for (const sel of set.selections) {
      if (sel.kind === "Field") {
        const name = sel.name.value;
        const inner: Selection = into.get(name) ?? new Map();
        into.set(name, inner);
        if (sel.selectionSet) pending.push([inner, sel.selectionSet]);
      } else {
        const inner = sel.kind === "InlineFragment"
          ? sel.selectionSet
          : info.fragments[sel.name.value]?.selectionSet;
        if (inner) pending.push([into, inner]);
      }
    }
  }
  return out;
}

const fieldsOf = (info: GraphQLResolveInfo): Selection =>
  selectionOf(info.fieldNodes.map((n: FieldNode) => n.selectionSet), info);

/** Fields that a pointer already has. */
const IN_POINTER = new Set(["id", "objectId", "__typename"]);

/** The operations of one request, for one caller. */
export class ParseOperations {
  readonly #d: OperationDeps;
  /** The caller; the user who signs in once `signUp` or `logIn` has run. Null: nobody, nothing is read. */
  #ctx: any;
  #connections = 0;
  #nested = 0;
  #writes = 0;
  #running = 0;
  readonly #waiting: Array<() => void> = [];

  /** One request's operations. */
  constructor(deps: OperationDeps) {
    this.#d = deps;
    this.#ctx = deps.ctx;
  }

  // ── Limits ──

  async #read<T>(run: () => Promise<T>): Promise<T> {
    if (this.#running >= PARALLEL_READS) await new Promise<void>((go) => this.#waiting.push(go));
    else this.#running++;
    try {
      return await run();
    } finally {
      const next = this.#waiting.shift();
      if (next) next();
      else this.#running--;
    }
  }

  #write() {
    if (++this.#writes > this.#d.maxWrites) {
      throw ZenithErrors.invalidQuery(
        `At most ${this.#d.maxWrites} operations per request, nested objects included.`,
      );
    }
  }

  #caller() {
    if (!this.#ctx) throw ZenithErrors.invalidSession();
    return this.#ctx;
  }

  // ── Reads ──

  /** The `include` a selection of `className` needs: pointers, and arrays with objects, whose fields are asked for. */
  #includes(className: string, fields: Selection | undefined, prefix = ""): string[] {
    const out: string[] = [];
    for (const [name, inner] of fields ?? []) {
      const def = this.#d.classes.get(className)?.fields[name];
      if (def?.type === "Pointer" && [...inner.keys()].some((f) => !IN_POINTER.has(f))) {
        out.push(
          prefix + name,
          ...this.#includes(def.targetClass ?? "", inner, `${prefix}${name}.`),
        );
      } else if (
        def?.type === "Array" && [...inner.keys()].some((f) => f !== "value" && f !== "__typename")
      ) out.push(prefix + name);
    }
    return out;
  }

  #getObject(className: string, objectId: string, fields: Selection | undefined): Promise<Doc> {
    const include = this.#includes(className, fields).join(",") || undefined;
    return this.#read(() =>
      this.#d.crud.getObject(className, objectId, { include }, this.#caller())
    );
  }

  /** `<class>(id)`. */
  get(className: string, id: string, info: GraphQLResolveInfo): Promise<Doc> {
    return this.#getObject(className, localId(className, id), fieldsOf(info));
  }

  /** `node(id)`: an object by its global id. */
  async node(id: string, info: GraphQLResolveInfo): Promise<Doc> {
    const { className, objectId } = fromGlobalId(id);
    // The same answer for what is not an id and for a class the caller may not use.
    const def = this.#d.classes.get(className);
    if (!def || def.closed) throw ZenithErrors.forbidden("Permission denied");
    const o = await this.#getObject(className, objectId, fieldsOf(info));
    return { ...o, [NODE_CLASS]: className };
  }

  /** `<classes>(where, order, first…)`. */
  find(className: string, args: Doc, info: GraphQLResolveInfo) {
    return this.#connection(className, args, info, {});
  }

  /** The objects of the Relation `key` of an object: `$relatedTo`, which asks for the owner to be readable. */
  async related(
    className: string,
    owner: string,
    objectId: string,
    key: string,
    args: Doc,
    info: GraphQLResolveInfo,
  ) {
    const object = { __type: "Pointer", className: owner, objectId };
    const page = await this.#connection(className, args, info, { $relatedTo: { object, key } });
    this.#nested += page.edges?.length ?? 0;
    if (this.#nested > MAX_NESTED_OBJECTS) {
      throw ZenithErrors.invalidQuery(
        `The nested connections return more than ${MAX_NESTED_OBJECTS} objects; ask for fewer with first.`,
      );
    }
    return page;
  }

  async #connection(className: string, args: Doc, info: GraphQLResolveInfo, related: Doc) {
    if (++this.#connections > MAX_CONNECTIONS) {
      throw ZenithErrors.invalidQuery(
        `At most ${MAX_CONNECTIONS} connections per request, nested ones included; ask for fewer objects with first.`,
      );
    }
    const fields = fieldsOf(info);
    const page = pageOf(args as PageArgs);
    const where = { ...restWhere(args.where, className, this.#d.classes), ...related };
    const list = (query: Doc) =>
      this.#read<{ results: Doc[]; count?: number }>(() =>
        this.#d.crud.listClass(className, { where, ...query }, this.#caller())
      );
    let { skip } = page;
    let total: number | undefined;
    if (page.fromEnd) {
      total = (await list({ limit: 0, count: 1 })).count ?? 0;
      skip = Math.max(skip, total - page.limit);
    }
    const info_ = fields.get("pageInfo");
    const objects = fields.has("edges") || !!info_;
    const counted = fields.has("count") || !!info_?.has("hasNextPage") ||
      !!info_?.has("hasPreviousPage");
    const found = await list({
      limit: objects ? page.limit : 0,
      skip,
      order: args.order?.join(",") || undefined,
      include: this.#includes(className, fields.get("edges")?.get("node")).join(",") || undefined,
      ...(counted && total === undefined ? { count: 1 } : {}),
    });
    total ??= found.count;
    const { results } = found;
    return {
      count: total,
      edges: results.map((node, i) => ({ node, cursor: toCursor(skip + i) })),
      pageInfo: {
        hasPreviousPage: !!total && skip > 0,
        hasNextPage: (total ?? 0) > skip + results.length,
        startCursor: toCursor(skip),
        endCursor: toCursor(skip + Math.max(results.length, 1) - 1),
      },
    };
  }

  // ── Writes ──

  readonly #writer = {
    create: async (className: string, fields: Doc) => {
      // Counted before its own fields: an object nested in it is one more.
      this.#write();
      const ctx = this.#caller();
      return await this.#d.crud.createObject(className, await this.#body(className, fields), ctx);
    },
    upload: (file: File) => {
      this.#write();
      return this.upload(file);
    },
  };

  #body(className: string, fields: Doc | undefined): Promise<Doc> {
    return restFields(fields, className, this.#d.classes, this.#writer);
  }

  /** What a write answers: read again only when it asks for other objects, or for a file, whose URL a read signs. */
  #written(className: string, o: Doc, fields: Selection | undefined): Promise<Doc> | Doc {
    const file = [...(fields?.keys() ?? [])].some((f) =>
      this.#d.classes.get(className)?.fields[f]?.type === "File" && o[f]
    );
    return file || this.#includes(className, fields).length
      ? this.#getObject(className, o.objectId, fields)
      : o;
  }

  /** `create<Class>`. */
  async create(className: string, fields: Doc, info: GraphQLResolveInfo, field: string) {
    const made = await this.#writer.create(className, fields);
    return await this.#written(className, made as Doc, fieldsOf(info).get(field));
  }

  /** `update<Class>`. */
  async update(
    className: string,
    id: string,
    fields: Doc,
    info: GraphQLResolveInfo,
    field: string,
  ) {
    this.#write();
    const objectId = localId(className, id);
    const body = await this.#body(className, fields);
    const o = await this.#d.crud.updateObject(className, objectId, body, this.#caller());
    return await this.#written(className, { ...o, objectId }, fieldsOf(info).get(field));
  }

  /** `delete<Class>`: the object as it was, read before when more than its id is asked for. */
  async remove(className: string, id: string, info: GraphQLResolveInfo, field: string) {
    this.#write();
    const objectId = localId(className, id);
    const fields = fieldsOf(info).get(field);
    const o = [...(fields?.keys() ?? [])].some((f) => !IN_POINTER.has(f))
      ? await this.#getObject(className, objectId, fields)
      : { objectId };
    await this.#d.crud.deleteObject(className, objectId, this.#caller());
    return o;
  }

  /** An operation of the generic schema, in the same document as typed ones. */
  async generic(name: string, a: Doc): Promise<unknown> {
    const { crud } = this.#d;
    const ctx = this.#caller();
    switch (name) {
      case "get":
        return await crud.getObject(
          a.className,
          a.objectId,
          { include: a.include, keys: a.keys },
          ctx,
        );
      case "find": {
        const { className, count, ...query } = a;
        const given = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== null));
        return await crud.listClass(className, { ...given, ...(count ? { count: 1 } : {}) }, ctx);
      }
    }
    this.#write();
    if (name === "create") return await crud.createObject(a.className, a.fields ?? {}, ctx);
    if (name === "update") {
      return await crud.updateObject(a.className, a.objectId, a.fields ?? {}, ctx);
    }
    await crud.deleteObject(a.className, a.objectId, ctx);
    return true;
  }

  // ── REST routes ──

  /** The answer of a REST route; its refusal, with the route's own code and message. */
  async #rest(method: string, path: string, body?: unknown): Promise<Doc> {
    const res = body instanceof File
      ? await this.#d.send(method, path, body.stream(), body.type || "application/octet-stream")
      : await this.#d.send(
        method,
        path,
        body === undefined ? undefined : JSON.stringify(body),
        "application/json",
      );
    const answer = await res.json().catch(() => ({})) as Doc;
    if (res.ok) return answer;
    const { code, error, ...extra } = answer;
    throw new ZenithError(
      Number.isInteger(code) ? code : ZenithErrorCode.INTERNAL_SERVER_ERROR,
      typeof error === "string" ? error : `The request was refused (${res.status}).`,
      res.status,
      extra,
    );
  }

  /** `POST /files/:name`. */
  async upload(file: File): Promise<{ name: string; url: string }> {
    const name = encodeURIComponent(file.name || "file");
    const { name: stored, url } = await this.#rest("POST", `/files/${name}`, file);
    return { name: stored, url };
  }

  /** `POST /functions/:name`. */
  async callFunction(name: string, params: Doc | null | undefined): Promise<unknown> {
    return (await this.#rest("POST", `/functions/${encodeURIComponent(name)}`, params ?? {}))
      .result;
  }

  /** The signed-in user, its own profile. */
  async viewer(info: GraphQLResolveInfo): Promise<Doc> {
    const ctx = this.#caller();
    const id = ctx.user?.objectId;
    const sessionToken = ctx.sessionToken;
    if (!id) throw ZenithErrors.invalidSession();
    return { sessionToken, user: await this.#getObject("_User", id, fieldsOf(info).get("user")) };
  }

  /**
   * The answer of a sign-in route as a `viewer`. The user's other fields are read as that user: the gates that a
   * request of theirs to `/graphql` passes (the MFA policy, the customer) run first. When they refuse, the session
   * is still good, as after `POST /login`: the user has only what the sign-in answered.
   */
  async #signedIn(answer: Doc, info: GraphQLResolveInfo): Promise<Doc> {
    const { sessionToken, ...user } = answer;
    if (typeof sessionToken !== "string") {
      throw new ZenithError(
        ZenithErrorCode.INVALID_SESSION_TOKEN,
        "The account needs one more step before it has a session.",
        401,
      );
    }
    const fields = fieldsOf(info).get("viewer")?.get("user");
    this.#ctx = null;
    const missing = [...(fields?.keys() ?? [])].some((f) => !IN_POINTER.has(f) && !(f in user));
    if (missing || this.#includes("_User", fields).length) {
      this.#ctx = await this.#d.enter(sessionToken);
      if (this.#ctx) {
        return { sessionToken, user: await this.#getObject("_User", user.objectId, fields) };
      }
    }
    return { sessionToken, user };
  }

  /** `POST /users`: a sign-up with a password, or a social sign-in with `authData`. */
  async signUp(fields: Doc | undefined, authData: Doc | undefined, info: GraphQLResolveInfo) {
    for (const [f, v] of Object.entries(fields ?? {})) {
      if (v && this.#d.classes.get("_User")?.fields[f]?.type === "Relation") {
        throw ZenithErrors.invalidQuery(`Add to the relation ${f} once signed in.`);
      }
    }
    const given = Object.fromEntries(Object.entries(fields ?? {}).filter(([, v]) => v !== null));
    const body = { ...await this.#body("_User", given), ...(authData ? { authData } : {}) };
    return await this.#signedIn(await this.#rest("POST", "/users", body), info);
  }

  /** `POST /login`. */
  async logIn(a: Doc, info: GraphQLResolveInfo) {
    const { username, password, authData } = a;
    const body = { username, password, ...(authData ? { authData } : {}) };
    return await this.#signedIn(await this.#rest("POST", "/login", body), info);
  }

  /** `POST /logout`. */
  async logOut() {
    await this.#rest("POST", "/logout", {});
    return { ok: true };
  }

  /** `POST /requestPasswordReset`. */
  async resetPassword(a: Doc) {
    await this.#rest("POST", "/requestPasswordReset", { email: a.email });
    return { ok: true };
  }

  /** `POST /account/resetPassword`, which finds the account by its e-mail: `username` is the address. */
  async confirmResetPassword(a: Doc) {
    const { username: email, password, token } = a;
    await this.#rest("POST", "/account/resetPassword", { email, password, token });
    return { ok: true };
  }

  /** `POST /verificationEmailRequest`. */
  async sendVerificationEmail(a: Doc) {
    await this.#rest("POST", "/verificationEmailRequest", { email: a.email });
    return { ok: true };
  }

  // ── Classes and config: master routes ──

  #class(schema: Doc) {
    return {
      name: schema.className,
      schemaFields: Object.entries<Doc>(schema.fields ?? {}).map(([name, f]) => ({
        name,
        type: f.type,
        targetClassName: f.targetClass,
      })),
    };
  }

  /** `GET /schemas/:className`. */
  async classSchema(name: string) {
    return this.#class(await this.#rest("GET", `/schemas/${encodeURIComponent(name)}`));
  }

  /** `GET /schemas`. */
  async classSchemas() {
    return (await this.#rest("GET", "/schemas")).results.map((s: Doc) => this.#class(s));
  }

  /** `POST /schemas/:className`. */
  async createClass(className: string, fields: Doc) {
    const path = `/schemas/${encodeURIComponent(className)}`;
    return this.#class(await this.#rest("POST", path, { className, fields }));
  }

  /** `PUT /schemas/:className`. */
  async updateClass(className: string, fields: Doc) {
    const path = `/schemas/${encodeURIComponent(className)}`;
    return this.#class(await this.#rest("PUT", path, { className, fields }));
  }

  /** `DELETE /schemas/:className`: the class as it was. */
  async deleteClass(className: string) {
    const was = await this.classSchema(className);
    await this.#rest("DELETE", `/schemas/${encodeURIComponent(className)}`);
    return was;
  }

  /** One parameter of `GET /config`. */
  async configValue(name: string) {
    const { params, masterKeyOnly } = await this.#rest("GET", "/config");
    const value = Object.hasOwn(params ?? {}, name) ? params[name] : null;
    return {
      value: value !== null && typeof value === "object" ? JSON.stringify(value) : value,
      isMasterKeyOnly: masterKeyOnly?.[name] === true,
    };
  }

  /** `PUT /config`. */
  async updateConfig(a: Doc) {
    const { paramName, value, isMasterKeyOnly } = a;
    await this.#rest("PUT", "/config", {
      params: { [paramName]: value },
      masterKeyOnly: { [paramName]: isMasterKeyOnly === true },
    });
    return { value, isMasterKeyOnly: isMasterKeyOnly === true };
  }
}
