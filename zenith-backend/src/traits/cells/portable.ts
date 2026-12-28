/**
 * @module @zenith/traits/cells/portable
 *
 * The code that runs the same in both runtimes (ADR-019, ADR-025): in this process for the `local` provider, and in
 * workerd, where `generateWorkerdProject` writes these functions, as they are, into the project
 * ({@linkcode PORTABLE_SOURCE}). One source is what keeps the two from drifting apart.
 *
 * So a function here uses only its parameters, web globals and the other functions of the list at the end: no
 * imports, no module constants.
 */
import type { KVNamespace } from "./kv.ts";

/** An error of the cells runtime, from code that also runs in workerd (there it is not a `CellError`). */
export function cellFailure(code: string, message: string): Error {
  return cellErrorOf({ name: "CellError", message, code });
}

/** What of an error crosses to the other side. */
export interface CellErrorInfo {
  /** The error's name. */
  name: string;
  /** Its message. */
  message: string;
  /** Its code: a Parse code, or one of `CellErrorCode`. */
  code?: number | string;
  /** The HTTP status a route answers for it. */
  httpStatus?: number;
}

/**
 * `value` as JSON that {@linkcode cellDecode} turns back into the same value: what `structuredClone` copies (dates,
 * bytes, `Map`, `Set`, `bigint`, `undefined`…), and MongoDB's bytes and ids as bytes and text. Plain JSON stays as it
 * is. Throws a `TypeError` for a function, a symbol, a `RegExp` (one that arrived could hang the reader) or a cycle.
 */
export function cellEncode(value: unknown, parents: unknown[] = []): unknown {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    if (Number.isFinite(value) && !Object.is(value, -0)) return value;
    return { __z: "number", v: Object.is(value, -0) ? "-0" : String(value) };
  }
  if (value === undefined) return { __z: "undefined" };
  if (typeof value === "bigint") return { __z: "bigint", v: String(value) };
  if (typeof value !== "object") throw new TypeError(`a ${typeof value} could not be cloned`);
  if (parents.includes(value)) {
    throw new TypeError("a value that contains itself could not be cloned");
  }
  const inside = [...parents, value];
  if (inside.length > 100) {
    throw new TypeError("a value nested more than 100 levels could not be cloned");
  }
  const each = (v: unknown) => cellEncode(v, inside);
  if (Array.isArray(value)) return Array.from(value, each);
  if (value instanceof Date) {
    const at = value.getTime();
    return { __z: "date", v: Number.isNaN(at) ? null : at };
  }
  const bytes = (type: string, from: Uint8Array) => {
    let text = "";
    for (let i = 0; i < from.length; i += 32768) {
      text += String.fromCharCode(...from.subarray(i, i + 32768));
    }
    return { __z: "bytes", t: type, v: btoa(text) };
  };
  if (value instanceof ArrayBuffer) return bytes("ArrayBuffer", new Uint8Array(value));
  if (ArrayBuffer.isView(value)) {
    const type = value instanceof Uint8Array ? "Uint8Array" : value.constructor.name;
    return bytes(type, new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  }
  if (value instanceof Map) {
    return { __z: "map", v: Array.from(value, ([k, v]) => [each(k), each(v)]) };
  }
  if (value instanceof Set) return { __z: "set", v: Array.from(value, each) };
  if (value instanceof Error) return { __z: "error", v: cellErrorInfo(value) };
  // deno-lint-ignore no-explicit-any
  const bson = value as any;
  if (bson._bsontype === "Binary") {
    return bytes("Uint8Array", bson.buffer.subarray(0, bson.position));
  }
  if (bson._bsontype === "ObjectId") return String(bson);
  // A promise, a stream or a request would arrive as an empty object.
  if (Object.prototype.toString.call(value) !== "[object Object]") {
    throw new TypeError(`${Object.prototype.toString.call(value)} could not be cloned`);
  }
  const entries = Object.entries(value).map(([k, v]) => [k, each(v)]);
  return Object.hasOwn(value, "__z") ? { __z: "object", v: entries } : Object.fromEntries(entries);
}

