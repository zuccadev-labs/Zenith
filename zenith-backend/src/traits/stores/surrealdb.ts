/**
 * A SurrealDB client for micro-apps (ADR-022, externalStores): a namespace user signs in, and every query names
 * its own database in its request.
 *
 * - **Sign-in:** `POST /signin` with the namespace, user and password; the JWT is kept and renewed 60 s before it
 *   expires, or once after a 401. Namespace users (SurrealDB 3) do not accept Basic auth.
 * - **Queries:** `POST /rpc` with `query` and parameters, and the namespace and database as headers of that request.
 *   There is no `USE` shared between callers, so two customers queried at once never see each other's database.
 * - **Least privilege:** the user is the operator's choice (an `EDITOR` of the namespace, never root); the namespace
 *   is fixed by configuration and cannot be changed per call.
 */

/** Connection settings of {@link SurrealStore}. */
export interface SurrealStoreConfig {
  /** Base URL of the server (`http://surrealdb:8000`). */
  url: string;
  /** The namespace every query runs in. */
  namespace: string;
  /** User of the namespace. */
  user: string;
  /** Password of that user. */
  pass: string;
  /** Per-request timeout, ms (15 s by default). */
  timeoutMs?: number;
}

/** Options of {@link SurrealStore.query}. */
export interface SurrealQueryOptions {
  /** The database to run in; without it the query runs at namespace level (`DEFINE DATABASE …`). */
  db?: string;
}

/** One statement's result, as SurrealDB returns it. */
export interface SurrealStatementResult {
  /** Whether the statement succeeded. */
  status: "OK" | "ERR";
  /** The statement's result, or the error text when `status` is `ERR`. */
  result: unknown;
  /** How long the statement took, as SurrealDB reports it. */
  time?: string;
}

export class SurrealError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "SurrealError";
  }
}

const DB_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}$/;

function expiryOf(token: string): number {
  try {
    const b64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const exp = JSON.parse(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, "="))).exp;
    return typeof exp === "number" ? exp * 1000 : Date.now() + 300_000;
  } catch (_e) {
    return Date.now() + 300_000;
  }
}

/**
 * A SurrealDB client for micro-apps (ADR-022, `externalStores`): a namespace user signs in over
 * HTTP and each query names its own database, so concurrent callers never share a `USE`.
 */
export class SurrealStore {
  /** Store kind, for the store registry. */
  readonly kind = "surrealdb";
  #token: string | null = null;
  #expires = 0;
  #signingIn: Promise<string> | null = null;
  #id = 0;

  /**
   * Creates the client; it signs in on the first query.
   *
   * @param cfg Server URL, namespace, user and password.
   * @param fetchFn The `fetch` to use (for tests).
   * @throws {Error} When `url` is not http(s) or `namespace` is missing.
   */
  constructor(
    private readonly cfg: SurrealStoreConfig,
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    if (!/^https?:\/\//.test(cfg.url)) throw new Error("surrealdb: url must be http(s)://");
    if (!cfg.namespace) throw new Error("surrealdb: namespace is required");
  }

  /** The namespace every query runs in, fixed by configuration. */
  get namespace(): string {
    return this.cfg.namespace;
  }

  #base(): string {
    return this.cfg.url.replace(/\/+$/, "");
  }

  async #signin(): Promise<string> {
    const res = await this.fetchFn(`${this.#base()}/signin`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({ ns: this.cfg.namespace, user: this.cfg.user, pass: this.cfg.pass }),
      signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 15_000),
    });
    const body = await res.json().catch(() => ({}));
    const token = body?.token ?? body?.access ?? body?.result;
    if (!res.ok || typeof token !== "string") {
      throw new SurrealError(`surrealdb: sign-in failed (HTTP ${res.status})`, res.status);
    }
    this.#token = token;
    this.#expires = expiryOf(token);
    return token;
  }

  async #auth(force = false): Promise<string> {
    if (!force && this.#token && Date.now() < this.#expires - 60_000) return this.#token;
    this.#signingIn ??= this.#signin().finally(() => {
      this.#signingIn = null;
    });
    return await this.#signingIn;
  }

  /** Signs in now: the boot calls it so a wrong credential stops the server instead of the first request. */
  async connect(): Promise<void> {
    await this.#auth(true);
  }

  /** Runs SurrealQL with parameters (`$name`), in `opts.db` or at namespace level. One result per statement. */
  async query(
    sql: string,
    vars: Record<string, unknown> = {},
    opts: SurrealQueryOptions = {},
  ): Promise<SurrealStatementResult[]> {
    if (opts.db !== undefined && !DB_NAME.test(opts.db)) {
      throw new SurrealError(`surrealdb: invalid database name ${JSON.stringify(opts.db)}`);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const token = await this.#auth(attempt > 0);
      const headers: Record<string, string> = {
        "content-type": "application/json",
        accept: "application/json",
        authorization: `Bearer ${token}`,
        "surreal-ns": this.cfg.namespace,
      };
      if (opts.db) headers["surreal-db"] = opts.db;
      const res = await this.fetchFn(`${this.#base()}/rpc`, {
        method: "POST",
        headers,
        body: JSON.stringify({ id: ++this.#id, method: "query", params: [sql, vars] }),
        signal: AbortSignal.timeout(this.cfg.timeoutMs ?? 15_000),
      });
      if (res.status === 401 && attempt === 0) {
        await res.body?.cancel();
        continue;
      }
      const body = await res.json().catch(() => null);
      if (!res.ok || !body || body.error) {
        const msg = body?.error?.message ?? `HTTP ${res.status}`;
        throw new SurrealError(`surrealdb: ${msg}`, res.status);
      }
      return body.result as SurrealStatementResult[];
    }
    throw new SurrealError("surrealdb: unauthorized", 401);
  }

  /** The result of the last statement, throwing if any statement failed. */
  async one<T = unknown>(
    sql: string,
    vars?: Record<string, unknown>,
    opts?: SurrealQueryOptions,
  ): Promise<T> {
    const results = await this.query(sql, vars, opts);
    const failed = results.find((r) => r.status === "ERR");
    if (failed) throw new SurrealError(`surrealdb: ${String(failed.result)}`);
    return results[results.length - 1]?.result as T;
  }
}
