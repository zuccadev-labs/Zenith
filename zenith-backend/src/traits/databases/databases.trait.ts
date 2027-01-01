/**
 * The `classDatabases` piece: extra MongoDB databases, by name, and the classes that live in each one. Every other
 * class, and every server class (`_User`, `_Role`, `_SCHEMA`…), stays in the main database (`databaseURI`).
 *
 * ```ts
 * // zen.config.ts
 * features: { classDatabases: true },
 * databases: {
 *   ai: { uri: Deno.env.get("AI_DATABASE_URI"), classes: ["Conversation", "Message"] },
 *   // without uri: ZENITH_DATABASE_ANALYTICS_URI
 *   analytics: { classes: ["PageView"] },
 * },
 * ```
 *
 * The routing is routed-adapter.ts, handed to the engine through core/database-layer.ts. The boot stops on a bad
 * declaration, on a database that does not answer and on a class whose objects are still in another database. A
 * connection string never reaches a log or an error.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { MongoClient } from "mongodb";
import type { DatabaseAdapter } from "../../core/types.ts";
import type { DatabaseLayer, MainDatabase } from "../../core/database-layer.ts";
import { mongoClientOptions, mongoDatabaseName, mongoTarget } from "../../core/mongo-uri.ts";
import { createMongoAdapter } from "../../adapters/database/mongo.adapter.ts";
import {
  type ClassDatabase,
  createRoutedAdapter,
  MAIN,
  ownerClass,
  type RoutableAdapter,
} from "./routed-adapter.ts";

/** An extra database as `zen.config.ts` declares it. */
export interface ClassDatabaseConfig {
  /** Its MongoDB URI, with the database in the path; without it, `ZENITH_DATABASE_<NAME>_URI`. A secret. */
  readonly uri?: string;
  /** The classes that live in it. */
  readonly classes: readonly string[];
}

const NAME = /^[a-z][a-z0-9_]{0,31}$/;
const CLASS = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

/** The environment variable with the URI of a database: `ai` → `ZENITH_DATABASE_AI_URI`. */
export const databaseEnv = (name: string) => `ZENITH_DATABASE_${name.toUpperCase()}_URI`;

/** A declaration that passed its checks. */
export interface DatabasePlan {
  readonly name: string;
  readonly uri: string;
  readonly database: string;
  readonly classes: readonly string[];
}

/** Checks `databases` and reads its URIs; throws naming the first problem, never a URI. `env` is for tests. */
export function planDatabases(
  config: unknown,
  env: (k: string) => string | undefined = (k) => Deno.env.get(k),
): DatabasePlan[] {
  if (config === undefined || config === null) return [];
  if (typeof config !== "object" || Array.isArray(config)) {
    throw new Error("databases: an object of { <name>: { uri, classes } } is expected.");
  }
  const owner = new Map<string, string>();
  return Object.entries(config as Record<string, ClassDatabaseConfig>).map(([name, cfg]) => {
    const at = `databases.${name}`;
    if (!NAME.test(name) || name === MAIN) {
      throw new Error(
        `${at}: names are lowercase letters, digits and _, and "${MAIN}" is the database of databaseURI.`,
      );
    }
    if (!Array.isArray(cfg?.classes) || !cfg.classes.length) {
      throw new Error(`${at}.classes: list the classes that live in it.`);
    }
    for (const c of cfg.classes) {
      if (typeof c === "string" && c.startsWith("_")) {
        throw new Error(`${at}.classes: ${c} is a server class and stays in the main database.`);
      }
      if (typeof c !== "string" || !CLASS.test(c)) {
        throw new Error(`${at}.classes: ${JSON.stringify(c)} is not a class name.`);
      }
      const other = owner.get(c);
      if (other) {
        throw new Error(
          other === name
            ? `${at}.classes: ${c} is listed twice.`
            : `${at}.classes: ${c} already lives in databases.${other}; a class has one database.`,
        );
      }
      owner.set(c, name);
    }
    const uri = cfg.uri ?? env(databaseEnv(name));
    if (typeof uri !== "string" || !uri) {
      throw new Error(`${at}: set its uri or ${databaseEnv(name)}.`);
    }
    if (!/^mongodb(\+srv)?:\/\//.test(uri)) {
      throw new Error(`${at}.uri: only MongoDB (mongodb:// or mongodb+srv://) is supported.`);
    }
    let database = "";
    try {
      database = mongoDatabaseName(uri, "");
    } catch { /* said below, without quoting any part of the URI */ }
    if (!database) {
      throw new Error(
        `${at}.uri: name a valid database in its path (mongodb://host:27017/<name>).`,
      );
    }
    return { name, uri, database, classes: [...cfg.classes] };
  });
}