/** The value {@linkcode cellEncode} encoded. Throws a `TypeError` for an encoding it does not know. */
export function cellDecode(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(cellDecode);
  // `fromEntries` defines each key as the object's own, `__proto__` included.
  if (!Object.hasOwn(value, "__z")) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cellDecode(v)]));
  }
  // deno-lint-ignore no-explicit-any
  const { __z: type, v, t } = value as any;
  switch (type) {
    case "undefined":
      return undefined;
    case "number":
      return Number(v);
    case "bigint":
      return BigInt(v);
    case "date":
      return new Date(v ?? NaN);
    case "bytes": {
      const text = atob(v);
      const out = new Uint8Array(text.length);
      for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
      if (t === "ArrayBuffer") return out.buffer;
      if (t === "Uint8Array") return out;
      const views: Record<string, new (b: ArrayBuffer) => unknown> = {
        Uint8ClampedArray,
        Int8Array,
        Int16Array,
        Uint16Array,
        Int32Array,
        Uint32Array,
        Float32Array,
        Float64Array,
        BigInt64Array,
        BigUint64Array,
        DataView,
      };
      if (!Object.hasOwn(views, t)) break;
      return new views[t](out.buffer);
    }
    case "map":
      return new Map(v.map(([k, x]: [unknown, unknown]) => [cellDecode(k), cellDecode(x)]));
    case "set":
      return new Set(v.map(cellDecode));
    case "error":
      return cellErrorOf(v);
    case "object":
      return Object.fromEntries(v.map(([k, x]: [string, unknown]) => [k, cellDecode(x)]));
  }
  throw new TypeError("not a value of a cell");
}

/** What of `e` crosses to the other side: never its stack. */
export function cellErrorInfo(e: unknown): CellErrorInfo {
  // deno-lint-ignore no-explicit-any
  const x = e as any;
  const code = x?.code;
  return {
    name: String(x?.name ?? "Error"),
    message: String(x?.message ?? e),
    ...(typeof code === "number" || typeof code === "string" ? { code } : {}),
    ...(typeof x?.httpStatus === "number" ? { httpStatus: x.httpStatus } : {}),
  };
}

/** The error {@linkcode cellErrorInfo} describes. */
export function cellErrorOf(info: CellErrorInfo): Error {
  const e = new Error(String(info?.message ?? "error"));
  e.name = String(info?.name ?? "Error");
  if (info?.code !== undefined) Object.assign(e, { code: info.code });
  if (info?.httpStatus !== undefined) Object.assign(e, { httpStatus: info.httpStatus });
  return e;
}

/**
 * The bindings of a cell class with `grants` (`cells.grants`): `env.DB`, `env.AI`, `env.FUNCTIONS`,
 * `env.AGENT_RUNTIME`, and its queues and KV namespaces by name. `call` runs an operation in Zenith, and `stream` one
 * that answers in pieces: directly here, over HTTP from workerd.
 */
export function zenithBindings(
  grants: readonly string[],
  call: (op: string, args: unknown[]) => Promise<unknown>,
  kv: (name: string) => KVNamespace,
  stream: (op: string, args: unknown[]) => ReadableStream<unknown>,
): Record<string, unknown> {
  const env: Record<string, unknown> = {};
  const methods = (piece: string, names: string[]) =>
    Object.fromEntries(
      names.map((n) => [n, (...args: unknown[]) => call(`${piece}.${n}`, args)]),
    );
  for (const grant of grants) {
    const colon = grant.indexOf(":");
    const kind = colon < 0 ? grant : grant.slice(0, colon);
    const name = grant.slice(colon + 1);
    if (kind === "db") {
      env.DB = methods("db", [
        ...["find", "findOne", "count", "insert"],
        ...["update", "updateIf", "increment", "delete"],
      ]);
    } else if (kind === "ai") {
      env.AI = {
        ...methods("ai", ["chat", "run", "rag", "embed"]),
        stream: (...args: unknown[]) => stream("ai.stream", args),
      };
    } else if (kind === "function") env.FUNCTIONS = methods("functions", ["run"]);
    else if (kind === "agents") env.AGENT_RUNTIME = methods("agents", ["turn"]);
    else if (kind === "kv") env[name] = kv(name);
    else if (kind === "queue") {
      env[name] = {
        send: async (body: unknown, options?: { delaySeconds?: number }) => {
          await call("queue.send", [name, [{ body, delaySeconds: options?.delaySeconds }]]);
        },
        sendBatch: async (
          messages: Iterable<{ body: unknown; delaySeconds?: number }>,
          options?: { delaySeconds?: number },
        ) => {
          await call("queue.send", [
            name,
            Array.from(messages, (m) => ({
              body: m.body,
              delaySeconds: m.delaySeconds ?? options?.delaySeconds,
            })),
          ]);
        },
      };
    }
  }
  return env;
}

