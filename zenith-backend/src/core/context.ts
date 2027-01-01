/**
 * @module @zenith/core/context
 *
 * The request Cloud Code runs in: the app, the caller's auth and whether it holds the master key. The router opens it
 * for every request it dispatches (core/router.ts), so `Zen.DB`, triggers and functions see the app and the user of
 * the request that reached them, across every `await`.
 *
 * The router never sets `masterKey`: as in Parse Server, a Cloud Code query does not inherit the caller's master key;
 * it asks for it with `useMasterKey`. An app also boots inside a context of its own (`job: "boot"`), which its timers
 * and its Cloud Code's inherit. Code that runs outside any context gets the only app there is (core/app-scope.ts).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { CellErrorInfo } from "../traits/cells/portable.ts";
import type { Device } from "./device.ts";
import type { ZenithAuthContext, ZenithPrincipal, ZenithRequestContext } from "./types.ts";

export interface ZenithContext {
  appId: string;
  auth?: ZenithAuthContext;
  masterKey?: boolean;
  /** The request's customer (multiTenant), so `Zen.Cloud.run` keeps it. */
  tenantId?: string;
  /** Who made the request, so `Zen.Cloud.run` keeps it. */
  principal?: ZenithPrincipal;
  /** The browser and system the request comes from, for the session a sign-in opens. */
  device?: Device;
  /** Where the request comes from, for the calls its Cloud Code makes to the app (core/in-process.ts). */
  client?: { ip?: string; source?: ZenithRequestContext["clientIpSource"] };
  /** Set while a job runs (its name): not a request, so `Zen.Cloud.run` may name a customer. */
  job?: string;
  /** Set while a server boots and while shared Cloud Code loads: what is registered then is every app's. */
  everyApp?: boolean;
  /**
   * Set while an inbound route's tenantFrom runs, before there is a customer. It only restricts (no delivery claim
   * there), so inheriting it is harmless.
   */
  inboundUnverified?: boolean;
  /**
   * Set when a function chain started at a function an API key invoked (`POST /functions/:name`, MCP `tools/call`):
   * that key's scopes, which every `Zen.Cloud.run` of the chain must cover. Triggers, custom routes, LiveQuery and
   * event handlers never start one, and event handlers never inherit it.
   */
  keyChain?: { readonly scopes: readonly string[] };
  /** How many `Zen.Cloud.run` calls deep this code runs. */
  runDepth?: number;
  /** How many `Zen.Events.emit` handlers deep this code runs (core/cloud-events.ts). */
  eventDepth?: number;
  /**
   * The micro-app whose code runs (`Zen.Apps.define`, by its `functions`): set around a function or a job of a
   * micro-app, so `Zen.Events.emit` knows who emits and refuses another app's event names.
   */
  microApp?: string;
  /**
   * The agent run a session's turn belongs to: what its tools get as `ctx`. It travels with the context because the
   * session is a cell, in this process or on workerd, and the turn comes back from there.
   */
  agentRun?: Readonly<Record<string, unknown>>;
}

export const zenithContext = new AsyncLocalStorage<ZenithContext>();

/** Until when the running event of a local cell may use its bindings. */
export interface CellDeadline {
  /** In ms since the epoch. It moves while the WebSocket the event opened is renewed (renewal.ts). */
  until: number;
  /** Why it ended before. */
  ended?: CellErrorInfo;
}

export const cellDeadline: AsyncLocalStorage<CellDeadline> = new AsyncLocalStorage();

/**
 * Runs a request of the network with nobody's context but its app, until the router opens the request's own. In Deno
 * 2.9, an `import()` made inside an `AsyncLocalStorage` leaves its context to the requests that arrive later: without
 * this, one that loads an SDK from a cell would make them all part of that cell's call. For the same reason, what is
 * imported while an app boots is imported through here.
 */
export const asRequest = <T>(fn: () => T, appId?: string): T =>
  zenithContext.run(
    // The engine's own work (gates, authentication), as the server: never a request of nobody.
    (appId ? { appId, job: "request" } : undefined) as never,
    () => cellDeadline.run(undefined as never, fn),
  );
