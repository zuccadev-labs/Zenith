/**
 * @module @zenith/traits/cells/workerd-runtime
 *
 * What the generated project runs in workerd around the cell classes (ADR-025): it carries whose work each call is, and
 * gives the cells the bindings their `grants` allow. Like portable.ts, it is written here and copied as it is into the
 * project, so it uses only its parameters, web globals and the functions of portable.ts, kv.ts and stream.ts.
 */
import type { AsyncLocalStorage } from "node:async_hooks";
import { AgentSessionCell } from "./agent-cell.ts";
import { DATA_SOURCE, dataBindings } from "./data-bindings.ts";
import type { CellCallContext } from "./grant.ts";
import { CRON_CELL_SOURCE, ZenithCronCell } from "./cron-cell.ts";
import { ZenithD1Cell } from "./d1.ts";
import { workflowCell } from "./workflow.ts";
import { KV_SOURCE, kvNamespace, ZenithKVCell } from "./kv.ts";
import {
  cellDecode,
  cellEncode,
  type CellErrorInfo,
  cellErrorInfo,
  cellErrorOf,
  cellFailure,
  CellSocket,
  NOT_RPC,
  PORTABLE_SOURCE,
  zenithBindings,
} from "./portable.ts";
import { cellFrame, cellUnframe } from "./r2.ts";
import { cellLines, cellStream, STREAM_SOURCE } from "./stream.ts";

/** What the entry of the project knows of it. */
export interface WorkerdCellsProject {
  /** Zenith's URL; undefined when no class calls it. */
  url?: string;
  /** The grants of each binding. */
  grants: Record<string, readonly string[]>;
  /** The Durable Object bindings. */
  namespaces: readonly string[];
}

/** What a call to a cell answers: its value, encoded, or its error. */
export type CellOutcome = { ok: true; value: unknown } | { ok: false; error: CellErrorInfo };

/** The header that carries the call's context to `fetch()` of a cell. */
export const CONTEXT_HEADER = "zenith-cells-context";
/** The header with the name Zenith gives to the WebSocket a `fetch()` opens, to renew its identity. */
export const SOCKET_HEADER = "zenith-cells-socket";
/** The header of an answer that is an error the cell's `fetch()` threw. */
export const ERROR_HEADER = "zenith-cell-error";

// deno-lint-ignore no-explicit-any
type Any = any;

