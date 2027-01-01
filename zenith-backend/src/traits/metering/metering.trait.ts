/**
 * Metering of every request (ADR-022): who used what, for quotas and invoices, whatever the credential.
 *
 * - **What counts:** every request that reaches a route, except with master access: signed-in users, API keys and
 *   customers' OAuth tokens, and requests an inbound route verified (webhooks). One counter per app, customer,
 *   micro-app, subject (`user:<id>`, `key:<id>`, `oauth:<sub>`, `inbound:<app>`), operation (`fn:<name>` or `METHOD /route/:template`) and UTC day, split into `ok`, `error` and
 *   `denied` (gates.ts, classify). Billable is `ok` + `error`. A `Zen.Cloud.run` inside a request into another
 *   micro-app counts as well, as `fn:<name>` of the target's micro-app (core/cloud.ts, through `record` and `check`). A superadmin acting in a customer counts as
 *   `operator:<id>`: shown, never billed, outside the customer's quotas, with its own per-minute cap.
 * - **Where:** `_UsageDay`, one document per counter. Counts go to an in-memory buffer and are written every 10 s
 *   with atomic increments, so replicas add to the same documents; nothing waits on the database during a request.
 * - **Quotas:** `setQuotaPolicy` (the licenses piece installs one) gives `requestsPerMonth`, `requestsPerMinute`
 *   and `requestsPerSecond` per customer and micro-app. Over any, 429 with code 155 and `Retry-After`. The month
 *   total is kept in memory and read again once a minute, so what other replicas counted arrives late by that much; the minute and second counts live in the ratelimit store (shared by
 *   replicas when it is MongoDB); the second count, without one, in this process.
 * - **Safety cap:** whatever the license (unlimited ones too), a customer makes at most
 *   `ZENITH_TENANT_SAFETY_RPS` requests per second on each replica (default {@link DEFAULT_TENANT_SAFETY_RPS}),
 *   counted in memory so it costs no database round trip. It is not part of any plan: it protects the server, not
 *   a business limit. The operator has its own cap instead.
 * - **Reports:** `GET /metering/usage` (JSON) and `GET /metering/usage.csv` (to invoice).
 */
import { content, describeAnswers, mapOf, object } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import {
  ensureIndexes,
  type GateContext,
  type GateOutcome,
  type GateResult,
  type RequestGate,
} from "../../core/gates.ts";
import { sha256Hex } from "../../core/crypto.ts";

export const USAGE_DAY_CLASS = "_UsageDay";

/** What a quota is asked about. */
export interface QuotaSubject {
  appId: string;
  tenantId: string;
  microApp?: string;
  subject: string;
  metric: "requestsPerMonth" | "requestsPerMinute" | "requestsPerSecond";
}

/** The limit of `metric` for a customer (and micro-app), or nothing for no limit. */
export type MeteringQuotaPolicy = (
  q: QuotaSubject,
) => number | undefined | null | Promise<number | undefined | null>;

interface Counter {
  appId: string;
  tenantId: string;
  microApp: string;
  subject: string;
  operation: string;
  day: string;
  ok: number;
  error: number;
  denied: number;
  /** What the operation measures, when it is not requests (`media:seconds`): never billed as one. */
  units?: number;
}

export interface MeteringOptions {
  flushIntervalMs?: number;
  now?: () => number;
  /** Requests per second a customer may make on this replica, whatever its license. */
  tenantSafetyRps?: number;
}

/** Requests per second per customer and replica when `ZENITH_TENANT_SAFETY_RPS` is not set. */
export const DEFAULT_TENANT_SAFETY_RPS = 300;

