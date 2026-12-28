/**
 * @module @zenith/traits/cells/cron-cell
 *
 * The cron triggers of the cells (`cells.crons`): one cell of the app keeps them all and its alarm is the next one, so
 * several replicas arm them and each fires once. A workflow gets a new instance, whose id comes from the time, and a
 * cell class a call to `scheduled()` in its cell `cron`.
 *
 * On `local` each process has its own cells, so the database also says who fires each time (`claim`).
 */
import { CRON_SOURCE, nextCron, parseCron } from "../../core/cron.ts";
import type { CellEnv, DurableObjectState } from "./types.ts";

/** The internal cell class of the cron triggers. */
export const CRON_CELL_CLASS = "ZenithCron";

/** What `scheduled()` gets, as Cloudflare's `ScheduledController`. */
export interface CellScheduledEvent {
  /** Always `scheduled`. */
  type: "scheduled";
  /** The expression. */
  cron: string;
  /** When it had to run, in milliseconds. */
  scheduledTime: number;
}

/** A trigger. */
export interface CellCron {
  /** The binding of the cell class, or the name of the workflow. */
  binding: string;
  /** Five fields, in UTC. */
  cron: string;
}

// deno-lint-ignore no-explicit-any
type Any = any;

// It also runs in workerd, copied into its project (CRON_CELL_SOURCE), as portable.ts.

/** The cell of the cron triggers. Portable: `env` has the cells it calls, by their bindings. */
export class ZenithCronCell {
  #ctx: DurableObjectState;
  #env: CellEnv;
  /** The triggers of `ctx`. */
  constructor(ctx: DurableObjectState, env: CellEnv) {
    this.#ctx = ctx;
    this.#env = env;
  }
  #target(binding: string): { cells: Any; workflow: boolean } {
    const workflow = this.#env[`__ZenithWF_${binding}`];
    return { cells: workflow ?? this.#env[binding], workflow: workflow !== undefined };
  }
  /** Makes `list` the triggers of the app. The ones it already had keep their next time. */
  async arm(list: CellCron[]): Promise<void> {
    for (const { binding } of list) {
      if (!this.#target(binding).cells) {
        throw new Error(`cells.crons.${binding}: no class nor workflow has that binding`);
      }
    }
    const { kv } = this.#ctx.storage;
    if (!kv.get("owner")) kv.put("owner", crypto.randomUUID());
    const old: Any[] = kv.get("crons") ?? [];
    const now = Date.now();
    await this.#keep(list.map(({ binding, cron }) => ({
      ...{ binding, cron },
      next: old.find((o) => o.binding === binding && o.cron === cron)?.next ??
        nextCron(parseCron(cron), now),
    })));
  }
  async #keep(list: Any[]) {
    const { storage } = this.#ctx;
    storage.kv.put("crons", list);
    const next = Math.min(...list.map((c) => c.next));
    if (Number.isFinite(next)) await storage.setAlarm(next);
    else await storage.deleteAlarm();
  }
  /** Fires the ones whose time has come, once each, however late. */
  async alarm(): Promise<void> {
    const { storage } = this.#ctx;
    const now = Date.now();
    const due = (storage.kv.get<Any[]>("crons") ?? []).filter((c) => c.next <= now);
    // If this server stops halfway, another alarm fires them again.
    await storage.setAlarm(now + 30_000);
    await Promise.all(due.map(async ({ binding, cron, next }) => {
      try {
        const claim = this.#env.CLAIM as Any;
        if (claim && !await claim(storage.kv.get("owner"), binding, cron, next)) return;
        const { cells, workflow } = this.#target(binding);
        const schedule = { cron, scheduledTime: next };
        if (!workflow) {
          return await cells.getByName("cron").scheduled({ type: "scheduled", ...schedule });
        }
        const hash = Array.from(cron as string)
          .reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36);
        const id = `cron-${next}-${hash}`;
        // False when it is there already: it was fired before this server stopped.
        await cells.getByName(`wf:${id}`).create(null, { id, schedule });
      } catch (e) {
        console.error(`[cells] cron ${cron} of ${binding}: ${(e as Error)?.message ?? e}`);
      }
    }));
    // Read again: they may have been armed meanwhile.
    await this.#keep((storage.kv.get<Any[]>("crons") ?? []).map((c) => ({
      ...c,
      next: c.next <= now ? nextCron(parseCron(c.cron), Date.now()) : c.next,
    })));
  }
}

/** The code of the cron triggers as JavaScript, for the workerd project. */
export const CRON_CELL_SOURCE: string = [CRON_SOURCE, String(ZenithCronCell)].join("\n");