/** The names of a stub that are not methods of the cell. */
export const NOT_RPC: ReadonlySet<string> = new Set([
  ...["constructor", "fetch", "alarm", "then", "webSocketMessage"],
]);

/** What a {@linkcode CellSocket} tells its listeners. */
export interface CellSocketEvent {
  /** `message`, `close` or `error`. */
  type: string;
  /** `message`: the text, or the bytes as an `ArrayBuffer`. */
  data?: string | ArrayBuffer;
  /** `close`: the code. */
  code?: number;
  /** `close`: the reason. */
  reason?: string;
}

/**
 * One end of a WebSocket with a cell, the same object whatever carries it: `send`, `close` and
 * `addEventListener("message" | "close" | "error")`. What arrives before `accept()` waits for it.
 */
export class CellSocket {
  #out: { send(data: string | ArrayBuffer): void; close(code: number, reason: string): void };
  #run: (event: () => Promise<unknown>) => void;
  #listeners: Array<[string, (e: CellSocketEvent) => unknown]> = [];
  #waiting: CellSocketEvent[] | null = [];
  /** 1 while it is open, 3 once it is closed. */
  readyState = 1;

  /** `out` carries what this end sends; `run` runs the listeners of one event (their context, their turn). */
  constructor(
    out: { send(data: string | ArrayBuffer): void; close(code: number, reason: string): void },
    run: (event: () => Promise<unknown>) => void,
  ) {
    this.#out = out;
    this.#run = run;
  }
  /** Starts delivering events to the listeners. */
  accept(): void {
    const waiting = this.#waiting ?? [];
    this.#waiting = null;
    for (const e of waiting) this.#deliver(e);
  }
  /** Sends a text or bytes. */
  send(data: string | ArrayBuffer | ArrayBufferView): void {
    if (this.readyState !== 1) throw new TypeError("the WebSocket is closed");
    if (typeof data === "string") return this.#out.send(data);
    const bytes = data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    this.#out.send(bytes.slice().buffer);
  }
  /** Closes it, for both ends. */
  close(code = 1000, reason = ""): void {
    if (code !== 1000 && !(code >= 3000 && code <= 4999)) {
      throw new TypeError("a WebSocket is closed with 1000 or a code from 3000 to 4999");
    }
    if (this.readyState !== 1) return;
    this.#out.close(code, reason);
    this.receive({ type: "close", code, reason });
  }
  /** Adds a listener. */
  addEventListener(type: string, listener: (e: CellSocketEvent) => unknown): void {
    this.#listeners.push([type, listener]);
  }
  /** Removes a listener. */
  removeEventListener(type: string, listener: (e: CellSocketEvent) => unknown): void {
    this.#listeners = this.#listeners.filter(([t, l]) => t !== type || l !== listener);
  }
  /** For what carries it: an event of the other end. */
  receive(e: CellSocketEvent): void {
    if (this.readyState !== 1) return;
    if (e.type === "close") this.readyState = 3;
    if (this.#waiting) {
      this.#waiting.push(e);
      return;
    }
    this.#deliver(e);
  }
  #deliver(e: CellSocketEvent): void {
    // A listener that fails is the cell's failure, not the socket's.
    this.#run(() =>
      Promise.all(
        this.#listeners.filter(([type]) => type === e.type).map(async ([, listener]) => {
          try {
            await listener(e);
          } catch (x) {
            console.error("[cells] a WebSocket listener failed:", x);
          }
        }),
      )
    );
  }
}

/** The functions of this file as JavaScript, for the workerd project. */
export const PORTABLE_SOURCE: string = [
  `const NOT_RPC = new Set(${JSON.stringify([...NOT_RPC])});`,
  cellEncode,
  cellDecode,
  cellErrorInfo,
  cellErrorOf,
  cellFailure,
  zenithBindings,
  CellSocket,
].map(String).join("\n");
