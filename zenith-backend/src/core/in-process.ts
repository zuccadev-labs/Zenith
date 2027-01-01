/**
 * @module @zenith/core/in-process
 *
 * Calls an app's own routes from its Cloud Code without going out to the network, for the Parse SDK inside Cloud Code
 * (src/parse/mod.ts). The request runs through the same router, with its access rules, validators and triggers.
 *
 * It is trusted by a property only this module can write: its value is an object this module made and remembers, and
 * nothing that comes from the network becomes a property of a `Request`.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { type ZenithContext, zenithContext } from "./context.ts";
import { ZenithError, ZenithErrorCode } from "./errors.ts";

type Handler = (req: Request) => Promise<Response> | Response;

/** What is known of a call: whether it asked for the master key, and the client whose request runs the Cloud Code. */
interface Mark {
  readonly master: boolean;
  readonly client?: ZenithContext["client"];
}
const marks = new WeakSet<object>();
/** Enumerable, as `__socketAddr`: a request rebuilt on its way (parse-js-body.ts, body-limit.ts) keeps it. */
const MARK = "__zenithInProcess";
/** How many calls deep: a function that calls itself ends with an error instead of filling the memory. */
const MAX_DEPTH = 32;

const handlers = new Map<string, Handler>();
const depth = new AsyncLocalStorage<number>();

/** The mark of a request the app's own Cloud Code makes; undefined for any other. */
export function inProcess(req: Request): Mark | undefined {
  const mark = (req as unknown as Record<string, unknown>)[MARK];
  return mark && typeof mark === "object" && marks.has(mark) ? mark as Mark : undefined;
}

export const setAppHandler = (appId: string, handler: Handler): void =>
  void handlers.set(appId, handler);
export const forgetAppHandler = (appId: string): void => void handlers.delete(appId);

/** Sends `req` to the routes of `appId`, as its server when `master`. */
export async function callApp(appId: string, req: Request, master: boolean): Promise<Response> {
  const handler = handlers.get(appId);
  if (!handler) {
    throw new ZenithError(
      ZenithErrorCode.INTERNAL_SERVER_ERROR,
      `The app ${appId} is still starting: make this call from a function, a trigger or a job.`,
      500,
    );
  }
  const level = (depth.getStore() ?? 0) + 1;
  if (level > MAX_DEPTH) {
    throw new ZenithError(
      ZenithErrorCode.SCRIPT_FAILED,
      `More than ${MAX_DEPTH} nested calls: Cloud Code is calling itself.`,
      400,
    );
  }
  const mark: Mark = Object.freeze({ master, client: zenithContext.getStore()?.client });
  marks.add(mark);
  Object.defineProperty(req, MARK, { value: mark, enumerable: true });
  return await depth.run(level, () => handler(req));
}
