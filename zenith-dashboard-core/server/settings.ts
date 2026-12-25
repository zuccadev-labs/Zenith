/**
 * The dashboard's settings kept in Zenith (`apps[].config.className`), in the rows Parse Dashboard writes: `appId`,
 * `key`, and the value in the field of its type. Views and charts run with master access, so only what this server
 * wrote counts: each row carries its signature, and one without it, or changed since, is not used. The class is closed
 * to the app's clients and to the proxy as well, but rules, hooks and Cloud Code can write in any class.
 */
import { type DashboardApp, maySetForAll } from "./config.ts";
import { safeEqual } from "./passwords.ts";
import { answer, callZenith, type Credential, masked } from "./proxy.ts";

/** Parse Dashboard's names, and where each operator's own go. */
const KEY = /^(views\.view|browser\.filters\.filter|browser\.graphs\.graph)\.[\w-]{1,100}$/;
const OWN_KEY = /^(browser\.columns\.(class|pointer)|settings\.keyboard\.binding)\.\w{1,100}$/;
const TYPES = ["bool", "string", "number", "array", "object"] as const;
const FIELDS = {
  appId: "String",
  key: "String",
  operator: "String",
  bool: "Boolean",
  string: "String",
  number: "Number",
  array: "Array",
  object: "Object",
  signature: "String",
};
/** What Zenith gives to every class. */
const EVERY_CLASS = ["objectId", "createdAt", "updatedAt", "ACL"];
/** The most rows read; far more than an operator's list can show. */
const MOST = 1000;
export const MAX_SETTING = 100 * 1024;

const fail = (status: number, error: string, extra = {}) => Response.json({ error, ...extra }, { status });
const typeOf = (v: unknown): (typeof TYPES)[number] =>
  typeof v === "boolean"
    ? "bool"
    : typeof v === "number"
    ? "number"
    : typeof v === "string"
    ? "string"
    : Array.isArray(v)
    ? "array"
    : "object";

type Row = Record<string, unknown> & { objectId: string; key: string };

export interface SettingsRequest {
  app: DashboardApp & { config: { className: string } };
  user: string;
  readOnly: boolean;
  signal: AbortSignal;
  /** Signs with a key of this server, the same in every replica. */
  sign: (text: string) => Promise<string>;
}

/** A value as it is signed: the database may give its keys back in another order, and its dates in another form. */
function canonical(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canonical);
  if (!v || typeof v !== "object") return v;
  const o = v as Record<string, unknown>;
  if (o.__type === "Date" && typeof o.iso === "string" && !Number.isNaN(Date.parse(o.iso))) {
    return { date: new Date(o.iso).toISOString() };
  }
  return { o: Object.keys(o).sort().map((k) => [k, canonical(o[k])]) };
}
const signatureOf = (r: SettingsRequest, key: string, operator: string | null, value: unknown): Promise<string> =>
  r.sign(JSON.stringify([r.app.appId, key, operator, canonical(value)]));

/** Whether the class lets the app's own clients do something to its rows. */
const isOpen = (clp: Record<string, unknown> | undefined): boolean =>
  !clp || ["find", "get", "count", "create", "update", "delete", "addField"].some((op) =>
    Object.keys((clp[op] ?? { "*": true }) as object).length > 0
  ) ||
  ["readUserFields", "writeUserFields"].some((k) =>
    (clp[k] as unknown[] | undefined)?.length
  );

function client({ app, user, readOnly, signal }: SettingsRequest) {
  const credential: Credential = { kind: "master", user, readOnly };
  return (method: string, path: string, body?: unknown) =>
    callZenith(app, path, credential, {
      method,
      headers: new Headers({ "content-type": "application/json" }),
      body: body === undefined ? null : JSON.stringify(body),
      signal,
    });
}

/** "missing" when the class is not there yet, a response when it cannot be used, or null when it can. */
async function check(call: ReturnType<typeof client>, className: string): Promise<Response | "missing" | null> {
  const res = await call("GET", `/schemas/${className}`);
  if (!res.ok) {
    const text = await res.clone().text();
    if (/"code":\s*103\b/.test(text)) return "missing";
    return await answer(res);
  }
  const { classLevelPermissions, fields = {} } = await res.json();
  const more = Object.keys(fields).filter((f) => !EVERY_CLASS.includes(f));
  if (more.length && !(fields.appId?.type === "String" && fields.key?.type === "String")) {
    return fail(409, `${className} is a class of the app: give config.className a name of its own.`, {
      reason: "settings_taken",
    });
  }
  if (!isOpen(classLevelPermissions)) return null;
  return fail(
    409,
    `The app's clients can reach the class ${className}: close all its permissions, then it can hold these settings.`,
    {
      reason: "settings_open",
    },
  );
}

