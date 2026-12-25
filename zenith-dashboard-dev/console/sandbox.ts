/**
 * Runs what is typed in the JavaScript console, with Parse's SDK. This page has an origin of its own and no network:
 * its requests go to the dashboard by message, and the dashboard sends them with its own limits.
 */
import Parse from "parse";
import type { FromSandbox, ToSandbox } from "./protocol";

const post = (message: FromSandbox) => parent.postMessage(message, "*");

let last = 0;
const waiting = new Map<number, (answer: { status: number; body: unknown }) => void>();
const ask = (method: string, path: string, body?: unknown) =>
  new Promise<{ status: number; body: unknown }>((done) => {
    const id = ++last;
    waiting.set(id, done);
    post({ type: "request", id, method, path, body });
  });

async function rest(method: string, path: string, body?: unknown): Promise<unknown> {
  const answer = await ask(method, path.startsWith("/") ? path : `/${path}`, body);
  if (answer.status >= 200 && answer.status < 300) return answer.body;
  const e = answer.body as { code?: number; error?: string } | null;
  throw new Parse.Error(e?.code ?? answer.status, e?.error ?? `HTTP ${answer.status}`);
}

const memory = new Map<string, string>();
Parse.CoreManager.setStorageController({
  async: 0,
  getItem: (key: string) => memory.get(key) ?? null,
  setItem: (key: string, value: string) => void memory.set(key, value),
  removeItem: (key: string) => void memory.delete(key),
  getAllKeys: () => [...memory.keys()],
  clear: () => memory.clear(),
} as never);
Parse.initialize("dashboard", "none");
// Only for the SDK: the address is never asked.
Parse.serverURL = "https://zenith.invalid";
Parse.CoreManager.setRESTController({
  async request(method: string, path: string, data?: Record<string, unknown>, options?: { returnStatus?: boolean }) {
    const body = await rest(method, path, data) as Record<string, unknown>;
    return options?.returnStatus && body && typeof body === "object" && !Array.isArray(body)
      ? { ...body, _status: 200, _headers: {} }
      : body;
  },
  ajax: () => Promise.reject(new Parse.Error(Parse.Error.OTHER_CAUSE, "Files are uploaded from the class browser.")),
} as never);

export function show(value: unknown, seen = new Set<unknown>()): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "undefined";
  if (typeof value === "function") return `[function ${value.name || "anonymous"}]`;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  try {
    return JSON.stringify(value, (_k, v) => {
      if (typeof v === "bigint") return `${v}n`;
      if (typeof v === "object" && v !== null) {
        if (seen.has(v)) return "[seen before]";
        seen.add(v);
      }
      return v;
    }, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

for (const level of ["debug", "log", "info", "warn", "error"] as const) {
  console[level] = (...args: unknown[]) =>
    post({ type: "log", level: level === "log" ? "info" : level, text: args.map((a) => show(a)).join(" ") });
}

const AsyncFunction = (async () => {}).constructor as new (...names: string[]) => (...args: unknown[]) => Promise<unknown>;

/** The value of an expression, or what a body with `return` gives back. */
function compile(code: string): (...args: unknown[]) => Promise<unknown> {
  try {
    return new AsyncFunction("Parse", "rest", `return (${code.replace(/;\s*$/, "")}\n)`);
  } catch {
    return new AsyncFunction("Parse", "rest", code);
  }
}

addEventListener("message", async (event: MessageEvent<ToSandbox>) => {
  if (event.source !== parent) return;
  const message = event.data;
  if (message.type === "answer") {
    waiting.get(message.id)?.(message);
    waiting.delete(message.id);
    return;
  }
  try {
    const value = await compile(message.code)(Parse, rest);
    post({ type: "done", ok: true, text: value === undefined ? undefined : show(value) });
  } catch (e) {
    const code = e instanceof Parse.Error ? ` (${e.code})` : "";
    post({ type: "done", ok: false, text: `${show(e)}${code}` });
  }
});
post({ type: "ready" });