/** Stops the boot when `databases` is declared with the piece off: its classes would go to the main database. */
export function assertDatabasesPiece(config: { databases?: unknown }, on: boolean): void {
  if (on || !config.databases || !Object.keys(config.databases).length) return;
  throw new Error(
    "databases is declared but the classDatabases piece is off (features.classDatabases): its classes would be " +
      "stored in the main database.",
  );
}

/**
 * Refuses a routed class that has objects in a database that is not its own (`databases` was declared, or changed,
 * on an app with data): they would disappear from every answer. The same for the members of its relations.
 */
async function assertNoStrayObjects(main: RoutableAdapter, extra: readonly ClassDatabase[]) {
  const homes = new Map(extra.flatMap((d) => d.classes.map((c) => [c, d.name] as const)));
  for (const d of [{ name: MAIN, adapter: main }, ...extra]) {
    for (const collection of await d.adapter.listClasses!()) {
      const home = homes.get(ownerClass(collection));
      if (!home || home === d.name || !(await d.adapter.findOne(collection, { where: {} }))) {
        continue;
      }
      throw new Error(
        `databases.${home}: ${collection} still has objects in the ${d.name} database, and nothing would read ` +
          `them there. Move the collection to ${home} and drop it from ${d.name}, or take the class out of the list.`,
      );
    }
  }
}

/**
 * @barrits-trait ZenithClassDatabases
 * @barrits-summary ZenithClassDatabases
 * @barrits-provides database-layer
 * @barrits-tags uses:schema
 * @barrits-state databases
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const ClassDatabasesTrait = createTraitDescriptor({
  name: "ZenithClassDatabases",
  provides: ["database-layer"],
  consumes: [],
  state: ["databases"],
  runtimes: ["deno"],
  tags: ["uses:schema"],
  summary:
    "Extra MongoDB databases and the classes that live in each one, routed under every other layer.",
  create: (deps: Record<string, any>) => {
    let clients: MongoClient[] = [];
    let extra: ClassDatabase[] = [];

    const layer: DatabaseLayer = {
      wrapDatabase: async <T extends DatabaseAdapter>(
        main: T,
        config: unknown,
        info: MainDatabase,
      ): Promise<T> => {
        const plan = planDatabases(config);
        if (!plan.length) return main;
        const targets = new Map([[info.target, MAIN]]);
        try {
          for (const { name, uri, database, classes } of plan) {
            let client: MongoClient;
            try {
              client = new MongoClient(uri, mongoClientOptions(uri));
            } catch {
              // The driver's message may quote a part of the URI.
              throw new Error(`databases.${name}.uri: not a valid MongoDB connection string.`);
            }
            clients.push(client);
            try {
              await client.connect();
              await client.db(database).command({ ping: 1 });
            } catch (e) {
              throw new Error(`databases.${name}: cannot connect: ${(e as Error).message}`);
            }
            const target = mongoTarget(client, database);
            const same = targets.get(target);
            if (same) {
              throw new Error(`databases.${name}: it is the same database as ${same}.`);
            }
            targets.set(target, name);
            extra.push({ name, adapter: createMongoAdapter(client.db(database)), classes });
          }
          const routable = main as unknown as RoutableAdapter;
          await assertNoStrayObjects(routable, extra);
          for (const d of extra) {
            console.log(`[ZenithBoot] Database ${d.name}: ${d.classes.join(", ")}`);
          }
          return createRoutedAdapter(routable, extra) as unknown as T;
        } catch (e) {
          await layer.closeConnections();
          throw e;
        }
      },

      /** Warns of a listed class nobody defined: a typo would leave the real one in the main database. */
      checkClasses: async () => {
        const schema = deps.traits?.["schema"];
        for (const d of extra) {
          for (const c of d.classes) {
            if (await schema?.resolve?.(c)) continue;
            console.warn(
              `[databases] databases.${d.name} lists ${c}, which is not a defined class (check the name).`,
            );
          }
        }
      },

      closeConnections: async () => {
        const open = clients;
        clients = [];
        extra = [];
        await Promise.all(open.map((c) => c.close().catch(() => {/* closing anyway */})));
      },
    };
    return { "database-layer": layer };
  },
});
