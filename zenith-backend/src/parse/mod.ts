/**
 * @module @zuccadev-labs/zenith/parse
 *
 * Cloud Code written for Parse Server, running on Zenith: `Parse.Cloud.define`, the triggers with their `Parse.Object`,
 * and `Parse.Query` or `object.save()` inside them. The SDK is yours, `npm:parse` (8 or later): Zenith brings none.
 *
 * ```ts title="cloud/main.ts"
 * import Parse from "npm:parse@8/node";
 * import { useParse } from "@zuccadev-labs/zenith/parse";
 *
 * useParse(Parse);
 * Object.assign(globalThis, { Parse });
 * await import("./main.js"); // the file you had
 * ```
 *
 * - **What the SDK asks for** goes to the app's own routes inside the process, with their permissions: without
 *   `useMasterKey` or a `sessionToken` it is nobody's, as in Parse Server. The master key is never sent or needed.
 * - **Each trigger** gets its object, query and user as the SDK's classes; what it changes in them is what is stored.
 * - **The session token** never reaches Cloud Code: `user.getSessionToken()` gives a mark that only works in the calls
 *   made while that request runs, and as that same user.
 */
import { appToUse } from "../core/app-scope.ts";
import type { CloudValidator, CloudValidatorFunction } from "../core/cloud.ts";
import { checkHandler, Zen, zenithContext } from "../core/cloud.ts";
import { ZenithError, type ZenithErrorCode } from "../core/errors.ts";
import { callApp } from "../core/in-process.ts";
import { isRequestField } from "../core/parse-js-body.ts";
import { sessionTokenOf } from "../core/session-token.ts";
import { profileOf } from "../traits/cloud/registry-triggers.ts";

// deno-lint-ignore no-explicit-any
type Any = any;
type Doc = Record<string, unknown>;
type Validator = CloudValidator | CloudValidatorFunction;

/** Options of {@link useParse}. */
export interface UseParseOptions {
  /**
   * Open to everybody the functions whose validator says nothing about who calls, as Parse Server does. Without it they
   * are for the master key only, as any function of Zenith, and each one opens with `requireUser` or `public`.
   */
  openFunctions?: boolean;
}

/** What `getSessionToken()` gives inside Cloud Code: "the session of this request", never the token. */
const CALLER_SESSION = "zenith:caller-session";

/** `where`, `order`, `limit`, `skip`: what Zenith takes from a query a trigger changed. */
const QUERY_KEYS = ["where", "order", "limit", "skip"] as const;
/** What a trigger may set in a query and Zenith would not obey: refused, so it is not ignored in silence. */
const UNSUPPORTED_QUERY = ["include", "keys", "excludeKeys", "readPreference", "hint", "explain"];

/**
 * Makes `Parse` (the SDK of `npm:parse/node`) work inside Zenith's Cloud Code: sends what it asks for to the running
 * app, and registers in Zenith what `Parse.Cloud` defines. Call it once, before the code that uses `Parse`.
 */
export function useParse(Parse: Any, options: UseParseOptions = {}): void {
  const Core = Parse?.CoreManager;
  if (typeof Core?.setRESTController !== "function" || typeof Parse?.Object !== "function") {
    throw new TypeError('useParse needs Parse\'s SDK: import Parse from "npm:parse@8/node".');
  }
  // Two requests never share an object, nor what one of them changed in it.
  Parse.Object.disableSingleInstance();
  Core.setRESTController(restController(Parse));
  // The SDK's own `Parse.Config.get` keeps a copy on the device, for which it asks for `Parse.initialize`.
  Core.setConfigController({
    ...Core.getConfigController(),
    get: async (options: Any) =>
      converters(Parse).config(
        (await Core.getRESTController().request("GET", "config", {}, options)).params ?? {},
      ),
  });
  // Parse Server adds it to the SDK: the `zone` of a validator's `rateLimit` is written with it.
  Parse.Server = {
    ...Parse.Server,
    RateLimitZone: Object.freeze({ global: "global", session: "session", user: "user", ip: "ip" }),
  };
  Object.assign(Parse.Cloud, parseCloud(Parse, options));
}

