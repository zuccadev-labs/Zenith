/**
 * Schema migration runner with up/down support and tracking of applied migrations per app.
 *
 * One replica at a time runs them: whoever starts takes a lease in the database, renews it while it works, and the
 * others wait for it and then find the migrations applied. The lease of a process that died runs out by itself. There
 * is no transaction around a migration: one that was cut half way runs again from its start.
 */
import { describeAnswers, describeBodies, listOf, object, oneOf } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrorCode } from "../../core/errors.ts";
import { whileClaimed } from "../../security/inbound-replay.ts";

/** How long the turn to run migrations lasts if its process dies; renewed while they run. */
const TURN_SECONDS = 60;
/** How often a replica that waits for another's migrations looks again. */
const WAIT_MS = 500;

/**
 * The migrations the engine and its pieces register. `rollback` never undoes them: this version of the engine needs the
 * data as they leave it, and the next boot would apply them again. A new one goes here (a test checks it).
 */
export const ENGINE_MIGRATIONS: ReadonlySet<string> = new Set([
  "002_parse_values_as_bson",
  "003_no_stored_passwords",
  "004_polygons_as_geojson",
  "calendar_001_owner_acl",
  "crm_001_owner_acl",
  "email_001_owner_acl",
  "erp_001_order_class",
  "erp_002_customer_acl",
  "favtags_001_tag_scope",
]);

/** Another process is running migrations, and the caller did not want to wait. */
class MigrationsBusyError extends Error {}

/** A schema migration the migrations piece runs once per app and tracks. */
export interface ZenithMigration {
  /** Unique name; applied migrations are recorded under it. */
  name: string;
  /** Applies the migration. */
  up: (db: any, schema: any) => Promise<void>;
  /** Reverts what `up` did. */
  down: (db: any, schema: any) => Promise<void>;
}