/**
 * `{ shared, mine }`, each by key: what everyone sees, and what only this operator does. Who may change the shared ones
 * also gets in `unsigned` the ones this server did not write, such as Parse Dashboard's: saving one is what trusts it.
 */
export async function readSettings(r: SettingsRequest): Promise<Response> {
  const call = client(r);
  const { className } = r.app.config;
  const bad = await check(call, className);
  if (bad instanceof Response) return bad;
  const out = { shared: {} as Record<string, unknown>, mine: {} as Record<string, unknown> };
  const unsigned: Record<string, unknown> = {};
  if (!bad) {
    const where = { appId: r.app.appId, $or: [{ operator: { $exists: false } }, { operator: r.user }] };
    const res = await call(
      "GET",
      `/classes/${className}?order=createdAt&limit=${MOST}&where=${encodeURIComponent(JSON.stringify(where))}`,
    );
    if (!res.ok) return await answer(res);
    for (const row of (await res.json()).results as Row[]) {
      const value = TYPES.map((t) => row[t]).find((v) => v !== undefined && v !== null);
      const own = row.operator === r.user;
      if (value === undefined || typeof row.key !== "string" || !(own ? OWN_KEY : KEY).test(row.key)) continue;
      const good = await signatureOf(r, row.key, own ? r.user : null, value);
      if (typeof row.signature === "string" && await safeEqual(row.signature, good)) {
        out[own ? "mine" : "shared"][row.key] = value;
      } else if (!own && !row.user) unsigned[row.key] = value;
    }
  }
  const more = maySetForAll(r.app, r.readOnly, r.user)
    ? { unsigned: Object.fromEntries(Object.entries(unsigned).filter(([k]) => !(k in out.shared))) }
    : {};
  return new Response(masked(JSON.stringify({ ...out, ...more })), {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}

/** Saves a setting, or deletes it when its value is null. */
export async function writeSetting(r: SettingsRequest, body: Record<string, unknown> | null): Promise<Response> {
  const { key, value = null } = body ?? {};
  const own = typeof key === "string" && OWN_KEY.test(key);
  if (!own && !(typeof key === "string" && KEY.test(key))) return fail(400, "This is not a setting of the dashboard.");
  if (r.readOnly) return fail(403, "Your dashboard user is read-only.", { reason: "dashboard" });
  if (!own && !maySetForAll(r.app, r.readOnly, r.user)) {
    return fail(403, "Your dashboard user may not change what everyone shares.", { reason: "dashboard" });
  }
  const call = client(r);
  const { className } = r.app.config;
  const bad = await check(call, className);
  if (bad instanceof Response) return bad;
  if (bad === "missing") {
    if (value === null) return Response.json({});
    const none = Object.fromEntries(
      ["find", "get", "count", "create", "update", "delete", "addField"].map((op) => [op, {}]),
    );
    const made = await call("POST", `/schemas/${className}`, {
      className,
      fields: Object.fromEntries(Object.entries(FIELDS).map(([name, type]) => [name, { type }])),
      classLevelPermissions: none,
    });
    // Someone else may have just made it: what counts is how it is now.
    await made.body?.cancel();
    const now = await check(call, className);
    if (now) return now instanceof Response ? now : fail(502, `The class ${className} could not be created.`);
  }
  const where = { appId: r.app.appId, key, operator: own ? r.user : { $exists: false } };
  const found = await call(
    "GET",
    `/classes/${className}?order=createdAt&keys=key&where=${encodeURIComponent(JSON.stringify(where))}`,
  );
  if (!found.ok) return await answer(found);
  const rows = (await found.json()).results as Row[];
  const last = value === null ? undefined : rows.pop();
  for (const { objectId } of rows) {
    const gone = await call("DELETE", `/classes/${className}/${objectId}`);
    if (!gone.ok && gone.status !== 404) return await answer(gone);
    await gone.body?.cancel();
  }
  if (value === null) return Response.json({});
  const typed = { [typeOf(value)]: value, signature: await signatureOf(r, key, own ? r.user : null, value) };
  const saved = last
    ? await call("PUT", `/classes/${className}/${last.objectId}`, {
      ...Object.fromEntries(TYPES.map((t) => [t, { __op: "Delete" }])),
      ...typed,
    })
    : await call("POST", `/classes/${className}`, {
      appId: r.app.appId,
      key,
      ...(own ? { operator: r.user } : {}),
      ACL: {},
      ...typed,
    });
  if (!saved.ok) return await answer(saved);
  await saved.body?.cancel();
  return Response.json({});
}
