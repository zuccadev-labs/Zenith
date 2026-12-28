/**
 * @module @zenith/traits/cells/grant
 *
 * Whose work a cell does, and the credential a workerd cell calls Zenith back with.
 *
 * - **Grants:** `cells.grants` lists, per cell class, the bindings it gets; a class that is not there gets none.
 * - **Call context** ({@linkcode mintContext}): every call to a cell on workerd carries, signed by Zenith, the app, the
 *   customer and the user it was made for, during {@linkcode GRANT_TTL_MS}. A call back presents it with a signature
 *   of its own per class, so what one class holds does not open another's bindings.
 * - **Alarms** run with no call, so no context: the cell keeps a *ticket* (the app and the customer that armed it).
 *   Alone it opens nothing. The generated entry signs, with the deployment's `ZENITH_CELLS_TOKEN`, a credential of
 *   one minute over it ({@linkcode alarmCredential}).
 *
 * It is not `Zen-Internal-Token`: that one is the master key of the app, on every route.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { type ZenithContext, zenithContext } from "../../core/context.ts";
import {
  fromBase64Url,
  hmacSha256,
  timingSafeEqualString,
  toBase64Url,
} from "../../core/crypto.ts";
import { ZenithErrors } from "../../core/errors.ts";
import { TENANT_ID_PATTERN } from "../../security/tenant-acl.ts";
import type { CellErrorInfo } from "./portable.ts";
import { CellError } from "./types.ts";

/** How long a call's identity lasts, at most and by default (`cells.identityMs`): a cell calls Zenith within it, whatever runtime it is on. */
export const GRANT_TTL_MS = 5 * 60_000;
/** The header of a call back. */
export const GRANT_HEADER = "Zen-Cells-Grant";

/** Until when the running event of a local cell may use its bindings. */
export interface CellDeadline {
  /** In ms since the epoch. It moves while the WebSocket the event opened is renewed (renewal.ts). */
  until: number;
  /** Why it ended before. */
  ended?: CellErrorInfo;
}
export const cellDeadline: AsyncLocalStorage<CellDeadline> = new AsyncLocalStorage();

/** What a call takes to a workerd cell: who it is for (`p`), a signature per class (`m`) and the alarm ticket (`t`). */
export interface CellCallContext {
  /** The signed payload. Absent in an alarm. */
  p?: string;
  /** The signature of `p` for each class with grants. */
  m?: Record<string, string>;
  /** The ticket of an alarm armed during this call. */
  t: string;
  /** Why the identity ended before its time: the WebSocket it was renewed for lost it (renewal.ts). */
  ended?: CellErrorInfo;
}

type Identity = Omit<ZenithContext, "appId">;

const GRANT = /^(db|db:server|ai|agents|(function|kv|queue):.+)$/;
const NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const RESERVED = ["DB", "AI", "FUNCTIONS", "AGENT_RUNTIME", "ZENITH", "ZENITH_CELLS_TOKEN"];

/** Checks `cells.grants` when it is configured: a typo stops the boot instead of leaving a cell without a binding. */
export function checkGrants(
  grants: Readonly<Record<string, readonly string[]>> = {},
  taken: readonly string[] = [],
): void {
  for (const [binding, list] of Object.entries(grants)) {
    const bad = (why: string) => new CellError("bad_request", `cells.grants.${binding}: ${why}`);
    if (!NAME.test(binding) || !Array.isArray(list)) throw bad("a list per cell binding");
    const names = new Set<string>();
    for (const grant of list) {
      if (typeof grant !== "string" || !GRANT.test(grant)) {
        throw bad(
          `"${grant}" is not db, db:server, ai, agents, function:<name>, kv:<NAME> nor queue:<NAME>`,
        );
      }
      const [kind, name] = grant.split(/:(.*)/s);
      if (kind !== "kv" && kind !== "queue") continue;
      if (!NAME.test(name) || RESERVED.includes(name) || taken.includes(name) || names.has(name)) {
        throw bad(`"${name}" is not a name for a binding, or something else already has it`);
      }
      names.add(name);
    }
  }
}

const b64 = (value: unknown) => toBase64Url(new TextEncoder().encode(JSON.stringify(value)));
// deno-lint-ignore no-explicit-any
const unb64 = (text: string): any => JSON.parse(new TextDecoder().decode(fromBase64Url(text)));
const mac = async (key: string | Uint8Array, text: string) =>
  toBase64Url(await hmacSha256(key, text));

/** The key of an app's grants, derived from its master key: every replica has it, and it changes with it. */
export const grantKey = (masterKey: string, appId: string): Promise<Uint8Array> =>
  hmacSha256(masterKey, `zenith-cells-grant\0${appId}`);