/** `ZENITH_TENANT_SAFETY_RPS`: a positive whole number, or the default (with a warning when it is not one). */
export function tenantSafetyRpsFromEnv(): number {
  let raw: string | undefined;
  try {
    raw = Deno.env.get("ZENITH_TENANT_SAFETY_RPS");
  } catch (_e) {
    raw = undefined;
  }
  if (raw === undefined || raw === "") return DEFAULT_TENANT_SAFETY_RPS;
  const n = Number(raw);
  if (Number.isInteger(n) && n > 0) return n;
  console.warn(
    `[metering] ZENITH_TENANT_SAFETY_RPS=${
      JSON.stringify(raw)
    } is not a positive whole number; using ${DEFAULT_TENANT_SAFETY_RPS}.`,
  );
  return DEFAULT_TENANT_SAFETY_RPS;
}

const NONE = "-";
/** What a month can be broken down by. */
const BREAKDOWNS: readonly string[] = ["tenantId", "microApp", "subject", "operation", "day"];
/** Counters read at a time. */
const PAGE = 5_000;
/** Counters written at a time. */
const WRITES = 20;
/** How long a month total is trusted before reading again what the other replicas counted. */
const MONTH_REFRESH_MS = 60_000;
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);
const monthOf = (t: number) => new Date(t).toISOString().slice(0, 7);

/** Requests per minute an operator may make while acting in customers, whatever the customers' licences. */
export const OPERATOR_REQUESTS_PER_MINUTE = 120;

/** Whether a subject is the operator acting in a customer: counted, never billed nor against the customer's quota. */
export const isOperatorSubject = (subject: string): boolean => subject.startsWith("operator:");

/**
 * The subject of a principal: `user:<id>`, `key:<id>` (a device key too), `oauth:<sub>`, or `operator:<id>` for a superadmin acting
 * in a customer; undefined for master and anonymous.
 */
// deno-lint-ignore no-explicit-any
export function subjectOf(ctx: any): string | undefined {
  const p = ctx?.principal;
  if (!p || p.kind === "master") return undefined;
  // The operator acting in a customer (Zen-Act-As-Operator) is recorded under its own subject, never billed.
  if (p.kind === "user") return p.operator ? `operator:${p.userId}` : `user:${p.userId}`;
  if (p.kind === "apiKey") return `key:${p.keyId}`;
  // A person's device key is metered as a key, never as the person.
  if (p.kind === "device") return `key:${p.keyId}`;
  if (p.kind === "oauth") return `oauth:${p.sub}`;
  // A request an inbound route verified (a webhook): billed to its customer under the app's inbound subject.
  if (p.kind === "inbound") return `inbound:${p.app}`;
  return undefined;
}

/** The operation of a request: the function it runs, or its method and route template. */
export function operationOf(g: GateContext): string {
  return g.functionName ? `fn:${g.functionName}` : `${g.route.method} ${g.route.path}`;
}

