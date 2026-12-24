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
 * What tells one database of MongoDB from another: its hosts, sorted, and its name. Two names of one server
 * (`localhost` and `127.0.0.1`) give different targets. `client` is a connected `MongoClient`.
 */
export function mongoTarget(
  client: { readonly options: { readonly hosts: readonly unknown[] } },
  database: string,
): string {
  return `${client.options.hosts.map(String).sort().join(",")}/${database}`;
}