/** What a turn's tools read of the run's `ctx`: never its session token, headers or parameters. */
const RUN_FIELDS = [
  ...["master", "masterKey", "readOnly", "user", "tenantId", "requestedTenantId", "principal"],
  ...["limited", "notify", "appId", "actor"],
];
function agentRunOf(run: ZenithContext["agentRun"]): ZenithContext["agentRun"] {
  if (!run) return undefined;
  const key = run.apiKey as { id?: string } | undefined;
  return {
    ...Object.fromEntries(RUN_FIELDS.filter((k) => run[k] !== undefined).map((k) => [k, run[k]])),
    ...(key ? { apiKey: { id: key.id } } : {}),
  };
}

/** What of the running context goes with the call. A field that is not here does not reach the cell's calls back. */
function identityOf(store: ZenithContext | undefined): Identity | null {
  if (!store) return null; // boot or a timer: the server, as Zen.DB takes it
  const { auth, masterKey, tenantId, principal, job, inboundUnverified, keyChain } = store;
  const { runDepth, eventDepth, microApp } = store;
  return {
    ...(auth
      ? {
        auth: {
          userId: auth.userId,
          roles: auth.roles,
          groups: auth.groups,
          scope: auth.scope,
          via: auth.via,
          app: auth.app,
          mfa: auth.mfa,
          authTime: auth.authTime,
        },
      }
      : {}),
    ...{ masterKey, tenantId, principal, job, inboundUnverified, keyChain },
    ...{ runDepth, eventDepth, microApp, agentRun: agentRunOf(store.agentRun) },
  };
}

/** The context of a call to a workerd cell, for the running request, good for `ttlMs`. `classes`: the ones with grants. */
export async function mintContext(
  key: Uint8Array,
  appId: string,
  classes: readonly string[],
  ttlMs: number = GRANT_TTL_MS,
): Promise<CellCallContext> {
  const now = Date.now();
  const store = zenithContext.getStore();
  const p = b64({ app: appId, exp: now + ttlMs, who: identityOf(store) });
  const m: Record<string, string> = {};
  for (const cls of classes) m[cls] = await mac(key, `call\0${p}\0${cls}`);
  const ticket = b64({ app: appId, tenant: store?.tenantId });
  return { p, m, t: `${ticket}.${await mac(key, `alarm\0${ticket}`)}` };
}

/**
 * The credential of a call back from an alarm: `ticket` signed with the deployment's token, for `cls` and one minute.
 * The generated entry does the same in workerd.
 */
export async function alarmCredential(token: string, ticket: string, cls: string): Promise<string> {
  const p = b64({ exp: Date.now() + 60_000, t: ticket });
  return `za1.${p}.${cls}.${await mac(token, `zenith-cells-alarm\0${p}\0${cls}`)}`;
}

/** Who a call back runs as. */
export interface GrantedCall {
  /** The binding of the class that calls. */
  cls: string;
  /** The context it runs in. */
  context: ZenithContext;
}

/** The call `credential` allows on `appId`, or a 401. `token` is the deployment's, for alarms. */
export async function verifyGrant(
  credential: string | null,
  o: { key: Uint8Array; appId: string; token: string; now?: number },
): Promise<GrantedCall> {
  const now = o.now ?? Date.now();
  const refused = () =>
    ZenithErrors.unauthorized("a cell's grant is required, and this is not one");
  const live = (exp: unknown) => typeof exp === "number" && exp > now;
  const [kind, p, cls, sign, ...rest] = (credential ?? "").split(".");
  if (!sign || rest.length || !NAME.test(cls)) throw refused();
  if (kind === "zc1") {
    if (!await timingSafeEqualString(sign, await mac(o.key, `call\0${p}\0${cls}`))) throw refused();
    const { app, exp, who } = unb64(p);
    if (app !== o.appId) throw refused();
    if (!live(exp)) throw ZenithErrors.unauthorized("the cell's grant has expired");
    return { cls, context: { ...(who ?? { job: "cells" }), appId: o.appId } };
  }
  if (kind !== "za1") throw refused();
  if (!await timingSafeEqualString(sign, await mac(o.token, `zenith-cells-alarm\0${p}\0${cls}`))) {
    throw refused();
  }
  const { exp, t } = unb64(p);
  if (!live(exp) || exp > now + GRANT_TTL_MS) {
    throw ZenithErrors.unauthorized("the cell's grant has expired (check the clocks)");
  }
  const [ticket, own, ...more] = String(t).split(".");
  if (
    more.length || !await timingSafeEqualString(own ?? "", await mac(o.key, `alarm\0${ticket}`))
  ) {
    throw refused();
  }
  const { app, tenant } = unb64(ticket);
  if (app !== o.appId) throw refused();
  return { cls, context: alarmContext(o.appId, cls, tenant) };
}

/** An alarm runs as the server, in the customer of the call that armed it: never as the user of that call. */
export function alarmContext(appId: string, cls: string, tenantId: unknown): ZenithContext {
  return {
    appId,
    job: `cells.alarm:${cls}`,
    ...(typeof tenantId === "string" && TENANT_ID_PATTERN.test(tenantId) ? { tenantId } : {}),
  };
}
