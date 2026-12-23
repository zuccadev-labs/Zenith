/**
 * @module @zenith/adapters/cache/resp-client
 *
 * A minimal RESP2 client (the Redis protocol, which LuxDB also speaks) over `Deno.connect`, enough for the
 * cache piece: GET, SET (with PX), SETEX, DEL, PING, FLUSHALL, and any other command through `command()`.
 *
 * - **URL:** `redis://[user:password@]host[:port][/db]`, or `rediss://` for TLS. A password alone
 *   (`redis://:secret@host`) sends `AUTH secret`; with a user, `AUTH user secret` (Redis 6 ACLs). The
 *   database number in the path sends `SELECT`.
 * - **One connection**, with commands pipelined in order: RESP answers come back in the order they were
 *   sent, so a FIFO of pending calls is all the bookkeeping needed.
 * - **Timeouts:** connecting and each command have a deadline; a command that times out closes the
 *   connection (its answer would arrive out of turn), and the next command reconnects.
 * - **Errors:** a `-ERR …` reply rejects that call with {@link RespError}; the connection stays usable.
 *
 * Kept in the repository instead of a dependency: the cache needs a handful of commands, and a client
 * library would pull a larger surface (and its supply chain) for them.
 */

/** A RESP2 value. */
export type RespValue = string | number | null | RespValue[];

/** An error reply from the server (`-ERR …`, `-WRONGPASS …`). */
export class RespError extends Error {
  override name = "RespError";
}

export interface RespClientOptions {
  /** Milliseconds to open the connection, authenticate and answer PING. Default 5000. */
  connectTimeoutMs?: number;
  /** Milliseconds for each command. Default 5000. */
  commandTimeoutMs?: number;
  /** CA certificates (PEM) for `rediss://`, besides the system roots. */
  caCerts?: string[];
}

