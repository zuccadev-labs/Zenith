/**
 * @module @zenith/observability/console-capture
 *
 * What Cloud Code, `Zen.Logger` and the engine write with `console.*` also goes to the app's log, so `/scriptlog` and
 * `/zen/logs` show it. The console still prints everything, unchanged.
 *
 * One wrapper serves the process. A line belongs to the app of the request, job or trigger that wrote it
 * (`zenithContext`); one written outside of them (boot, a timer) belongs to the app when there is only one, and to
 * none when there are several: it is not known whose it is.
 */
import { zenithContext } from "../core/context.ts";
import type { LogLevel } from "../traits/observability/log-buffer.ts";

/** Takes one captured line of an app. */
export type ConsoleSink = (level: LogLevel, args: unknown[]) => void;

const METHODS = {
  debug: "debug",
  log: "info",
  info: "info",
  warn: "warn",
  error: "error",
} as const;
type Method = keyof typeof METHODS;

/** One per app; two engines of the same app in one process (tests) share the latest. */
const sinks = new Map<string, ConsoleSink>();
let installed = false;
let bypass = false;

/** Runs `write` (the logger's own output to the console) without capturing it again. */
export function uncaptured(write: () => void): void {
  const before = bypass;
  bypass = true;
  try {
    write();
  } finally {
    bypass = before;
  }
}

function deliver(level: LogLevel, args: unknown[]): void {
  if (bypass || !sinks.size) return;
  const app = zenithContext.getStore()?.appId;
  const sink = app ? sinks.get(app) : sinks.size === 1 ? [...sinks.values()][0] : undefined;
  if (!sink) return;
  // Whatever the sink prints or throws, the caller's console.log goes on.
  uncaptured(() => {
    try {
      sink(level, args);
    } catch { /* a line that cannot be kept was still printed */ }
  });
}

/** Sends the console lines of `appId` to `sink` until the returned function is called. */
export function captureConsole(appId: string, sink: ConsoleSink): () => void {
  sinks.set(appId, sink);
  if (!installed) {
    installed = true;
    for (const [method, level] of Object.entries(METHODS) as [Method, LogLevel][]) {
      const print = console[method];
      console[method] = (...args: unknown[]) => {
        print.apply(console, args);
        deliver(level, args);
      };
    }
  }
  return () => {
    if (sinks.get(appId) === sink) sinks.delete(appId);
  };
}