/** The SDK's way out: the running app's own routes, as Parse's JS SDK writes its requests (core/parse-js-body.ts). */
function restController(Parse: Any) {
  const Core = Parse.CoreManager;
  const request = async (method: string, path: string, data: Doc = {}, options: Any = {}) => {
    const appId = appToUse("Parse") ?? "";
    const store = zenithContext.getStore();
    const master = options.useMasterKey ?? Core.get("USE_MASTER_KEY") ?? false;
    let token: string | undefined;
    if (!master && typeof options.sessionToken === "string") {
      token = options.sessionToken === CALLER_SESSION
        ? sessionTokenOf(store?.auth)
        : options.sessionToken;
      // Never as nobody when the code asked for somebody.
      if (!token) throw new Parse.Error(209, "This request has no session.");
    }
    const answer = await callApp(
      appId,
      new Request(`http://in-process/${path.replace(/^\/+/, "")}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(store?.tenantId ? { "Zen-Tenant-Id": store.tenantId } : {}),
        },
        body: JSON.stringify({
          // Never from the data, which may be a client's `request.params`.
          ...Object.fromEntries(Object.entries(data ?? {}).filter(([k]) => !isRequestField(k))),
          ...(options.context === undefined ? {} : { _context: options.context }),
          ...(token ? { _SessionToken: token } : {}),
          _InstallationId: options.installationId ?? "cloud",
          _ApplicationId: appId,
          _method: method,
        }),
      }),
      master === true,
    );
    const text = await answer.text();
    let body: Any;
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = { code: 1, error: `${method} ${path} answered ${answer.status}` };
    }
    if (!answer.ok) throw new Parse.Error(body.code ?? 1, body.error ?? body.message);
    return options.returnStatus
      ? { ...body, _status: answer.status, _headers: Object.fromEntries(answer.headers) }
      : body;
  };
  const before = Core.getRESTController();
  return { ...before, request };
}

/** `Parse.Cloud`'s registrations, on `Zen.Cloud`. */
function parseCloud(Parse: Any, { openFunctions }: UseParseOptions) {
  const convert = converters(Parse);

  /** Runs Parse code: what it throws keeps its Parse code (Zenith reads a `ZenithError`). */
  const run = async <T>(fn: () => T): Promise<Awaited<T>> => {
    try {
      return await fn();
    } catch (e) {
      const { code, message } = (e ?? {}) as { code?: unknown; message?: string };
      if (!(e instanceof ZenithError) && Number.isInteger(code)) {
        throw new ZenithError(code as ZenithErrorCode, message ?? "", 400);
      }
      throw e;
    }
  };

  /** A validator that is a function gets the request as Parse's does. */
  const validatorOf = (
    given: Validator | undefined,
    toParse: (r: Any) => Promise<Any>,
  ): CloudValidator | undefined => {
    if (!given) return undefined;
    const v = typeof given === "function" ? { validate: given } : { ...given };
    const { validate } = v;
    return validate
      ? { ...v, validate: async (r: Any) => run(async () => validate(await toParse(r))) }
      : v;
  };

  const functionRequest = async (r: Any) => ({
    ...r,
    params: convert.params(r.params),
    user: await convert.user(r.user),
    isReadOnly: r.readOnly === true,
  });
  const triggerRequest = (category: string, className: string) => async (r: Any) => ({
    ...r,
    triggerName: category,
    object: r.object && convert.object(className, r.object, r.original),
    original: r.original && convert.object(className, r.original),
    user: await convert.user(r.user),
    isReadOnly: r.readOnly === true,
  });
  const queryRequest = (category: string, className: string) => async (r: Any) => ({
    ...r,
    triggerName: category,
    query: convert.query(className, r.query),
    user: await convert.user(r.user),
    isReadOnly: r.readOnly === true,
    ...(category === "afterFind"
      ? { objects: r.objects.map((o: Doc) => convert.object(className, o)) }
      : {}),
  });

  /** A trigger on `Parse.Config`: it sees the parameters, and refuses a change by throwing. */
  const onConfig = (category: string, handler: Any, validator?: Validator) => {
    const toParse = async (r: Any) => ({
      ...r,
      triggerName: category,
      object: convert.config(r.object),
      original: r.original && convert.config(r.original),
      isReadOnly: false,
    });
    (Zen.Cloud as Any)[category]("_Config", (r: Any) =>
      run(async () => {
        const request = await toParse(r);
        await handler(request);
        Object.assign(r.context, request.context);
      }), validatorOf(validator, toParse));
  };
  /** A trigger on objects of a class. */
  const onObject = (category: string, of: unknown, handler: Any, validator?: Validator) => {
    checkHandler(`Parse.Cloud.${category}`, handler);
    if (of === Parse.Config && category.endsWith("Save")) {
      return onConfig(category, handler, validator);
    }
    const className = classNameOf(Parse, category, of);
    const toParse = triggerRequest(category, className);
    (Zen.Cloud as Any)[category](className, (r: Any) =>
      run(async () => {
        const request = await toParse(r);
        const out = await handler(request);
        if (category === "beforeSave") {
          convert.changes(out instanceof Parse.Object ? out : request.object, r.object);
        }
        Object.assign(r.context, request.context);
      }), validatorOf(validator, toParse));
  };
  /** A trigger with no class of its own in the call: a sign-in, a sign-out, a password reset. */
  const onUser = (category: string, className: string, handler: Any, validator?: Validator) => {
    checkHandler(`Parse.Cloud.${category}`, handler);
    const toParse = triggerRequest(category, className);
    (Zen.Cloud as Any)[category](
      (r: Any) => run(async () => void await handler(await toParse(r))),
      validatorOf(validator, toParse),
    );
  };
  const elsewhere = (name: string) => () => {
    throw new Error(
      `Parse.Cloud.${name} is not available with the Parse SDK inside Zenith: use Zen.Cloud.${name}.`,
    );
  };

  return {
    define: (name: string, handler: Any, validator?: Validator) => {
      checkHandler(`Parse.Cloud.define(${JSON.stringify(name)})`, handler);
      const v = validatorOf(validator, functionRequest);
      // Parse Server's own rule: with nothing said about who calls, anybody does.
      const says = v && ("public" in v || v.requireMaster || v.requireUser ||
        v.requireAnyUserRoles || v.requireAllUserRoles || v.requireUserKeys);
      Zen.Cloud.define(name, (r, response) =>
        run(async () => {
          const answer = Object.assign(
            (code: number, message: string) => response(code, message),
            {
              success: (value: unknown) => response.success(convert.result(value)),
              error: (...a: [Any, Any?]) => response.error(...a),
              status: (code: number) => (response.status(code), answer),
              header: (k: string, value: string) => (response.header(k, value), answer),
            },
          );
          return convert.result(await handler(await functionRequest(r), answer));
        }), openFunctions && !says ? { ...v, public: true } : v);
    },
    job: (name: string, handler: Any) => {
      checkHandler(`Parse.Cloud.job(${JSON.stringify(name)})`, handler);
      Zen.Cloud.job(
        name,
        (r: Any) =>
          run(async () =>
            convert.result(await handler({ ...r, params: convert.params(r.params) }))
          ) as Any,
      );
    },
    ...Object.fromEntries(
      ["beforeSave", "afterSave", "beforeDelete", "afterDelete"].map((category) => [
        category,
        (of: unknown, handler: Any, validator?: Validator) =>
          onObject(category, of, handler, validator),
      ]),
    ),
    beforeFind: (of: unknown, handler: Any, validator?: Validator) => {
      checkHandler("Parse.Cloud.beforeFind", handler);
      const className = classNameOf(Parse, "beforeFind", of);
      const toParse = queryRequest("beforeFind", className);
      Zen.Cloud.beforeFind(className, (r: Any) =>
        run(async () => {
          const request = await toParse(r);
          const out = await handler(request);
          if (out !== undefined && !(out instanceof Parse.Query)) {
            throw new Error(`beforeFind ${className} can only return a Parse.Query in Zenith.`);
          }
          convert.queryChanges(className, out ?? request.query, r.query);
          Object.assign(r.context, request.context);
        }), validatorOf(validator, toParse));
    },
    afterFind: (of: unknown, handler: Any, validator?: Validator) => {
      checkHandler("Parse.Cloud.afterFind", handler);
      const className = classNameOf(Parse, "afterFind", of);
      const toParse = queryRequest("afterFind", className);
      Zen.Cloud.afterFind(
        className,
        ((r: Any) =>
          run(async () => {
            const request = await toParse(r);
            const out = await handler(request) ?? request.objects;
            return out.map((o: Any) => o instanceof Parse.Object ? convert.stored(o) : o);
          })) as Any,
        validatorOf(validator, toParse),
      );
    },
    beforeLogin: (handler: Any, v?: Validator) => onUser("beforeLogin", "_User", handler, v),
    afterLogin: (handler: Any, v?: Validator) => onUser("afterLogin", "_User", handler, v),
    afterLogout: (handler: Any, v?: Validator) => onUser("afterLogout", "_Session", handler, v),
    beforePasswordResetRequest: (handler: Any, v?: Validator) =>
      onUser("beforePasswordResetRequest", "_User", handler, v),
    beforeConnect: elsewhere("beforeConnect"),
    beforeSubscribe: elsewhere("beforeSubscribe"),
    afterLiveQueryEvent: elsewhere("afterLiveQueryEvent"),
    onLiveQueryEvent: elsewhere("onLiveQueryEvent"),
    sendEmail: (data: Any) => Zen.Cloud.sendEmail(data),
    httpRequest: (o: Any) => Zen.Cloud.httpRequest(o),
  };
}

/** The class a trigger names: its name, a subclass of `Parse.Object`, or `Parse.User`, as in Parse Server. */
function classNameOf(Parse: Any, category: string, of: unknown): string {
  if (typeof of === "string") return of;
  if (of === Parse.File) {
    throw new Error(
      `Parse.Cloud.${category}(Parse.File) is not available in Zenith: use Zen.Cloud.${category}File.`,
    );
  }
  if (typeof of === "function") {
    const own = (of as Any).className ?? new (of as Any)().className;
    if (typeof own === "string") return own;
  }
  throw new TypeError(`Parse.Cloud.${category}: the first argument is a class or its name.`);
}

/** Between Zenith's plain objects (Parse's JSON) and the SDK's classes. */
function converters(Parse: Any) {
  const isPlain = (v: unknown): v is Doc => {
    const proto = v && typeof v === "object" ? Object.getPrototypeOf(v) : undefined;
    return proto === Object.prototype || proto === null;
  };
  /** Parse Server's `parseObject`: dates, files and pointers of the parameters, at any depth; bytes stay. */
  const decode = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(decode);
    if (!isPlain(v)) return v;
    if (v.__type === "Date") return Object.assign(new Date(v.iso as string), v);
    if (v.__type === "File") return Parse.File.fromJSON(v);
    if (v.__type === "Pointer") {
      return Parse.Object.fromJSON({
        __type: "Pointer",
        className: v.className,
        objectId: v.objectId,
      });
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, decode(x)]));
  };
  const object = (className: string, nowRaw: Doc, beforeRaw?: Doc): Any => {
    const now = withParseAcl(nowRaw), before = beforeRaw && withParseAcl(beforeRaw);
    const o = Parse.Object.fromJSON({ ...before ?? now, className });
    if (before) {
      // What the client writes is pending on what was stored: `dirty()` and `dirtyKeys()` answer as in Parse Server.
      for (const k of new Set([...Object.keys(before), ...Object.keys(now)])) {
        if (FIXED.has(k) || same(before[k], now[k])) continue;
        now[k] === undefined ? o.unset(k) : o.set(k, decodeField(k, now[k]));
      }
    } else if (now.objectId === undefined) {
      const fresh = Parse.Object.fromJSON({ className });
      for (const [k, v] of Object.entries(now)) {
        if (!FIXED.has(k)) fresh.set(k, decodeField(k, v));
      }
      return fresh;
    }
    return o;
  };
  const decodeField = (k: string, v: unknown) =>
    k === "ACL" ? new Parse.ACL(v) : Parse._decode(k, v);
  const encode = (v: unknown) => Parse._encode(v);

  return {
    object,
    params: (params: Doc) => decode(params ?? {}) as Doc,
    result: encode,
    /** The parameters of the app's config. */
    config: (params: Doc) =>
      Object.assign(new Parse.Config(), {
        attributes: Object.fromEntries(
          Object.entries(params).map(([k, v]) => [k, Parse._decode(k, v)]),
        ),
      }),
    /** An object as it is stored: its JSON without what only says what it is. */
    stored: (o: Any): Doc => {
      const { className: _c, __type: _t, ...json } = o._toFullJSON();
      return json;
    },
    /** What a `beforeSave` left pending, on Zenith's own object. */
    changes: (o: Any, target: Doc): void => {
      for (const k of o.dirtyKeys().filter((k: string) => !k.includes("."))) {
        if (FIXED.has(k)) continue;
        const v = o.get(k);
        if (v instanceof Parse.Relation) {
          throw new Error(
            `beforeSave ${o.className}: the relation "${k}" cannot change here; do it in afterSave.`,
          );
        }
        if (v === undefined) delete target[k];
        else target[k] = encodeStored(Parse, v);
      }
    },
    query: (className: string, q: Doc = {}): Any => {
      const json: Doc = {};
      for (const k of QUERY_KEYS) if (q[k] !== undefined && q[k] !== "") json[k] = q[k];
      return Parse.Query.fromJSON(className, { where: {}, ...json });
    },
    queryChanges: (className: string, q: Any, target: Doc): void => {
      if (q.className !== className) {
        throw new Error(`beforeFind ${className} left a query on ${q.className}.`);
      }
      const json = q.toJSON();
      const odd = UNSUPPORTED_QUERY.filter((k) => json[k] !== undefined);
      if (odd.length) {
        throw new Error(`beforeFind ${className}: Zenith does not take ${odd.join(", ")} here.`);
      }
      for (const k of QUERY_KEYS) json[k] === undefined ? delete target[k] : target[k] = json[k];
      target.where ??= {};
    },
    /** The caller with their stored profile, as Parse Server gives it. */
    user: async (who: Any): Promise<Any> => {
      if (!who?.objectId) return undefined;
      const profile = await profileOf(String(who.objectId)) ?? { objectId: who.objectId };
      const user = Parse.Object.fromJSON({ ...profile, className: "_User" });
      user.getSessionToken = () => CALLER_SESSION;
      return user;
    },
  };
}

/** Fields the server writes: a trigger sees them and cannot change them. */
const FIXED = new Set(["objectId", "createdAt", "updatedAt", "className", "__type"]);

/** `doc` with its ACL as the SDK reads it: a trigger of Zenith gets it as it is stored (`r`, `w`). */
function withParseAcl(doc: Doc): Doc {
  if (!doc.ACL || typeof doc.ACL !== "object") return doc;
  return {
    ...doc,
    ACL: Object.fromEntries(
      Object.entries(doc.ACL as Record<string, Any>).map(([who, p]) => [who, {
        ...(p?.r || p?.read ? { read: true } : {}),
        ...(p?.w || p?.write ? { write: true } : {}),
      }]),
    ),
  };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A value as it is stored: another object, as its pointer. */
function encodeStored(Parse: Any, v: Any): unknown {
  if (v instanceof Parse.Object) return v.toPointer();
  if (Array.isArray(v)) return v.map((x) => encodeStored(Parse, x));
  return Parse._encode(v);
}