const csvCell = (v: unknown) => {
  const s = String(v ?? "");
  // Formula injection: a cell a spreadsheet would evaluate starts with a quote.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/**
 * @barrits-trait ZenithMetering
 * @barrits-summary ZenithMetering
 * @barrits-provides metering, metering-gate, metering-routes
 * @barrits-consumes db
 * @barrits-state buffer
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const MeteringTrait = createTraitDescriptor({
  name: "ZenithMetering",
  provides: ["metering", "metering-gate", "metering-routes"],
  consumes: ["db"],
  state: ["buffer"],
  runtimes: ["deno"],
  summary:
    "Metering of every request (sessions, API keys, OAuth) per customer, micro-app, subject, operation and day, with monthly and per-minute quotas and CSV for invoicing.",
  // deno-lint-ignore no-explicit-any
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const cfg = {
      flushIntervalMs: 10_000,
      now: () => Date.now(),
      tenantSafetyRps: tenantSafetyRpsFromEnv(),
    };
    let buffer = new Map<string, Counter>();
    /** Billable requests of a customer's micro-app this month, as last read plus what this process added. */
    const monthTotals = new Map<string, { total: number; at: number; reading: boolean }>();
    let policy: MeteringQuotaPolicy | null = null;
    let timer: ReturnType<typeof setInterval> | undefined;
    let flushing: Promise<unknown> = Promise.resolve();

    const idOf = async (c: Omit<Counter, "ok" | "error" | "denied">) =>
      (await sha256Hex(
        `usage-day\0${c.appId}\0${c.tenantId}\0${c.microApp}\0${c.subject}\0${c.operation}\0${c.day}`,
      )).slice(0, 24);
    const monthKey = (appId: string, tenantId: string, microApp: string, month: string) =>
      `${appId}\0${tenantId}\0${microApp}\0${month}`;

    type Sums = { ok: number; error: number; denied: number };
    /** The counters matching `where`, a page at a time and in the order of their id: never all of them in memory. */
    const pages = async function* (where: Record<string, unknown>) {
      for (let after = "";;) {
        const rows = await db.find(
          USAGE_DAY_CLASS,
          after ? { ...where, objectId: { $gt: after } } : where,
          { limit: PAGE, order: "objectId" },
        );
        yield rows;
        if (rows.length < PAGE) return;
        after = rows[rows.length - 1].objectId;
      }
    };
    /** The counters matching `where` added up by each of `fields`; the database adds them when it can. */
    const sumBy = async (
      where: Record<string, unknown>,
      fields: readonly string[],
    ): Promise<Array<Record<string, Sums>>> => {
      if (typeof db.supports === "function" && db.supports("aggregate")) {
        return await Promise.all(fields.map(async (field) => {
          const rows = await db.aggregate(USAGE_DAY_CLASS, [
            { $match: where },
            {
              $group: {
                objectId: `$${field}`,
                ok: { $sum: "$ok" },
                error: { $sum: "$error" },
                denied: { $sum: "$denied" },
              },
            },
            { $sort: { objectId: 1 } },
          ]);
          // deno-lint-ignore no-explicit-any
          return Object.fromEntries(rows.map((r: any) => [
            String(r.objectId),
            { ok: r.ok ?? 0, error: r.error ?? 0, denied: r.denied ?? 0 },
          ]));
        }));
      }
      const out: Array<Record<string, Sums>> = fields.map(() => ({}));
      for await (const rows of pages(where)) {
        for (const r of rows) {
          fields.forEach((field, i) => {
            const o = out[i][String(r[field])] ??= { ok: 0, error: 0, denied: 0 };
            o.ok += r.ok ?? 0;
            o.error += r.error ?? 0;
            o.denied += r.denied ?? 0;
          });
        }
      }
      return out.map((o) =>
        Object.fromEntries(Object.entries(o).sort(([a], [b]) => a < b ? -1 : 1))
      );
    };
    /** What was measured besides requests, by operation. */
    const sumUnits = async (where: Record<string, unknown>): Promise<Record<string, number>> => {
      const out: Record<string, number> = {};
      for await (const rows of pages({ ...where, units: { $gt: 0 } })) {
        for (const r of rows) out[r.operation] = (out[r.operation] ?? 0) + r.units;
      }
      return out;
    };
    /** The billable part of a breakdown by subject: the operator's requests are never billed. */
    const billable = (bySubject: Record<string, Sums>) =>
      Object.entries(bySubject).reduce(
        (n, [subject, o]) => isOperatorSubject(subject) ? n : n + o.ok + o.error,
        0,
      );

    const readMonth = (
      appId: string,
      tenantId: string,
      microApp: string,
      month: string,
    ): Promise<number> => {
      // In turn with the flushes: a counter being written is neither in the buffer nor in the rows yet.
      const run = flushing.then(() => readMonthNow(appId, tenantId, microApp, month));
      flushing = run.catch(() => {});
      return run;
    };
    const readMonthNow = async (
      appId: string,
      tenantId: string,
      microApp: string,
      month: string,
    ): Promise<number> => {
      const [bySubject] = await sumBy({ appId, tenantId, microApp, month }, ["subject"]);
      let total = billable(bySubject);
      // What this process has counted and not written yet is not in the rows.
      for (const c of buffer.values()) {
        if (
          c.appId === appId && c.tenantId === tenantId && c.microApp === microApp &&
          c.day.startsWith(month) && !isOperatorSubject(c.subject)
        ) total += c.ok + c.error;
      }
      return total;
    };
    const monthTotal = async (appId: string, tenantId: string, microApp: string) => {
      const month = monthOf(cfg.now());
      const key = monthKey(appId, tenantId, microApp, month);
      const known = monthTotals.get(key);
      if (!known) {
        const total = await readMonth(appId, tenantId, microApp, month);
        monthTotals.set(key, { total, at: cfg.now(), reading: false });
        return total;
      }
      // Other replicas count too: read again now and then, without making the request wait.
      if (!known.reading && cfg.now() - known.at >= MONTH_REFRESH_MS) {
        known.reading = true;
        void readMonth(appId, tenantId, microApp, month).then(
          (total) => {
            known.total = total;
          },
          (e) => console.warn(`[metering] month total not refreshed: ${(e as Error).message}`),
        ).finally(() => {
          known.at = cfg.now();
          known.reading = false;
        });
      }
      return known.total;
    };

    const record = (c: Omit<Counter, "ok" | "error" | "denied">, result: GateResult) => {
      const key = JSON.stringify([c.appId, c.tenantId, c.microApp, c.subject, c.operation, c.day]);
      const row = buffer.get(key) ?? { ...c, ok: 0, error: 0, denied: 0 };
      row[result]++;
      buffer.set(key, row);
      if (result !== "denied" && !isOperatorSubject(c.subject)) {
        const mk = monthKey(c.appId, c.tenantId, c.microApp, c.day.slice(0, 7));
        const known = monthTotals.get(mk);
        if (known) known.total++;
      }
    };

    const write = async (c: Counter) => {
      const id = await idOf(c);
      const inc = {
        ok: { __op: "Increment", amount: c.ok },
        error: { __op: "Increment", amount: c.error },
        denied: { __op: "Increment", amount: c.denied },
        ...(c.units ? { units: { __op: "Increment", amount: c.units } } : {}),
      };
      if (await db.updateIf(USAGE_DAY_CLASS, id, {}, inc)) return;
      try {
        await db.create(USAGE_DAY_CLASS, { objectId: id, ...c, month: c.day.slice(0, 7) });
      } catch (e) {
        // Another replica inserted it first: add to its document.
        if (!(await db.updateIf(USAGE_DAY_CLASS, id, {}, inc))) throw e;
      }
    };

    const flush = (): Promise<number> => {
      const run = flushing.then(async () => {
        const pending = buffer;
        buffer = new Map();
        let written = 0;
        const counters = [...pending];
        const one = async ([key, c]: [string, Counter]) => {
          try {
            await write(c);
            written++;
          } catch (e) {
            const again = buffer.get(key);
            if (again) {
              again.ok += c.ok;
              again.error += c.error;
              again.denied += c.denied;
              if (c.units) again.units = (again.units ?? 0) + c.units;
            } else buffer.set(key, c);
            console.warn(`[metering] flush failed: ${(e as Error).message}`);
          }
        };
        for (let i = 0; i < counters.length; i += WRITES) {
          await Promise.all(counters.slice(i, i + WRITES).map(one));
        }
        // Months that ended are not needed for quotas.
        const month = monthOf(cfg.now());
        for (const k of monthTotals.keys()) if (!k.endsWith(`\0${month}`)) monthTotals.delete(k);
        return written;
      });
      flushing = run.catch(() => {});
      return run;
    };

    const tooMany = (error: string, retryAfter: number) =>
      new Response(JSON.stringify({ code: 155, error }), {
        status: 429,
        headers: { "content-type": "application/json", "Retry-After": String(retryAfter) },
      });

    /** Per-minute counts of operators when there is no shared ratelimit store (per process). */
    const operatorWindows = new Map<string, { start: number; n: number }>();
    const operatorHit = async (key: string): Promise<number> => {
      const store = deps.traits["ratelimit"]?.store;
      if (store?.hit) return await store.hit(key, 60_000);
      const now = cfg.now();
      const w = operatorWindows.get(key);
      if (!w || now - w.start >= 60_000) {
        operatorWindows.set(key, { start: now, n: 1 });
        return 1;
      }
      return ++w.n;
    };

    /**
     * Fixed windows counted in this process: the safety cap, and quotas when there is no ratelimit store. Monotonic
     * time (performance.now), O(1) per hit; finished windows are swept every few seconds by an unref'd timer.
     */
    const localWindows = new Map<string, { start: number; ms: number; n: number }>();
    let sweeper: ReturnType<typeof setInterval> | undefined;
    const sweepLocal = () => {
      const now = performance.now();
      for (const [k, w] of localWindows) if (now - w.start >= w.ms) localWindows.delete(k);
      if (!localWindows.size && sweeper !== undefined) {
        clearInterval(sweeper);
        sweeper = undefined;
      }
    };
    const localHit = (key: string, windowMs: number): number => {
      const now = performance.now();
      const w = localWindows.get(key);
      if (w && now - w.start < windowMs) return ++w.n;
      localWindows.set(key, { start: now, ms: windowMs, n: 1 });
      if (sweeper === undefined) {
        sweeper = setInterval(sweepLocal, 5_000);
        Deno.unrefTimer(sweeper);
      }
      return 1;
    };

    const gate: RequestGate = {
      order: 200,
      async before(g) {
        const subject = subjectOf(g.ctx);
        const tenantId = g.ctx.tenantId;
        if (!subject || !tenantId) return;
        const appId = String(g.ctx.appId ?? "");
        // The operator: its own per-minute cap, never the customer's quotas.
        if (isOperatorSubject(subject)) {
          try {
            if (
              (await operatorHit(`meter:operator:${appId}:${subject}`)) >
                OPERATOR_REQUESTS_PER_MINUTE
            ) {
              return tooMany(
                `Operator rate limit of ${OPERATOR_REQUESTS_PER_MINUTE} requests per minute reached.`,
                60,
              );
            }
          } catch (e) {
            console.warn(`[metering] operator rate check failed: ${(e as Error).message}`);
          }
          return;
        }
        // The safety cap: not a plan's, so it holds for unlimited licenses too.
        if (localHit(`safety\0${appId}\0${tenantId}`, 1_000) > cfg.tenantSafetyRps) {
          return tooMany(
            `Safety limit of ${cfg.tenantSafetyRps} requests per second per customer reached.`,
            1,
          );
        }
        if (!policy) return;
        const microApp = g.ctx.microApp ?? NONE;
        const q = { appId, tenantId, microApp: g.ctx.microApp, subject };
        try {
          const perSecond = await policy({ ...q, metric: "requestsPerSecond" });
          if (typeof perSecond === "number") {
            const key = `meter:s:${appId}:${tenantId}:${microApp}`;
            const store = deps.traits["ratelimit"]?.store;
            const n = store?.hit ? await store.hit(key, 1_000) : localHit(key, 1_000);
            if (n > perSecond) {
              return tooMany(`Rate limit of ${perSecond} requests per second reached.`, 1);
            }
          }
          const perMinute = await policy({ ...q, metric: "requestsPerMinute" });
          if (typeof perMinute === "number") {
            const key = `meter:${appId}:${tenantId}:${microApp}`;
            const store = deps.traits["ratelimit"]?.store;
            const n = store?.hit ? await store.hit(key, 60_000) : localHit(key, 60_000);
            if (n > perMinute) {
              return tooMany(`Rate limit of ${perMinute} requests per minute reached.`, 60);
            }
          }
          const perMonth = await policy({ ...q, metric: "requestsPerMonth" });
          if (typeof perMonth === "number") {
            if ((await monthTotal(appId, tenantId, microApp)) >= perMonth) {
              const now = new Date(cfg.now());
              const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1);
              return tooMany(
                `Monthly quota of ${perMonth} requests reached.`,
                Math.ceil((next - now.getTime()) / 1000),
              );
            }
          }
        } catch (e) {
          // A quota that cannot be checked never fails the request.
          console.warn(`[metering] quota check failed: ${(e as Error).message}`);
        }
      },
      after(g: GateContext, outcome: GateOutcome) {
        // A route that meters its own work (mcp counts each tool call as fn:<name>).
        if (g.ctx.skipMetering) return;
        const subject = subjectOf(g.ctx);
        if (!subject) return;
        record({
          appId: String(g.ctx.appId ?? ""),
          tenantId: g.ctx.tenantId ?? NONE,
          microApp: g.ctx.microApp ?? NONE,
          subject,
          operation: operationOf(g),
          day: dayOf(cfg.now()),
        }, outcome.result);
      },
    };

    /**
     * The usage of a month (`YYYY-MM`), optionally of one customer: totals and breakdowns, all of them or the ones in
     * `by`. A month has a line per person in `bySubject`: a panel that does not show it leaves it out.
     */
    const usage = async (
      appId: string,
      month: string,
      tenantId?: string,
      by: readonly string[] = BREAKDOWNS,
    ) => {
      await flush();
      const where: Record<string, unknown> = { appId, month };
      if (tenantId) where.tenantId = tenantId;
      const [byMicroApp, bySubject, byOperation, byDay, byTenant] = await sumBy(where, [
        "microApp",
        "subject",
        "operation",
        "day",
        ...(tenantId ? [] : ["tenantId"]),
      ]);
      const totals = { ok: 0, error: 0, denied: 0, billable: 0 };
      for (const o of Object.values(byDay)) {
        totals.ok += o.ok;
        totals.error += o.error;
        totals.denied += o.denied;
      }
      // The operator's requests are counted and shown (bySubject, operator) but never billed.
      totals.billable = billable(bySubject);
      const operator = totals.ok + totals.error - totals.billable;
      const units = await sumUnits(where);
      const names = by.includes("tenantId") && deps.traits["tenantManager"]?.names;
      return {
        month,
        ...(tenantId ? { tenantId } : {}),
        // `operator` only when there is any: the shape of a month without the operator is unchanged.
        totals: operator ? { ...totals, operator } : totals,
        ...(by.includes("tenantId") ? { byTenant } : {}),
        ...(names && byTenant
          ? { names: await names(Object.keys(byTenant).filter((id) => id !== NONE)) }
          : {}),
        ...(by.includes("microApp") ? { byMicroApp } : {}),
        ...(by.includes("subject") ? { bySubject } : {}),
        ...(by.includes("operation") ? { byOperation } : {}),
        ...(by.includes("day") ? { byDay } : {}),
        // Only when something was measured: a month of requests keeps its shape.
        ...(Object.keys(units).length ? { units } : {}),
      };
    };

    /** The month as CSV, in pieces: a day at a time and each day by pages, so a large month does not fill the memory. */
    const csvParts = async function* (
      appId: string,
      month: string,
      tenantId?: string,
    ): AsyncGenerator<string> {
      await flush();
      yield "day,tenantId,microApp,subject,operation,ok,error,denied,billable,units\n";
      for (let d = 1; d <= 31; d++) {
        const day = `${month}-${String(d).padStart(2, "0")}`;
        for await (const rows of pages({ appId, day, ...(tenantId ? { tenantId } : {}) })) {
          let out = "";
          for (const r of rows) {
            out += [
              r.day,
              r.tenantId,
              r.microApp,
              r.subject,
              r.operation,
              r.ok ?? 0,
              r.error ?? 0,
              r.denied ?? 0,
              isOperatorSubject(String(r.subject ?? "")) ? 0 : (r.ok ?? 0) + (r.error ?? 0),
              r.units ?? 0,
            ].map(csvCell).join(",") + "\n";
          }
          if (out) yield out;
        }
      }
    };
    const csv = async (appId: string, month: string, tenantId?: string) => {
      let out = "";
      for await (const part of csvParts(appId, month, tenantId)) out += part;
      return out;
    };

    const monthParam = (req: Request): string | null => {
      const m = new URL(req.url).searchParams.get("month") ?? monthOf(cfg.now());
      return /^\d{4}-(0[1-9]|1[0-2])$/.test(m) ? m : null;
    };
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    // deno-lint-ignore no-explicit-any
    const isMaster = (ctx: any) => ctx.master === true || ctx.masterKey === true;

    const routes = [
      {
        method: "GET" as const,
        path: "/metering/usage",
        readOnly: true,
        access: "user" as const,
        scope: "analytics:read" as const,
        _openapi: {
          tag: "Metering",
          summary: "Consumo de un mes",
          description:
            "Totales y desglose por cliente, micro-app, sujeto, operación y día. Una key de un cliente con analytics:read solo ve su cliente; el acceso master, cualquiera (tenantId).",
          parameters: [
            { name: "month", in: "query", schema: { type: "string", example: "2026-12" } },
            { name: "tenantId", in: "query", schema: { type: "string" } },
            {
              name: "by",
              in: "query",
              schema: {
                type: "string",
                description: "Solo estos desgloses: tenantId, microApp, subject, operation, day",
              },
            },
          ],
        },
        // deno-lint-ignore no-explicit-any
        handler: async (req: Request, ctx: any) => {
          const month = monthParam(req);
          if (!month) return json({ code: 142, error: "month: YYYY-MM." }, 400);
          let tenantId = new URL(req.url).searchParams.get("tenantId") ?? undefined;
          if (!isMaster(ctx)) {
            if (!ctx.apiKey?.tenantId) {
              return json({
                code: 119,
                error: "Only a key of a tenant, or master access, reads usage.",
              }, 403);
            }
            tenantId = ctx.apiKey.tenantId;
          }
          const by = new URL(req.url).searchParams.get("by")?.split(",") ?? BREAKDOWNS;
          const wrong = by.find((name) => !BREAKDOWNS.includes(name));
          if (wrong !== undefined) {
            return json({ code: 142, error: `by: ${BREAKDOWNS.join(", ")}.` }, 400);
          }
          return json(await usage(ctx.appId, month, tenantId, by));
        },
      },
      {
        method: "GET" as const,
        path: "/metering/usage.csv",
        readOnly: "as-is" as const,
        _openapi: {
          tag: "Metering",
          summary: "Consumo de un mes en CSV, para facturar",
          parameters: [{
            name: "month",
            in: "query",
            schema: { type: "string", example: "2026-12" },
          }, { name: "tenantId", in: "query", schema: { type: "string" } }],
        },
        // deno-lint-ignore no-explicit-any
        handler: async (req: Request, ctx: any) => {
          const month = monthParam(req);
          if (!month) return json({ code: 142, error: "month: YYYY-MM." }, 400);
          const tenantId = new URL(req.url).searchParams.get("tenantId") ?? undefined;
          const parts = csvParts(ctx.appId, month, tenantId);
          // The first read happens before answering: if the database is away, this is an error and not a cut file.
          const first = await parts.next();
          const text = new TextEncoder();
          const body = new ReadableStream<Uint8Array>({
            start: (c) => c.enqueue(text.encode(first.value ?? "")),
            pull: async (c) => {
              const { value, done } = await parts.next();
              if (done) c.close();
              else c.enqueue(text.encode(value));
            },
            cancel: async () => void await parts.return(undefined),
          });
          return new Response(body, {
            headers: {
              "content-type": "text/csv; charset=utf-8",
              "content-disposition": `attachment; filename="usage-${
                tenantId ? `${tenantId.replace(/[^\w-]/g, "")}-` : ""
              }${month}.csv"`,
            },
          });
        },
      },
    ];

    const counts = object({ ok: "integer!", error: "integer!", denied: "integer!" });
    const totals = { ok: "integer!", error: "integer!", denied: "integer!", billable: "integer!" };
    describeAnswers(routes, {
      "GET /metering/usage": object({
        month: "string! 2026-12",
        tenantId: "string",
        totals: object({ ...totals, operator: "integer Peticiones del operador, si las hay" }),
        byTenant: mapOf(counts, "Por cliente; no sale si se pide uno"),
        names: mapOf({ type: "string" }, "El nombre de cada cliente"),
        byMicroApp: mapOf(counts, "Por micro-app"),
        bySubject: mapOf(counts, "Por usuario, API key…"),
        byOperation: mapOf(counts, "Por operación"),
        byDay: mapOf(counts, "Por día"),
      }, { required: ["totals"] }),
      "GET /metering/usage.csv": content("text/csv"),
    });

    const api = {
      configure: (o: MeteringOptions) => {
        if (o.flushIntervalMs) cfg.flushIntervalMs = o.flushIntervalMs;
        if (o.now) cfg.now = o.now;
        if (o.tenantSafetyRps !== undefined) {
          if (!Number.isInteger(o.tenantSafetyRps) || o.tenantSafetyRps <= 0) {
            throw new Error("metering: tenantSafetyRps is a positive whole number.");
          }
          cfg.tenantSafetyRps = o.tenantSafetyRps;
        }
      },
      /** Installs the quota policy; `null` removes it. */
      setQuotaPolicy: (p: MeteringQuotaPolicy | null) => {
        policy = p;
      },
      /** Counts one outcome by hand (an MCP tool call reaches functions without a route of its own). */
      record: (g: GateContext, result: GateResult) =>
        gate.after!(g, { status: 200, result, durationMs: 0 }),
      /** Adds an amount that is not requests (seconds of a call): shown by `usage` and in the CSV, never billed as one. */
      recordUnits: (
        u: { appId: string; tenantId?: string; subject: string; operation: string; units: number },
      ) => {
        if (!Number.isInteger(u.units) || u.units <= 0) return;
        const c = {
          appId: u.appId,
          tenantId: u.tenantId ?? NONE,
          microApp: NONE,
          subject: u.subject,
          operation: u.operation,
          day: dayOf(cfg.now()),
        };
        const key = JSON.stringify([
          c.appId,
          c.tenantId,
          c.microApp,
          c.subject,
          c.operation,
          c.day,
        ]);
        const row = buffer.get(key) ?? { ...c, ok: 0, error: 0, denied: 0 };
        row.units = (row.units ?? 0) + u.units;
        buffer.set(key, row);
      },
      /** The quota check of a request, for callers that run functions outside the router (mcp). */
      check: (g: GateContext) => gate.before!(g),
      flush,
      usage,
      csv,
      pending: () => [...buffer.values()],
      startBackground: () => {
        void ensureIndexes(db, "metering", [
          [USAGE_DAY_CLASS, { appId: 1, month: 1, tenantId: 1 }],
          [USAGE_DAY_CLASS, { appId: 1, tenantId: 1, microApp: 1, month: 1 }],
          [USAGE_DAY_CLASS, { appId: 1, day: 1, _id: 1 }],
        ]);
        if (timer === undefined) {
          const t = setInterval(() => void flush(), cfg.flushIntervalMs);
          Deno.unrefTimer(t);
          timer = t;
        }
      },
      /** Windows the safety cap and local quotas hold now (tests, diagnostics). */
      localWindowCount: () => localWindows.size,
      /** Drops finished local windows now, as the timer does. */
      sweepLocal,
      stopBackground: async () => {
        if (timer !== undefined) clearInterval(timer);
        timer = undefined;
        if (sweeper !== undefined) clearInterval(sweeper);
        sweeper = undefined;
        await flush();
      },
    };

    return { metering: api, "metering-gate": gate, "metering-routes": routes };
  },
});
