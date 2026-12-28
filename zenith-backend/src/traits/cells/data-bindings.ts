/**
 * @module @zenith/traits/cells/data-bindings
 *
 * The bindings of data of a cell class (`r2:<NAME>`, `d1:<NAME>`, `workflow:<NAME>`), from its grants, on both runtimes. Every operation goes to Zenith,
 * which reads the grant again in `cells.grants` (data-ops.ts): this only says what `env` shows.
 */
import { D1_SOURCE, d1Database } from "./d1.ts";
import { WORKFLOW_SOURCE, workflowBinding } from "./workflow.ts";
import { type CellStreamCall, R2_SOURCE, r2Bucket } from "./r2.ts";

/** The part of a cell's `env` that comes from its grants of data. */
export function dataBindings(
  grants: readonly string[],
  call: (op: string, args: unknown[]) => Promise<unknown>,
  stream: CellStreamCall,
): Record<string, unknown> {
  const env: Record<string, unknown> = {};
  for (const grant of grants) {
    const [kind, name] = grant.split(/[:/]/);
    if (kind === "r2") env[name] = r2Bucket(name, call, stream);
    if (kind === "d1") env[name] = d1Database(name, call);
    if (kind === "workflow") env[name] = workflowBinding(name, call);
  }
  return env;
}

/** Their code as JavaScript, for the workerd project. */
export const DATA_SOURCE: string = [R2_SOURCE, D1_SOURCE, WORKFLOW_SOURCE, String(dataBindings)]
  .join("\n");
