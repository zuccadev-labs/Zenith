/**
 * @module @zenith/traits/cells/data-ops
 *
 * What the bindings of data of a cell (data-bindings.ts) do in Zenith, once its grants allow it: an `r2:<NAME>` or
 * `r2:<NAME>/<prefix>` grant is the only way to a bucket, whatever name the cell asks for.
 */
import { zenithContext } from "../../core/context.ts";
import { ZenithErrors } from "../../core/errors.ts";
import type { CellOp } from "./bindings.ts";
import { R2Store, type R2StoreDeps } from "./r2-store.ts";
import { CellError } from "./types.ts";

/** What the bindings of data use of the engine. */
export interface DataDeps extends R2StoreDeps {
  /** The app. */
  appId: () => string;
}

/** Runs the operations of data of an app's cells. */
export interface DataOps {
  /** Runs `o` in the current context. `body`: the content it brings, when it came by the way of the contents. */
  run(
    o: CellOp,
    body?: ReadableStream<Uint8Array> | null,
  ): Promise<{ value: unknown; body?: ReadableStream<Uint8Array> }>;
  /** Deletes what a customer has, and answers how many objects. */
  eraseTenant(tenantId: string): Promise<number>;
}

/** The operations whose content travels apart. */
const STREAMED = ["r2.get", "r2.put", "r2.part"];

/** The operations of data over `deps`. */
export function createDataOps(deps: DataDeps): DataOps {
  const r2 = new R2Store(deps);
  return {
    async run(o, body) {
      const [kind, method] = o.op.split(".");
      const [name, ...args] = o.args;
      if (kind !== "r2") throw new CellError("bad_request", `no operation "${o.op}"`);
      const own = `${kind}:${name}`;
      const grant = o.grants.find((g) => g === own || g.startsWith(`${own}/`));
      if (typeof name !== "string" || name.includes("/") || !grant) {
        throw ZenithErrors.forbidden(`${o.cls} has no "${own}" grant (cells.grants.${o.cls})`);
      }
      if (STREAMED.includes(o.op) !== (body !== undefined)) {
        throw new CellError("bad_request", `${o.op}: contents go by their own route`);
      }
      const space = {
        appId: deps.appId(),
        tenant: zenithContext.getStore()?.tenantId,
        bucket: name,
        prefix: grant.slice(own.length + 1),
      };
      return await r2.run(method, space, args, body ?? null);
    },
    eraseTenant: (tenantId) => r2.eraseTenant(tenantId),
  };
}