/**
 * @barrits-trait ZenithMigration
 * @barrits-summary ZenithMigration
 * @barrits-provides migrations, migration-runner, migration-routes
 * @barrits-consumes db, schema
 * @barrits-state registeredMigrations, appliedMigrations
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const MigrationTrait = createTraitDescriptor({
  name: "ZenithMigration",
  provides: ["migrations", "migration-runner", "migration-routes"],
  consumes: ["db", "schema"],
  state: ["registeredMigrations", "appliedMigrations"],
  runtimes: ["deno"],
  summary:
    "Schema migration runner with up/down support, one replica at a time, and tracking of applied migrations per app.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const schema = deps.traits["schema"];

    /** Runs `fn` when no other replica runs migrations, waiting for it unless `wait` is false. */
    const exclusive = async <T>(
      fn: (stillOurs: () => void) => Promise<T>,
      wait = true,
    ): Promise<T> => {
      for (let round = 0;; round++) {
        const turn = await whileClaimed(db, "migrations", "run", TURN_SECONDS, (lost) =>
          fn(() => {
            if (lost()) {
              throw new Error("the turn to run migrations was lost: the database did not answer");
            }
          }));
        if (turn.ran) return turn.result;
        if (!wait) throw new MigrationsBusyError("A migration run is already in progress.");
        if (round === 0) console.log("[Migration] Waiting for another process to finish its run");
        await new Promise((r) => setTimeout(r, WAIT_MS));
      }
    };

    const traitApi: any = {
      registeredMigrations: new Map<string, ZenithMigration>(),
      appliedMigrations: new Set<string>(),
      appliedAt: new Map<string, string>(),

      register: (migration: ZenithMigration) => {
        if (!migration.name) throw new Error("migration must have a name");
        if (typeof migration.up !== "function" || typeof migration.down !== "function") {
          throw new Error("migration must have up/down functions");
        }
        traitApi.registeredMigrations.set(migration.name, migration);
      },

      // A failed run also leaves a record (status "failed"): it does not count as applied.
      loadApplied: async () => {
        const records = await db.find("_Migration", {});
        traitApi.appliedMigrations.clear();
        traitApi.appliedAt.clear();
        for (const r of records) {
          if (r.status === "failed") continue;
          traitApi.appliedMigrations.add(r.name);
          // A record without `appliedAt` still says when it was written.
          const at = r.appliedAt ?? r.createdAt;
          if (at) traitApi.appliedAt.set(r.name, String(at));
        }
        return Array.from(traitApi.appliedMigrations);
      },

      getPending: (): ZenithMigration[] => {
        const pending: ZenithMigration[] = [];
        for (const [name, mig] of traitApi.registeredMigrations) {
          if (!traitApi.appliedMigrations.has(name)) pending.push(mig as ZenithMigration);
        }
        return pending;
      },

      runUp: async (name: string) => {
        const mig = traitApi.registeredMigrations.get(name) as ZenithMigration | undefined;
        if (!mig) throw new Error(`migration not registered: ${name}`);
        if (traitApi.appliedMigrations.has(name)) {
          console.log(`[Migration] Skipping already-applied: ${name}`);
          return { skipped: true, name };
        }
        const start = Date.now();
        try {
          await mig.up(db, schema);
          traitApi.appliedMigrations.add(name);
          await db.create("_Migration", {
            name,
            appliedAt: new Date().toISOString(),
            durationMs: Date.now() - start,
            status: "applied",
          });
          console.log(`[Migration] ✓ Applied: ${name} (${Date.now() - start}ms)`);
          return { applied: true, name, durationMs: Date.now() - start };
        } catch (e: any) {
          await db.create("_Migration", {
            name,
            appliedAt: new Date().toISOString(),
            status: "failed",
            error: e.message,
          }).catch(() => {});
          throw new Error(`migration ${name} failed: ${e.message}`);
        }
      },

      runDown: async (name: string) => {
        const mig = traitApi.registeredMigrations.get(name) as ZenithMigration | undefined;
        if (!mig) throw new Error(`migration not registered: ${name}`);
        if (!traitApi.appliedMigrations.has(name)) {
          console.log(`[Migration] Skipping not-applied: ${name}`);
          return { skipped: true, name };
        }
        const start = Date.now();
        try {
          await mig.down(db, schema);
          traitApi.appliedMigrations.delete(name);
          await db.delete("_Migration", { name });
          console.log(`[Migration] ✓ Reverted: ${name} (${Date.now() - start}ms)`);
          return { reverted: true, name, durationMs: Date.now() - start };
        } catch (e: any) {
          throw new Error(`migration ${name} down failed: ${e.message}`);
        }
      },

      /** Applies what is pending. `wait: false` throws when another process is running migrations. */
      migrate: async (options: { wait?: boolean } = {}) => {
        await traitApi.loadApplied();
        if (!traitApi.getPending().length) return { applied: 0, results: [] };
        return await exclusive(async (stillOurs) => {
          // Another replica may have applied them while this one waited.
          await traitApi.loadApplied();
          const pending = traitApi.getPending();
          pending.sort((a: ZenithMigration, b: ZenithMigration) => a.name.localeCompare(b.name));
          const results: any[] = [];
          for (const mig of pending) {
            stillOurs();
            results.push(await traitApi.runUp(mig.name));
          }
          return { applied: results.length, results };
        }, options.wait);
      },

      /** Reverts the last `steps` migrations of the project, the last one applied first; never the engine's own. */
      rollback: (steps: number = 1, options: { wait?: boolean } = {}) =>
        exclusive(async (stillOurs) => {
          await traitApi.loadApplied();
          const when = (name: string): string => traitApi.appliedAt.get(name) ?? "";
          const toRevert = [...traitApi.registeredMigrations.keys() as Iterable<string>]
            .filter((name) => traitApi.appliedMigrations.has(name) && !ENGINE_MIGRATIONS.has(name))
            .sort((a, b) => when(b).localeCompare(when(a)) || b.localeCompare(a))
            .slice(0, steps);
          const results: any[] = [];
          for (const name of toRevert) {
            stillOurs();
            results.push(await traitApi.runDown(name));
          }
          return { reverted: results.length, results };
        }, options.wait),

      status: async () => {
        await traitApi.loadApplied();
        return {
          registered: Array.from(traitApi.registeredMigrations.keys()),
          applied: Array.from(traitApi.appliedMigrations),
          pending: traitApi.getPending().map((m: ZenithMigration) => m.name),
        };
      },
    };

    // `zen migrate status|run|rollback`. Master only (no `access`): a migration changes the schema.
    // Only one run at a time, in any replica: a second request while one is running gets 409.
    const answered = async (fn: () => Promise<Response>): Promise<Response> => {
      try {
        return await fn();
      } catch (e) {
        const busy = e instanceof MigrationsBusyError;
        return Response.json({
          code: busy ? ZenithErrorCode.DUPLICATE_VALUE : 1,
          error: e instanceof Error ? e.message : String(e),
        }, { status: busy ? 409 : 500 });
      }
    };
    const statusBody = async () => {
      const st = await traitApi.status();
      const names = [...new Set<string>([...st.registered, ...st.applied])].sort();
      return {
        total: names.length,
        pending: st.pending.length,
        migrations: names.map((name) => ({
          name,
          status: traitApi.appliedMigrations.has(name) ? "applied" : "pending",
          registered: traitApi.registeredMigrations.has(name),
          engine: ENGINE_MIGRATIONS.has(name),
          ...(traitApi.appliedAt.get(name) ? { appliedAt: traitApi.appliedAt.get(name) } : {}),
        })),
      };
    };
    const migration_routes = [
      {
        method: "GET" as const,
        path: "/zen/migrations/status",
        readOnly: true,
        _openapi: {
          tag: "Schema",
          summary: "Migraciones registradas y si están aplicadas",
        },
        handler: async () => Response.json(await statusBody()),
      },
      {
        method: "POST" as const,
        path: "/zen/migrations/run",
        _openapi: {
          tag: "Schema",
          summary: "Aplica las migraciones pendientes",
          description: "Por orden de nombre.",
        },
        handler: () =>
          answered(async () => {
            const r = await traitApi.migrate({ wait: false });
            return Response.json({
              applied: r.results.filter((x: any) => x.applied).length,
              migrations: r.results.map((x: any) => ({
                name: x.name,
                status: x.applied ? "applied" : "skipped",
                ...(x.durationMs !== undefined ? { durationMs: x.durationMs } : {}),
              })),
            });
          }),
      },
      {
        method: "POST" as const,
        path: "/zen/migrations/rollback",
        _openapi: {
          tag: "Schema",
          summary: "Revierte las últimas migraciones aplicadas",
          description:
            "Solo las del proyecto, de la última aplicada hacia atrás; nunca las del motor (`engine: true` en el estado). Cuerpo: { steps }, 1 por defecto.",
        },
        handler: (req: Request) =>
          answered(async () => {
            let steps = 1;
            const text = await req.text();
            if (text.trim()) {
              let body: any;
              try {
                body = JSON.parse(text);
              } catch {
                return Response.json({ code: 107, error: "Invalid JSON body." }, { status: 400 });
              }
              if (body?.steps !== undefined) steps = body.steps;
            }
            if (!Number.isInteger(steps) || steps < 1 || steps > 100) {
              return Response.json({ code: 102, error: "steps: an integer from 1 to 100" }, {
                status: 400,
              });
            }
            const r = await traitApi.rollback(steps, { wait: false });
            return Response.json({
              reverted: r.results.filter((x: any) => x.reverted).length,
              migrations: r.results.map((x: any) => ({
                name: x.name,
                status: x.reverted ? "reverted" : "skipped",
              })),
            });
          }),
      },
    ];

    describeBodies(migration_routes, {
      "POST /zen/migrations/run": null,
      "POST /zen/migrations/rollback": object({
        steps: { type: "integer", minimum: 1, maximum: 100, default: 1 },
      }),
    });

    describeAnswers(migration_routes, {
      "GET /zen/migrations/status": object({
        total: "integer!",
        pending: "integer!",
        migrations: listOf(object({
          name: "string!",
          status: oneOf(["applied", "pending"]),
          registered: "boolean!",
          engine: "boolean!",
          appliedAt: "date",
        })),
      }),
      "POST /zen/migrations/run": object({
        applied: "integer!",
        migrations: listOf(object({
          name: "string!",
          status: oneOf(["applied", "skipped"]),
          durationMs: "number",
        })),
      }),
      "POST /zen/migrations/rollback": object({
        reverted: "integer!",
        migrations: listOf(object({ name: "string!", status: oneOf(["reverted", "skipped"]) })),
      }),
    });

    return {
      "migrations": traitApi,
      "migration-runner": traitApi,
      "migration-routes": migration_routes,
    };
  },
});
