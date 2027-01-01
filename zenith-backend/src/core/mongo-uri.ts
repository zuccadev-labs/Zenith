/**
 * @module @zenith/core/mongo-uri
 *
 * El nombre de la base de MongoDB de una app: el de la ruta de `databaseURI` si lo trae y, si no, el `appId`.
 */

/**
 * Returns the database named in the path of a `mongodb://` or `mongodb+srv://` URI, or `fallback` when the URI
 * names none (`mongodb://host:27017`, `mongodb://host/?replicaSet=rs0`) or is not a MongoDB URI.
 *
 * @example
 * mongoDatabaseName("mongodb://db:27017/shop?directConnection=true", "my-app"); // "shop"
 * mongoDatabaseName("mongodb://db:27017", "my-app"); // "my-app"
 */
export function mongoDatabaseName(uri: string | undefined, fallback: string): string {
  const m = uri?.match(/^mongodb(?:\+srv)?:\/\/(.*)$/);
  if (!m) return fallback;
  // Credentials, hosts and options never carry a raw "/" or "?" (they must be percent-encoded).
  const beforeQuery = m[1].split("?")[0];
  const authority = beforeQuery.slice(beforeQuery.lastIndexOf("@") + 1);
  const slash = authority.indexOf("/");
  if (slash < 0) return fallback;
  const raw = authority.slice(slash + 1);
  if (!raw) return fallback;
  let name: string;
  try {
    name = decodeURIComponent(raw);
  } catch {
    throw new Error(`databaseURI names an invalid database: "${raw}".`);
  }
  // MongoDB rejects these characters in database names; fail at boot instead of on the first query.
  if (/[\/\\. "$*<>:|?\0]/.test(name)) {
    throw new Error(`databaseURI names an invalid database: "${name}".`);
  }
  return name;
}

/**
 * The main database is MongoDB: accounts, keys, settings and the bus between replicas live there. Any other scheme
 * stops the boot with this message instead of the driver's. The URI is a secret: only its scheme is quoted.
 */
export function assertMongoUri(uri: string): void {
  if (/^mongodb(\+srv)?:\/\//.test(uri)) return;
  const scheme = uri.match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1];
  throw new Error(
    `databaseURI must be a MongoDB connection string (mongodb:// or mongodb+srv://)${
      scheme ? `, not ${scheme}://` : ""
    }. Other databases are side stores: see docs/users/13-produccion.md.`,
  );
}

/**
 * What tells one database of MongoDB from another: its hosts, sorted, and its name. Two names of one server
 * (`localhost` and `127.0.0.1`) give different targets. `client` is a connected `MongoClient`.
 */
export function mongoTarget(
  client: { readonly options: { readonly hosts: readonly unknown[] } },
  database: string,
): string {
  return `${client.options.hosts.map(String).sort().join(",")}/${database}`;
}

/**
 * How soon a MongoDB that does not answer is given up, in place of the driver's 30 s (and over a minute for one that
 * accepts the connection and says nothing). A request then waits 15 s at most and gets a 503.
 *
 * None of them limits how long an operation takes: a long index build, migration, aggregation or change stream goes on
 * while the server answers the driver's heartbeats.
 */
const MONGO_TIMEOUTS = {
  serverSelectionTimeoutMS: 5_000,
  connectTimeoutMS: 5_000,
  heartbeatFrequencyMS: 5_000,
};

/** The options of a `MongoClient` for `uri`: {@link MONGO_TIMEOUTS}, except what the connection string says itself. */
export function mongoClientOptions(uri: string): Partial<typeof MONGO_TIMEOUTS> {
  const said = new URLSearchParams(uri.split("?").slice(1).join("?").toLowerCase());
  return Object.fromEntries(
    Object.entries(MONGO_TIMEOUTS).filter(([name]) => !said.has(name.toLowerCase())),
  );
}

/** Connects at boot, where the database may start a little later than the engine: 30 s for it, as the driver gives. */
export async function connectAtBoot(
  client: { connect(): Promise<unknown> },
  forMs = 30_000,
): Promise<void> {
  const until = Date.now() + forMs;
  while (true) {
    try {
      await client.connect();
      return;
    } catch (e) {
      if ((e as Error)?.name !== "MongoServerSelectionError" || Date.now() >= until) throw e;
    }
  }
}
