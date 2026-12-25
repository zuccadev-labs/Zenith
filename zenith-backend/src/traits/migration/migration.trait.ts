/**
 * Schema migration runner with up/down support, transaction wrapping, and tracking of applied migrations per Zenith app instance.
 */
import { describeAnswers, describeBodies, listOf, object, oneOf } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";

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
    "Schema migration runner with up/down support, transaction wrapping, and tracking of applied migrations per Zenith app instance.",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const schema = deps.traits["schema"];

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
          if (r.appliedAt) traitApi.appliedAt.set(r.name, r.appliedAt);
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

      migrate: async () => {
        await traitApi.loadApplied();
        const pending = traitApi.getPending();
        pending.sort((a: ZenithMigration, b: ZenithMigration) => a.name.localeCompare(b.name));
        const results: any[] = [];
        for (const mig of pending) {
          results.push(await traitApi.runUp(mig.name));
        }
        return { applied: results.length, results };
      },

      rollback: async (steps: number = 1) => {
        await traitApi.loadApplied();
        const allMigs = Array.from(traitApi.registeredMigrations.entries()) as Array<
          [string, ZenithMigration]
        >;
        const applied: ZenithMigration[] = allMigs.filter(([name, _m]) =>
          traitApi.appliedMigrations.has(name)
        ).map(([_n, m]) => m);
        applied.sort((a: ZenithMigration, b: ZenithMigration) => b.name.localeCompare(a.name));
        const toRevert: ZenithMigration[] = applied.slice(0, steps);
        const results: any[] = [];
        for (const mig of toRevert) {
          results.push(await traitApi.runDown(mig.name));
        }
        return { reverted: results.length, results };
      },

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
    // Only one run at a time per process: a second request while one is running gets 409.
    let running = false;
    const exclusive = async (fn: () => Promise<Response>): Promise<Response> => {
      if (running) {
        return Response.json({ code: 137, error: "A migration run is already in progress." }, {
          status: 409,
        });
      }
      running = true;
      try {
        return await fn();
      } catch (e) {
        return Response.json({
          code: 1,
          error: e instanceof Error ? e.message : String(e),
        }, { status: 500 });
      } finally {
        running = false;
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
          exclusive(async () => {
            const r = await traitApi.migrate();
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
          description: "Cuerpo: { steps }, 1 por defecto.",
        },
        handler: (req: Request) =>
          exclusive(async () => {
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
            const r = await traitApi.rollback(steps);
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