/** Wraps the cell classes of a project. `calls` holds the context of the running event. */
export function workerdCells(
  calls: AsyncLocalStorage<CellCallContext | undefined>,
  project: WorkerdCellsProject,
): { wrap(Inner: Any, Base: Any, binding: string): Any } {
  const text = new TextEncoder();
  /** The context of the events that opened a WebSocket Zenith renews, by the name Zenith gave it. */
  const renewed = new Map<string, CellCallContext>();
  const base64url = (bytes: Uint8Array) =>
    btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(
      /=+$/,
      "",
    );
  const payload = (part: string | undefined): Any =>
    part
      ? JSON.parse(new TextDecoder().decode(
        Uint8Array.from(
          atob(part.split(".")[0].replaceAll("-", "+").replaceAll("_", "/")),
          (c) => c.charCodeAt(0),
        ),
      ))
      : undefined;

  /** What a call of `binding` to Zenith shows: this event's grant or, in an alarm, its ticket signed for a minute. */
  const credential = async (env: Any, binding: string): Promise<string> => {
    const call = calls.getStore();
    if (call?.ended) throw cellErrorOf(call.ended);
    if (call?.p) {
      const sign = call.m?.[binding];
      if (sign) return `zc1.${call.p}.${binding}.${sign}`;
      throw cellFailure("unsupported", `Zenith has no cells.grants.${binding}`);
    }
    if (!call?.t) {
      throw cellFailure("unsupported", "this event did not come from Zenith: it has no identity");
    }
    const claims = JSON.stringify({ exp: Date.now() + 60_000, t: call.t });
    const p = base64url(text.encode(claims));
    const key = await crypto.subtle.importKey(
      "raw",
      text.encode(env.ZENITH_CELLS_TOKEN),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signed = text.encode(`zenith-cells-alarm\0${p}\0${binding}`);
    const sign = base64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, signed)));
    return `za1.${p}.${binding}.${sign}`;
  };

  const bodyOf = (op: string, args: unknown[]) => {
    try {
      return JSON.stringify({ op, args: cellEncode(args), id: crypto.randomUUID() });
    } catch (e) {
      throw cellFailure("bad_request", `${op}: ${(e as Error).message}`);
    }
  };
  const headersOf = async (env: Any, binding: string) => {
    const call = calls.getStore();
    return {
      "content-type": "application/json",
      "zen-application-id": String(payload(call?.p ?? call?.t)?.app),
      "zen-cells-grant": await credential(env, binding),
    };
  };

  /**
   * One operation in Zenith. A database or queue call that gets no answer is asked again with the same id, which
   * Zenith does once; a model or a function is not, since it would run twice.
   */
  const callZenith = async (env: Any, binding: string, op: string, args: unknown[]) => {
    const once = !/^(ai|functions|agents)\./.test(op);
    const limit = once ? 30_000 : 120_000;
    const end = Date.now() + limit;
    const body = bodyOf(op, args);
    for (let attempt = 1;; attempt++) {
      const headers = await headersOf(env, binding);
      let why: string;
      let pending = false;
      try {
        const r = await env.ZENITH.fetch(`${project.url}/zen/cells/bindings`, {
          ...{ method: "POST", headers, body, redirect: "manual" },
          signal: AbortSignal.timeout(Math.max(1, end - Date.now())),
        });
        const answer = await r.json().catch(() => undefined);
        if (r.ok && answer) return cellDecode(answer.value);
        pending = answer?.pending === true;
        why = `HTTP ${r.status}`;
        if (answer?.code !== undefined && !pending) {
          const { name = "ZenithError", error: message, code } = answer;
          return Promise.reject(cellErrorOf({ name, message, code, httpStatus: r.status }));
        }
      } catch (e) {
        why = String((e as Error)?.message ?? e);
        if ((e as Error)?.name === "TimeoutError") {
          throw cellFailure("timeout", `Zenith did not answer ${op} within ${limit} ms`);
        }
      }
      const wait = pending ? 1000 : 200 * 4 ** (attempt - 1);
      if (!once || (!pending && attempt >= 3) || Date.now() + wait >= end) {
        throw cellFailure("remote", `Zenith is unreachable (${op}): ${why}`);
      }
      await new Promise((r) => setTimeout(r, wait));
    }
  };

  /**
   * One operation with a content, which is not held here. It is asked once: a stream is not read twice. The five
   * minutes are for sending it; the answer's content arrives at the pace of whoever reads it.
   */
  const withBodyZenith = async (
    env: Any,
    binding: string,
    op: string,
    args: unknown[],
    body: Blob | ReadableStream<Uint8Array> | null,
  ) => {
    const limit = new AbortController();
    const timer = setTimeout(() => limit.abort(), 5 * 60_000);
    let r: Response;
    try {
      r = await env.ZENITH.fetch(`${project.url}/zen/cells/bindings/stream`, {
        ...{ method: "POST", body: cellFrame({ op, args }, body), redirect: "manual" },
        headers: { ...await headersOf(env, binding), "content-type": "application/octet-stream" },
        signal: limit.signal,
      });
    } catch (e) {
      if ((e as Error)?.name === "CellError") throw e;
      if (limit.signal.aborted) throw cellFailure("timeout", `Zenith did not answer ${op} in time`);
      throw cellFailure("remote", `Zenith is unreachable (${op}): ${(e as Error)?.message ?? e}`);
    } finally {
      clearTimeout(timer);
    }
    if (!r.ok) {
      const answer = await r.json().catch(() => undefined) as Any;
      if (answer?.code === undefined) {
        throw cellFailure("remote", `Zenith is unreachable (${op}): HTTP ${r.status}`);
      }
      const { name = "ZenithError", error: message, code } = answer;
      throw cellErrorOf({ name, message, code, httpStatus: r.status });
    }
    const answer = await cellUnframe(r.body);
    return { value: (answer.head as Any)?.value, body: answer.body };
  };

  /** An operation that answers in pieces, for whoever asked for it. It is not asked again: the model would run twice. */
  const streamZenith = (env: Any, binding: string, op: string, args: unknown[]) => {
    const call = calls.getStore();
    return cellStream(async function* (signal) {
      const body = bodyOf(op, args);
      const headers = await calls.run(call, () => headersOf(env, binding));
      const r = await env.ZENITH.fetch(`${project.url}/zen/cells/bindings`, {
        ...{ method: "POST", headers, body, redirect: "manual" },
        // Zenith ends a stream before (stream.ts): this is for one that does not answer.
        signal: AbortSignal.any([signal, AbortSignal.timeout(330_000)]),
      }).catch((e: Error) => {
        throw cellFailure("remote", `Zenith is unreachable (${op}): ${e?.message ?? e}`);
      });
      if (r.ok && r.body) return yield* cellLines(r.body);
      const { name = "ZenithError", error: message, code } = await r.json().catch(() => ({}));
      if (code === undefined) {
        throw cellFailure("remote", `Zenith is unreachable (${op}): HTTP ${r.status}`);
      }
      throw cellErrorOf({ name, message, code, httpStatus: r.status });
    });
  };

  /** A native WebSocket as a `CellSocket`; its listeners run as whoever opened it. */
  const socketOf = (native: Any): CellSocket => {
    const call = calls.getStore();
    const socket = new CellSocket(
      {
        send: (data) => native.send(data),
        close: (code, reason) => native.close(code, reason),
      },
      (event) => void calls.run(call, event),
    );
    native.addEventListener("message", (e: Any) => {
      socket.receive({ type: "message", data: e.data });
    });
    native.addEventListener("close", (e: Any) => {
      socket.receive({ type: "close", code: e.code, reason: e.reason });
      try {
        native.close(1000);
      } catch { /* closed already */ }
    });
    native.addEventListener("error", () => socket.receive({ type: "error" }));
    native.accept();
    return socket;
  };

  /** Another cell, called in the context of this event. */
  const stubOf = (native: Any) => {
    const base = {
      id: native.id,
      name: native.name ?? native.id?.name,
      fetch: async (input: Any, init?: RequestInit) => {
        const request = new Request(input, init);
        const headers = new Headers(request.headers);
        headers.set("zenith-cells-context", JSON.stringify(calls.getStore() ?? null));
        const r = await native.fetch(new Request(request, { headers }));
        if (r.headers.has("zenith-cell-error")) throw cellErrorOf(await r.json());
        if (!r.webSocket) return r;
        const webSocket = socketOf(r.webSocket);
        return Object.defineProperties(new Response(null), {
          status: { value: 101 },
          webSocket: { value: webSocket },
        });
      },
    };
    return new Proxy(base, {
      get: (t, p) => {
        if (typeof p === "symbol") return undefined;
        if (p in t) return t[p as keyof typeof t];
        if (NOT_RPC.has(p)) return undefined;
        return async (...args: unknown[]) => {
          let sent: unknown;
          try {
            sent = cellEncode(args);
          } catch (e) {
            const why = (e as Error).message;
            throw cellFailure("bad_request", `RPC arguments must be cloneable: ${why}`);
          }
          const out: CellOutcome = await native.zenithCall(calls.getStore() ?? null, p, sent);
          if (out.ok) return cellDecode(out.value);
          throw cellErrorOf(out.error);
        };
      },
    });
  };
  const namespaceOf = (ns: Any): Any => ({
    idFromName: (name: string) => ns.idFromName(name),
    idFromString: (id: string) => ns.idFromString(id),
    newUniqueId: (options?: Any) => ns.newUniqueId(options),
    get: (id: Any) => stubOf(ns.get(id)),
    getByName: (name: string) => stubOf(ns.get(ns.idFromName(name))),
  });

  /** The `env` of a class: without the project's own credentials, and with what its grants allow. */
  const envOf = (env: Any, binding: string) => {
    const out: Any = {};
    for (const name of Object.keys(env)) {
      if (
        ["ZENITH", "ZENITH_CELLS_TOKEN"].includes(name) ||
        // The cron cell is of the engine too, and it calls them.
        (name.startsWith("__Zenith") && binding !== "__ZenithCron")
      ) continue;
      out[name] = project.namespaces.includes(name) ? namespaceOf(env[name]) : env[name];
    }
    const tenant = () => {
      const call = calls.getStore();
      return call?.p ? payload(call.p).who?.tenantId : payload(call?.t)?.tenant;
    };
    const kv = (name: string) => kvNamespace(namespaceOf(env.__ZenithKV), name, tenant);
    const call = (op: string, args: unknown[]) => callZenith(env, binding, op, args);
    const grants = project.grants[binding] ?? [];
    const stream = (op: string, args: unknown[]) => streamZenith(env, binding, op, args);
    return Object.assign(
      out,
      zenithBindings(grants, call, kv, stream),
      dataBindings(grants, call, (op, args, body) => withBodyZenith(env, binding, op, args, body)),
    );
  };

  /** Keeps, next to the alarm, the ticket of the call that armed it. */
  const keepTickets = (storage: Any) => {
    const patch = (o: Any, name: string, make: (own: (...a: Any[]) => Any) => Any) =>
      Object.defineProperty(o, name, { configurable: true, value: make(o[name].bind(o)) });
    const keep = (ticket: unknown) => {
      storage.sql.exec("CREATE TABLE IF NOT EXISTS _zenith_alarm (ticket TEXT)");
      storage.sql.exec("DELETE FROM _zenith_alarm");
      if (ticket) storage.sql.exec("INSERT INTO _zenith_alarm VALUES (?)", ticket);
    };
    const setAlarm = (own: Any) => async (...args: Any[]) => {
      keep(calls.getStore()?.t);
      await own(...args);
    };
    const ticket = (): string | undefined => {
      const there = storage.sql.exec("SELECT 1 FROM sqlite_master WHERE name = '_zenith_alarm'");
      if (!there.toArray().length) return undefined;
      return storage.sql.exec("SELECT ticket FROM _zenith_alarm").toArray()[0]?.ticket;
    };
    patch(storage, "setAlarm", setAlarm);
    patch(storage, "transaction", (own) => (closure: Any) =>
      own((txn: Any) => {
        patch(txn, "setAlarm", setAlarm);
        return closure(txn);
      }));
    patch(storage, "deleteAll", (own) => async (...args: Any[]) => {
      const before = ticket();
      await own(...args);
      if (before && await storage.getAlarm() !== null) keep(before);
    });
    return ticket;
  };

  const upgradeWebSocket = (request: Request) => {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
      throw new TypeError("ctx.upgradeWebSocket() needs a request with Upgrade: websocket");
    }
    const [webSocket, server]: Any[] = Object.values(
      new (globalThis as Any).WebSocketPair(),
    );
    const socket = socketOf(server);
    socket.accept();
    const call = calls.getStore();
    const forget = () => {
      for (const [name, c] of renewed) if (c === call) renewed.delete(name);
    };
    server.addEventListener("close", forget);
    server.addEventListener("error", forget);
    return { response: new Response(null, { status: 101, webSocket } as Any), socket };
  };

  return {
    wrap(Inner, Base, binding) {
      class Cell extends Base {
        #ctx: Any;
        #env: Any;
        #ticket: () => string | undefined;
        #cell: Promise<Any> | undefined;
        constructor(ctx: Any, env: Any) {
          super(ctx, env);
          this.#ctx = ctx;
          this.#env = envOf(env, binding);
          this.#ticket = keepTickets(ctx.storage);
          Object.defineProperty(ctx, "upgradeWebSocket", { value: upgradeWebSocket });
        }
        /**
         * The project's instance. It is made in the first event, not in the constructor above, because its own
         * constructor may call Zenith, and only an event has an identity.
         */
        #instance(): Promise<Any> {
          this.#cell ??= (async () => {
            const waits: Promise<unknown>[] = [];
            const own = this.#ctx.blockConcurrencyWhile.bind(this.#ctx);
            const patch = (value: Any) =>
              Object.defineProperty(this.#ctx, "blockConcurrencyWhile", {
                ...{ configurable: true, value },
              });
            // The first event also waits for what the constructor blocks on.
            patch((closure: Any) => {
              const wait = own(closure);
              waits.push(wait);
              return wait;
            });
            try {
              const cell = new Inner(this.#ctx, this.#env);
              await Promise.all(waits);
              return cell;
            } catch (e) {
              this.#cell = undefined;
              throw e;
            } finally {
              patch(own);
            }
          })();
          return this.#cell;
        }
        /** A method of the cell. The arguments and the answer are encoded: an `Error` loses its code otherwise. */
        zenithCall(call: Any, method: string, args: unknown): Promise<CellOutcome> {
          return calls.run(call ?? undefined, async (): Promise<CellOutcome> => {
            try {
              const cell = await this.#instance();
              const fn = cell[method];
              if (
                method.startsWith("_") || NOT_RPC.has(method) || typeof fn !== "function" ||
                (Object.prototype as Any)[method] === fn
              ) {
                throw new TypeError(`The RPC receiver does not implement the method "${method}".`);
              }
              const value = await fn.apply(cell, cellDecode(args));
              try {
                return { ok: true, value: cellEncode(value) };
              } catch (e) {
                const why = (e as Error).message;
                throw cellFailure("bad_request", `RPC results must be cloneable: ${why}`);
              }
            } catch (e) {
              return { ok: false, error: cellErrorInfo(e) };
            }
          });
        }
        fetch(request: Request): Promise<Response> {
          const call = JSON.parse(request.headers.get("zenith-cells-context") ?? "null");
          const headers = new Headers(request.headers);
          headers.delete("zenith-cells-context");
          const socket = headers.get("zenith-cells-socket");
          headers.delete("zenith-cells-socket");
          return calls.run(call ?? undefined, async () => {
            try {
              const cell = await this.#instance();
              if (typeof cell.fetch !== "function") {
                throw cellFailure("unsupported", `${Inner.name} has no fetch() handler`);
              }
              const r = await cell.fetch(new Request(request, { headers }));
              if (socket && call && r.webSocket) renewed.set(socket, call);
              return r;
            } catch (e) {
              const error = cellErrorInfo(e);
              return Response.json(error, { status: 500, headers: { "zenith-cell-error": "1" } });
            }
          });
        }
        /** The identity of an open WebSocket from now on: another one, or none. False when it is not open here. */
        zenithRenew(socket: string, context: Partial<CellCallContext>): boolean {
          const call = renewed.get(socket);
          // In place: the socket's listeners, and whatever its event left running, hold this object.
          if (call) Object.assign(call, context);
          return !!call;
        }
        runAlarm(info: Any): Promise<void> {
          const t = this.#ticket();
          return calls.run(t ? { t } : undefined, async () => {
            await (await this.#instance()).alarm(info);
          });
        }
      }
      // workerd refuses `setAlarm()` in a class without `alarm()`.
      if (typeof Inner.prototype.alarm === "function") {
        const { runAlarm } = Cell.prototype;
        Object.defineProperty(Cell.prototype, "alarm", { value: runAlarm });
      }
      delete (Cell.prototype as Any).runAlarm;
      Object.defineProperty(Cell, "name", { value: Inner.name });
      return Cell;
    },
  };
}

/** The runtime of the project, as one JavaScript module. */
export const RUNTIME_SOURCE: string = [
  PORTABLE_SOURCE,
  KV_SOURCE,
  DATA_SOURCE,
  CRON_CELL_SOURCE,
  STREAM_SOURCE,
  String(AgentSessionCell),
  String(workerdCells),
  `export { ${ZenithKVCell.name}, ${ZenithD1Cell.name}, ${ZenithCronCell.name}, ${workflowCell.name}, ${AgentSessionCell.name}, ${workerdCells.name} };`,
].join("\n");