interface Pending {
  resolve: (v: RespValue) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Encodes a command as a RESP array of bulk strings. */
export function encodeCommand(args: readonly (string | number)[]): Uint8Array {
  const parts: Uint8Array[] = [encoder.encode(`*${args.length}\r\n`)];
  for (const a of args) {
    const bytes = encoder.encode(String(a));
    parts.push(encoder.encode(`$${bytes.length}\r\n`), bytes, encoder.encode("\r\n"));
  }
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/**
 * Parses one RESP value from `buf` at `offset`. Returns the value and where it ends, or `undefined` when
 * the buffer does not hold the whole value yet. Error replies come back as {@link RespError} values.
 */
export function parseReply(
  buf: Uint8Array,
  offset = 0,
): { value: RespValue | RespError; end: number } | undefined {
  const lineEnd = (from: number) => {
    for (let i = from; i < buf.length - 1; i++) {
      if (buf[i] === 13 && buf[i + 1] === 10) return i;
    }
    return -1;
  };
  if (offset >= buf.length) return undefined;
  const type = buf[offset];
  const eol = lineEnd(offset + 1);
  if (eol < 0) return undefined;
  const line = decoder.decode(buf.subarray(offset + 1, eol));
  const next = eol + 2;
  switch (type) {
    case 43: // +
      return { value: line, end: next };
    case 45: // -
      return { value: new RespError(line), end: next };
    case 58: // :
      return { value: Number(line), end: next };
    case 36: { // $
      const len = Number(line);
      if (len < 0) return { value: null, end: next };
      if (buf.length < next + len + 2) return undefined;
      return { value: decoder.decode(buf.subarray(next, next + len)), end: next + len + 2 };
    }
    case 42: { // *
      const count = Number(line);
      if (count < 0) return { value: null, end: next };
      const items: RespValue[] = [];
      let at = next;
      for (let i = 0; i < count; i++) {
        const item = parseReply(buf, at);
        if (!item) return undefined;
        if (item.value instanceof RespError) return { value: item.value, end: item.end };
        items.push(item.value);
        at = item.end;
      }
      return { value: items, end: at };
    }
    default:
      throw new RespError(`Unexpected RESP type byte ${type}.`);
  }
}

/** What a `redis://` or `rediss://` URL says. */
export interface RespTarget {
  hostname: string;
  port: number;
  tls: boolean;
  username?: string;
  password?: string;
  db?: number;
}

/** Reads a `redis://` / `rediss://` URL. Throws on any other scheme or a bad database number. */
export function parseRespUrl(raw: string): RespTarget {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Cache URI is not a valid URL (redis://host:port or rediss://host:port).");
  }
  if (url.protocol !== "redis:" && url.protocol !== "rediss:") {
    throw new Error(`Cache URI must be redis:// or rediss://, not ${url.protocol}//.`);
  }
  const dbPath = url.pathname.replace(/^\//, "");
  let db: number | undefined;
  if (dbPath) {
    db = Number(dbPath);
    if (!Number.isInteger(db) || db < 0) {
      throw new Error(`Cache URI database must be a number, not "${dbPath}".`);
    }
  }
  return {
    hostname: url.hostname.replace(/^\[|\]$/g, ""),
    port: url.port ? Number(url.port) : 6379,
    tls: url.protocol === "rediss:",
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db,
  };
}

/** The URL without its credentials, for logs. */
export function redactRespUrl(raw: string): string {
  try {
    const url = new URL(raw);
    if (url.password) url.password = "***";
    return url.toString();
  } catch {
    return "<invalid cache URI>";
  }
}

/** A RESP client on one connection, reconnecting on the next command after a failure. */
export class RespClient {
  readonly #target: RespTarget;
  readonly #connectTimeoutMs: number;
  readonly #commandTimeoutMs: number;
  readonly #caCerts?: string[];
  #conn: Deno.Conn | null = null;
  #connecting: Promise<Deno.Conn> | null = null;
  #pending: Pending[] = [];
  #buffer = new Uint8Array(0);
  #closed = false;

  constructor(url: string, options: RespClientOptions = {}) {
    this.#target = parseRespUrl(url);
    this.#connectTimeoutMs = options.connectTimeoutMs ?? 5000;
    this.#commandTimeoutMs = options.commandTimeoutMs ?? 5000;
    this.#caCerts = options.caCerts;
  }

  /** Opens the connection now (authenticates, selects the database and answers PING). */
  async connect(): Promise<void> {
    await this.#ensure();
    const pong = await this.command("PING");
    if (pong !== "PONG") throw new RespError(`PING answered ${JSON.stringify(pong)}.`);
  }

  /** Sends a command and resolves with its reply; an error reply rejects with {@link RespError}. */
  async command(...args: (string | number)[]): Promise<RespValue> {
    if (this.#closed) throw new Error("RESP client is closed.");
    const conn = await this.#ensure();
    return await this.#send(conn, args);
  }

  get(key: string): Promise<string | null> {
    return this.command("GET", key) as Promise<string | null>;
  }
  async set(key: string, value: string, ttlMs?: number): Promise<void> {
    await (ttlMs ? this.command("SET", key, value, "PX", ttlMs) : this.command("SET", key, value));
  }
  async setex(key: string, ttlSeconds: number, value: string): Promise<void> {
    await this.command("SETEX", key, ttlSeconds, value);
  }
  del(...keys: string[]): Promise<number> {
    return this.command("DEL", ...keys) as Promise<number>;
  }
  ping(): Promise<RespValue> {
    return this.command("PING");
  }
  /** Empties every database of the server. The cache piece never calls it (it clears its prefix). */
  async flushall(): Promise<void> {
    await this.command("FLUSHALL");
  }

  /** Closes the connection; pending calls are rejected. */
  close(): void {
    this.#closed = true;
    this.#drop(new Error("RESP client closed."));
  }

  #send(conn: Deno.Conn, args: (string | number)[]): Promise<RespValue> {
    return new Promise<RespValue>((resolve, reject) => {
      const timer = setTimeout(() => {
        // The answer would arrive out of turn: start over on a new connection.
        this.#drop(
          new Error(`RESP command ${args[0]} timed out after ${this.#commandTimeoutMs} ms.`),
        );
      }, this.#commandTimeoutMs);
      this.#pending.push({ resolve, reject, timer });
      conn.write(encodeCommand(args)).catch((e) => this.#drop(e as Error));
    });
  }

  async #ensure(): Promise<Deno.Conn> {
    // While connecting, `#conn` is already set for the handshake: wait for AUTH and SELECT, or the command would run
    // unauthenticated or on database 0.
    if (this.#connecting) return await this.#connecting;
    if (this.#conn) return this.#conn;
    this.#connecting = this.#open().finally(() => (this.#connecting = null));
    return await this.#connecting;
  }

  async #open(): Promise<Deno.Conn> {
    const t = this.#target;
    const signal = AbortSignal.timeout(this.#connectTimeoutMs);
    const timeout = <T>(p: Promise<T>) =>
      Promise.race([
        p,
        new Promise<never>((_, reject) => {
          const fail = () =>
            reject(new Error(`RESP connect timed out after ${this.#connectTimeoutMs} ms.`));
          if (signal.aborted) fail();
          else signal.addEventListener("abort", fail, { once: true });
        }),
      ]);
    const connecting: Promise<Deno.Conn> = t.tls
      ? Deno.connectTls({
        hostname: t.hostname,
        port: t.port,
        ...(this.#caCerts ? { caCerts: this.#caCerts } : {}),
      })
      : Deno.connect({ hostname: t.hostname, port: t.port });
    let conn: Deno.Conn;
    try {
      conn = await timeout(connecting);
    } catch (e) {
      // A connection that opens after the deadline is closed, not leaked.
      connecting.then((c) => c.close(), () => {});
      throw e;
    }
    this.#conn = conn;
    this.#buffer = new Uint8Array(0);
    this.#readLoop(conn);
    try {
      if (t.password !== undefined) {
        await timeout(
          this.#send(conn, t.username ? ["AUTH", t.username, t.password] : ["AUTH", t.password]),
        );
      }
      if (t.db !== undefined) await timeout(this.#send(conn, ["SELECT", t.db]));
    } catch (e) {
      this.#drop(e as Error);
      throw e;
    }
    return conn;
  }

  async #readLoop(conn: Deno.Conn): Promise<void> {
    const chunk = new Uint8Array(64 * 1024);
    try {
      while (true) {
        const n = await conn.read(chunk);
        if (n === null) break;
        const merged = new Uint8Array(this.#buffer.length + n);
        merged.set(this.#buffer);
        merged.set(chunk.subarray(0, n), this.#buffer.length);
        this.#buffer = merged;
        let offset = 0;
        while (true) {
          const reply = parseReply(this.#buffer, offset);
          if (!reply) break;
          offset = reply.end;
          const p = this.#pending.shift();
          if (!p) continue;
          clearTimeout(p.timer);
          if (reply.value instanceof RespError) p.reject(reply.value);
          else p.resolve(reply.value);
        }
        this.#buffer = this.#buffer.slice(offset);
      }
      if (this.#conn === conn) this.#drop(new Error("RESP connection closed by the server."));
    } catch (e) {
      if (this.#conn === conn) this.#drop(e as Error);
    }
  }

  #drop(error: Error): void {
    const conn = this.#conn;
    this.#conn = null;
    this.#buffer = new Uint8Array(0);
    try {
      conn?.close();
    } catch {
      // Already closed.
    }
    const pending = this.#pending;
    this.#pending = [];
    for (const p of pending) {
      clearTimeout(p.timer);
      p.reject(error);
    }
  }
}
