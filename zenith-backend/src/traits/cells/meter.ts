/**
 * @module @zenith/traits/cells/meter
 *
 * The requests Zenith makes to its cells, the same on both providers: `cells.limits` refuses the ones past a class's
 * limit, and the `observability` piece counts them. A request is an RPC or a `fetch()` (the one that opens a WebSocket
 * too); what happens among cells, their alarms and the messages of a WebSocket do not pass here.
 */
import { sha256Hex } from "../../core/crypto.ts";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { HTTP_DURATION_BUCKETS } from "../observability/observability.trait.ts";
import { cellDeadline } from "./grant.ts";
import { CellError, type DurableObjectId, type DurableObjectNamespace } from "./types.ts";

/** The limits of a class. */
export interface CellLimits {
  /** Requests to all the cells of the class, in a minute. */
  readonly requestsPerMinute?: number;
  /** Requests to each cell of the class, in a minute. */
  readonly requestsPerMinutePerCell?: number;
}

/** The other pieces the meter uses. */
export interface MeterDeps {
  /** Where the requests are counted for the limits: shared by the replicas with `rateLimit.store: "mongo"`. */
  ratelimit?: () => {
    limit(key: string, max: number, windowMs: number): Promise<
      { allowed: boolean; resetMs: number }
    >;
  } | undefined;
  /** The `metric-registry` of `observability`. */
  metrics?: () => {
    increment(name: string, labels: Record<string, string>): void;
    histogram(
      name: string,
      value: number,
      labels: Record<string, string>,
      buckets: readonly number[],
    ): void;
  } | undefined;
}

/** Checks `cells.limits` at boot. */
export function checkLimits(
  limits: Readonly<Record<string, CellLimits>> | undefined,
  deps: MeterDeps,
): void {
  for (const [binding, limit] of Object.entries(limits ?? {})) {
    for (const [name, max] of Object.entries(limit)) {
      const known = name === "requestsPerMinute" || name === "requestsPerMinutePerCell";
      if (!known || !Number.isSafeInteger(max) || max < 1) {
        throw new CellError("bad_request", `cells.limits.${binding}.${name}: ${max} is not valid`);
      }
    }
  }
  if (Object.keys(limits ?? {}).length && !deps.ratelimit?.()) {
    throw new CellError("bad_request", "cells.limits needs the rate limit piece");
  }
}

/** Counts a request against `limits`. The cell's own first: a busy one does not spend what its class has left. */
async function admit(
  o: { deps: MeterDeps; limits: CellLimits; appId: string; binding: string; id: string },
): Promise<void> {
  const { requestsPerMinute, requestsPerMinutePerCell } = o.limits;
  const key = `cells:${o.appId}:${o.binding}`;
  for (
    const [of, k, max] of [
      [
        "a cell",
        requestsPerMinutePerCell && `${key}:${await sha256Hex(o.id)}`,
        requestsPerMinutePerCell,
      ],
      ["all the cells", key, requestsPerMinute],
    ] as const
  ) {
    if (!k || !max) continue;
    const { allowed, resetMs } = await o.deps.ratelimit!()!.limit(k, max, 60_000);
    if (allowed) continue;
    throw new ZenithError(
      ZenithErrorCode.REQUEST_LIMIT_EXCEEDED,
      `The request limit of ${of} of ${o.binding} is ${max} per minute; try again in ${
        Math.ceil(resetMs / 1000)
      } s.`,
      429,
    );
  }
}

/** `ns` with its requests counted and limited, except the ones that a cell of this process makes. */
export function metered<T>(
  ns: DurableObjectNamespace<T>,
  o: { deps: MeterDeps; limits?: CellLimits; appId: string; binding: string; label: string },
): DurableObjectNamespace<T> {
  const request = async (kind: "rpc" | "fetch", id: string, run: () => Promise<unknown>) => {
    const metrics = o.deps.metrics?.();
    const count = (result: string) =>
      metrics?.increment("zenith_cells_requests_total", { class: o.label, kind, result });
    if (o.limits) {
      try {
        await admit({ ...o, limits: o.limits, id });
      } catch (e) {
        count("limited");
        throw e;
      }
    }
    const start = performance.now();
    let result = "error";
    try {
      const value = await run();
      result = "ok";
      return value;
    } finally {
      count(result);
      metrics?.histogram(
        "zenith_cells_request_duration_seconds",
        (performance.now() - start) / 1000,
        { class: o.label },
        HTTP_DURATION_BUCKETS,
      );
    }
  };
  // A named cell of workerd does not know its id here.
  const idOf = (id: DurableObjectId) => id.name ?? String(id);
  const wrap = (stub: object) =>
    new Proxy(stub, {
      get(target, name) {
        const value = Reflect.get(target, name);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) =>
          cellDeadline.getStore() ? value(...args) : request(
            name === "fetch" ? "fetch" : "rpc",
            idOf(Reflect.get(target, "id")),
            () => value(...args),
          );
      },
    });
  return {
    idFromName: (name) => ns.idFromName(name),
    idFromString: (id) => ns.idFromString(id),
    newUniqueId: (options) => ns.newUniqueId(options),
    get: (id) => wrap(ns.get(id) as object),
    getByName: (name) => wrap(ns.getByName(name) as object),
  } as DurableObjectNamespace<T>;
}
