/**
 * @module @zenith/core/database-layer
 *
 * The extension point between the app's main database and everything above it. A piece that provides the
 * `database-layer` capability receives the main adapter once, at boot, and answers the one the engine uses in its
 * place: `database-crud`, and with it `db`, the REST CRUD, `Zen.DB`, the schema, the migrations, the tenant scope and
 * field encryption (which wraps the result), all go through it. Without a provider the main adapter is used as it is.
 */
import type { DatabaseAdapter } from "./types.ts";

/** What the boot tells a layer about the main database. */
export interface MainDatabase {
  /** Its hosts and database name (mongoTarget), to refuse a second name for the same database. */
  readonly target: string;
}

/** The `database-layer` capability. */
export interface DatabaseLayer {
  /** The adapter the engine uses instead of `main`. A bad configuration throws, and the boot stops. */
  wrapDatabase<T extends DatabaseAdapter>(
    main: T,
    config: unknown,
    info: MainDatabase,
  ): Promise<T>;
  /** Once Cloud Code has loaded: what the layer can only check with every class defined. */
  checkClasses?(): Promise<void>;
  /** Closes the connections the layer opened (core/lifecycle.ts, after the background work has stopped). */
  closeConnections(): Promise<void>;
}
