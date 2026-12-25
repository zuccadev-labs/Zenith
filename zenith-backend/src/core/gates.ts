/**
 * @module @zenith/core/gates
 *
 * Request gates (ADR-022): the core's one extension point around routes. A piece publishes a capability whose key
 * ends in `-gate` and the router runs every gate, by `order`, after the route's own access check:
 *
 * - `before` may answer instead of the route (a refusal, a 429). It never opens anything: access was already
 *   decided, and a gate only refuses or annotates.
 * - `after` sees the outcome (status, ok/error/denied, duration). It must not throw or wait: the response is
 *   already decided, and an error in a gate is logged and dropped.
 *
 * Without pieces that publish gates the router does exactly what it did before.
 */
import type { RouteAccess } from "./route-collection.ts";

/** What a gate sees of the route that serves the request. */
export interface GateRoute {
  method: string;
  /** The route template (`/classes/:className`), not the concrete path. */
  path: string;
  access: RouteAccess;
  /** The micro-app an inbound route belongs to (core/inbound.ts); it wins over the apps' path prefixes. */
  app?: string;
}

export interface GateContext {
  req: Request;
  /** The request context with the caller (`master`, `user`, `apiKey`, `tenantId`, `principal`, `params`). */
  // deno-lint-ignore no-explicit-any
  ctx: any;
  route: GateRoute;
  /** The Cloud Code function a `/functions/:functionName` request (or an MCP tool call) runs. */
  functionName?: string;
}

export type GateResult = "ok" | "error" | "denied";

export interface GateOutcome {
  status: number;
  result: GateResult;
  durationMs: number;
}

export interface RequestGate {
  /** Lower runs first. Licenses use 100 and quotas 200. */
  order: number;
  before?(g: GateContext): Promise<Response | void> | Response | void;
  after?(g: GateContext, outcome: GateOutcome): void;
}

/** Whether a capability key holds a gate. */
export function isGateKey(key: string): boolean {
  return key.endsWith("-gate");
}

function isGate(v: unknown): v is RequestGate {
  if (!v || typeof v !== "object") return false;
  const g = v as Record<string, unknown>;
  return typeof g.order === "number" &&
    (typeof g.before === "function" || typeof g.after === "function");
}

/** Every gate the composed traits publish, in run order. */
export function collectGates(traits: Record<string, unknown>): RequestGate[] {
  const out: RequestGate[] = [];
  for (const [key, value] of Object.entries(traits)) {
    if (isGateKey(key) && isGate(value)) out.push(value);
  }
  return out.sort((a, b) => a.order - b.order);
}

/** Parse codes that mean "not allowed" rather than "failed": 119 forbidden, 101 not found or no access, 209 session. */
const DENIED_CODES = new Set([101, 119, 209]);

/**
 * The outcome class of a response: 401/403/429 are `denied`, any other 4xx/5xx is `error`. A handler can say it
 * better through `ctx.outcome` (Cloud Code does when a function throws 119, 101 or 209) without changing the
 * response.
 */
export function classify(status: number, hint?: unknown): GateResult {
  if (hint === "ok" || hint === "error" || hint === "denied") return hint;
  if (status === 401 || status === 403 || status === 429) return "denied";
  return status >= 400 ? "error" : "ok";
}

/** The outcome hint of a Parse error code thrown by Cloud Code. */
export function outcomeOfCode(code: unknown): GateResult {
  return typeof code === "number" && DENIED_CODES.has(code) ? "denied" : "error";
}

/** Runs `before` of every gate; the first response stops the chain and is returned. */
export async function runBefore(
  gates: readonly RequestGate[],
  g: GateContext,
): Promise<Response | undefined> {
  for (const gate of gates) {
    if (!gate.before) continue;
    const r = await gate.before(g);
    if (r instanceof Response) return r;
  }
  return undefined;
}

/** Runs `after` of every gate. A gate that throws is reported and skipped; it never affects the response. */
export function runAfter(
  gates: readonly RequestGate[],
  g: GateContext,
  outcome: GateOutcome,
): void {
  for (const gate of gates) {
    if (!gate.after) continue;
    try {
      gate.after(g, outcome);
    } catch (e) {
      console.warn(`[gates] after() failed: ${(e as Error).message}`);
    }
  }
}

/** Creates indexes once the database is connected; a database without them (or a failure) only warns. */
export async function ensureIndexes(
  // deno-lint-ignore no-explicit-any
  db: any,
  piece: string,
  specs: Array<[cls: string, spec: Record<string, 1 | -1>, opts?: {
    unique?: boolean;
    partialFilterExpression?: Record<string, unknown>;
    expireAfterSeconds?: number;
  }]>,
): Promise<void> {
  if (typeof db?.supports === "function" && !db.supports("createIndex")) return;
  for (const [cls, spec, opts] of specs) {
    try {
      await db.createIndex(cls, spec, opts ?? {});
    } catch (e) {
      console.warn(`[${piece}] index on ${cls} not created: ${(e as Error).message}`);
    }
  }
}
