/**
 * Parse Server-compatible Cloud Code: define/register functions, before/after triggers on collections, custom REST routes with security policies (Parse Server master key replacement via API keys).
 */
import { asRequest } from "../../core/context.ts";
import { describeAnswers, describeBodies, free, object } from "../../core/openapi-body.ts";
import { audit as apiKeyAudit } from "../../security/api-keys/audit.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { AsyncLocalStorage } from "node:async_hooks";
import { fromFileUrl, toFileUrl } from "@std/path";
import type {
  CloudAfterFindHandler,
  CloudBeforeFindRequest,
  CloudFunctionHandler,
  CloudFunctionRequest,
  CloudTriggerRequest,
} from "../../core/cloud.ts";
import type {
  CloudValidator,
  CloudValidatorFunction,
  ZenEffectiveLicense,
} from "../../core/cloud.ts";
import {
  _cloudCodeRegistry,
  type CloudFunctionHead,
  type CustomRouteConfig,
  customRoutes,
  functionLog,
  invokeCloudFunction,
  ZenAPI,
  zenithContext,
  ZenLicenseRequired,
  ZenReauthRequired,
} from "../../core/cloud.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { appOfFunction } from "../../core/micro-apps.ts";
import { redactParams, scrubText, sensitiveValues } from "../../security/sanitize.ts";
import { DEFAULT_MAX_BODY_BYTES } from "../../core/body-limit.ts";
import { DEFAULT_MAX_UPLOAD_BYTES } from "../storage/upload-policy.ts";
import { functionBody, type FunctionBodyLimits } from "./function-body.ts";
import { createScheduler, SCHEDULE_CLASS, SCHEDULE_RENEW_MS } from "./scheduler.ts";
import { cloudCodeListingRoutes, type SourceOptions } from "./cloud-code-listing.ts";
import {
  jobScheduleRoutes,
  jobSchedules,
  type JobSchedulesDeps,
  storedSchedule,
} from "./job-schedules.ts";
import {
  failDeadRuns,
  JOB_STATUS_FIRST_PURGE_MS,
  JOB_STATUS_INDEXES,
  JOB_STATUS_PURGE_EVERY_MS,
  jobLease,
  jobStatusRetentionDays,
  purgeJobStatus,
} from "./job-status-retention.ts";
import { appToUse } from "../../core/app-scope.ts";
import { CUSTOM_ROUTES_CAPABILITY } from "../../core/route-collection.ts";
import { denied } from "../../core/router.ts";
import { functionScope } from "../../security/api-keys/scopes.ts";
import { outcomeOfCode } from "../../core/gates.ts";
import type { ZenithPrincipal } from "../../core/types.ts";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { wireJson } from "../../core/trait-utils.ts";
import {
  asValidator,
  type CallLimiter,
  checkValidator,
  CloudValidationError,
  countCall,
  functionAccess,
  triggerFailure,
} from "./validator.ts";
import {
  profileOf,
  runRegistryTrigger,
  skipsTrigger,
  type TriggerRequest,
  validateTrigger,
} from "./registry-triggers.ts";
import { clientContext, requestInfo } from "./request-info.ts";

export type { CloudFunctionHandler, CloudFunctionResponse } from "../../core/cloud.ts";

export interface CloudTriggerHandler {
  (request: CloudTriggerRequest): Promise<void> | void;
}

export interface CloudBeforeFindHandler {
  (request: CloudBeforeFindRequest): Promise<void> | void;
}

/** The third argument of `express.get/post/put/delete`: the access rules of Zen.API.defineRoute. */
export type ExpressRouteOptions =
  & Pick<CustomRouteConfig, "access" | "scope" | "_openapi">
  & NonNullable<CustomRouteConfig["security"]>;

export interface FileTriggerSet {
  beforeWrite?: CloudTriggerHandler;
  afterWrite?: CloudTriggerHandler;
  beforeDelete?: CloudTriggerHandler;
  afterDelete?: CloudTriggerHandler;
}

/**
 * @barrits-trait ZenithCloudCode
 * @barrits-summary ZenithCloudCode
 * @barrits-provides cloudcode-routes, custom-routes, cloud, triggers, cloud-functions
 * @barrits-consumes acl, db, schema
 * @barrits-tags uses:tenant
 * @barrits-state registeredFunctions, beforeFindTriggers, afterFindTriggers
 * @barrits-stability stable
 * @barrits-runtime deno
 */
export const CloudCodeTrait = createTraitDescriptor({
  name: "ZenithCloudCode",
  provides: ["cloudcode-routes", "custom-routes", "cloud", "triggers", "cloud-functions"],
  consumes: ["acl", "db", "schema"],
  // Scheduled jobs for every customer (`tenant: "all"`) list them when multiTenant is on.
  tags: ["uses:tenant"],
  state: ["registeredFunctions", "beforeFindTriggers", "afterFindTriggers"],
  runtimes: ["deno"],
  summary:
    "Parse Server-compatible Cloud Code: define/register functions, before/after triggers on collections, custom REST routes with security policies (Parse Server master key replacement via API keys).",
  // deno-lint-ignore no-explicit-any
  create: (deps: Record<string, any>) => {
    const registeredFunctions = new Map<
      string,
      { fn: CloudFunctionHandler; validator?: CloudValidator }
    >();
    /** A function defined on this trait, or else through Zen.Cloud (the global registry, also in compiled apps). */
    const functionEntry = (name: string) => {
      const local = registeredFunctions.get(name);
      if (local) return local;
      const global = _cloudCodeRegistry.getFunction(name);
      return global
        ? { fn: global.handler as CloudFunctionHandler, validator: global.validator }
        : undefined;
    };
    type Category =
      | "beforeSave"
      | "afterSave"
      | "beforeFind"
      | "afterFind"
      | "beforeDelete"
      | "afterDelete";
    type AnyRequest = TriggerRequest;
    const validate = validateTrigger;
    const limiter = () => deps.traits?.["ratelimit"] as CallLimiter | undefined;
    let guards = 0;
    /** Wraps a handler so its validator runs first. Each handler of a class has its own `rateLimit` count. */
    const guarded = <F extends (r: AnyRequest) => unknown>(
      category: Category,
      className: string,
      fn: F,
      given?: CloudValidator | CloudValidatorFunction,
    ) => {
      const limited = category.startsWith("before");
      const v = asValidator(`${category} ${className}`, given, limited ? "limited" : "trigger");
      const name = `${category}:${className}#${++guards}`;
      return v
        ? (async (
          r: AnyRequest,
        ) => (await validate(v, category, r, name, limiter()),
          skipsTrigger(v, r) ? undefined : fn(r))) as unknown as F
        : fn;
    };
    /**
     * The object triggers running in this async context: `save:<class>` while a beforeSave or afterSave of the class
     * runs, `delete:<class>/<objectId>` while a beforeDelete or afterDelete of that object runs. A write the trigger
     * makes there (`Zen.DB`, directly or through `Zen.Cloud.run`) does not run them again: an afterSave that saves
     * its own class, or a beforeDelete that deletes its own object, would otherwise loop forever. Deletes key on the
     * object, so a trigger that deletes other objects of its class (a cascade) still runs theirs.
     */
    const runningTriggers = new AsyncLocalStorage<ReadonlySet<string>>();
    const once = async (key: string, run: () => Promise<void>): Promise<void> => {
      const active = runningTriggers.getStore();
      if (active?.has(key)) return;
      await runningTriggers.run(new Set([...(active ?? []), key]), run);
    };
    const deleteKey = (className: string, request: CloudTriggerRequest) =>
      `delete:${className}/${String((request.object as { objectId?: unknown })?.objectId ?? "")}`;
    /**
     * Triggers registered with Zen.Cloud.beforeSave() & co. live in the global registry (registry-triggers.ts).
     * Before, nothing read it: they never ran. They run first, then the trait's.
     */
    const runGlobal = async (category: Category, className: string, r: AnyRequest) => {
      const request = category === "afterFind"
        ? { ...r, objects: r.results ?? (r.object ? [r.object] : []) }
        : r;
      const { out } = await runRegistryTrigger(category, className, request, limiter());
      // afterFind may return the objects to answer with (Parse Server): they replace the results.
      if (category === "afterFind" && Array.isArray(out)) {
        if (Array.isArray(r.results)) r.results.splice(0, r.results.length, ...out);
        else if (r.object && out[0] && typeof out[0] === "object") {
          for (const k of Object.keys(r.object)) delete r.object[k];
          Object.assign(r.object, out[0]);
        }
      }
    };
    const beforeSaveTriggers = new Map<string, CloudTriggerHandler[]>();
    const afterSaveTriggers = new Map<string, CloudTriggerHandler[]>();
    const beforeFindTriggers = new Map<string, CloudBeforeFindHandler[]>();
    const afterFindTriggers = new Map<string, CloudAfterFindHandler[]>();
    const beforeDeleteTriggers = new Map<string, CloudTriggerHandler[]>();
    const afterDeleteTriggers = new Map<string, CloudTriggerHandler[]>();
    const fileTriggers = new Map<string, FileTriggerSet>();
    type SimpleHandler = (args: {
      params: Record<string, unknown>;
      query: Record<string, string>;
      user?: { objectId: string; roles: string[] };
      master: boolean;
      request: Request;
    }) => unknown;
    /**
     * `express.get/post/put/delete`: a shorthand of Zen.API.defineRoute, served by the router with its rules. The
     * handler gets `{ params, query, user, master, request }` (params = JSON body on POST/PUT, plus the path
     * parameters); a Response it returns goes out as is, anything else as JSON.
     */
    const addRoute = (
      method: "GET" | "POST" | "PUT" | "DELETE",
      path: string,
      handler: unknown,
      security: ExpressRouteOptions = {},
    ) => {
      if (typeof handler !== "function") {
        throw new Error(`express.${method.toLowerCase()}(${path}): handler must be a function`);
      }
      const { access, scope, _openapi, ...checks } = security ?? {};
      ZenAPI.defineRoute({
        method,
        path,
        access,
        scope,
        _openapi,
        security: checks,
        // deno-lint-ignore no-explicit-any
        handler: async (req: Request, ctx: any) => {
          const query = Object.fromEntries(new URL(req.url).searchParams);
          const body = method === "POST" || method === "PUT"
            ? await req.json().catch(() => ({}))
            : {};
          const params = { ...(body && typeof body === "object" ? body : {}), ...ctx?.params };
          const out = await (handler as SimpleHandler)({
            params,
            query,
            user: ctx?.user,
            master: ctx?.master === true,
            request: req,
          });
          return out instanceof Response ? out : new Response(wireJson(out ?? null), {
            headers: { "content-type": "application/json" },
          });
        },
      });
    };

    // ─── Scheduled jobs (Zen.Cloud.schedule) ───
    const SCHEDULE_TICK_MS = 15_000;
    let appId: string | undefined;
    let bodyLimits: FunctionBodyLimits = {
      json: DEFAULT_MAX_BODY_BYTES,
      upload: DEFAULT_MAX_UPLOAD_BYTES,
    };
    let source: SourceOptions = { enabled: false, paths: [], compiled: Deno.build.standalone };
    let scheduleTimer: ReturnType<typeof setInterval> | null = null;
    const jobsInProgress = new Set<Promise<void>>();
    let purgeTimers: Array<ReturnType<typeof setTimeout>> = [];
    const db = () => deps.traits?.["db"];
    const scheduler = createScheduler({
      db,
      schedules: () => _cloudCodeRegistry.listSchedules(),
      stored: storedSchedule,
      runJob: async (sched, tenantId, record) => {
        const run = () =>
          traitApi.startJob(sched.job, structuredClone(sched.params), {
            source: "schedule",
            schedule: sched.name,
            scheduleId: record.objectId,
            ...(tenantId ? { tenantId } : {}),
          });
        // In the app's context, with the customer, so Zen.DB and Zen.Cloud.run see them.
        const started = await zenithContext.run(
          { appId: appId ?? "", ...(tenantId ? { tenantId } : {}), job: sched.job },
          run,
        );
        if (!started) return false;
        await started.done;
        return true;
      },
      tenants: async () => {
        const tenant = deps.traits?.["tenant"];
        if (typeof tenant?.listTenants !== "function") return undefined;
        const all = await tenant.listTenants();
        return all.filter((t: { status?: string } | null) => t && t.status !== "suspended")
          .map((t: { tenantId: string }) => t.tenantId);
      },
      // A customer without a licence in force for the job's micro-app is skipped (the app given with `app`, or
      // the one whose function prefix the job's name carries).
      licensed: async (sched, tenantId) => {
        const lic = deps.traits?.["licenses"];
        if (typeof lic?.current !== "function") return true;
        const app = sched.app ?? lic.appOfFunction?.(sched.job)?.id;
        if (!app) return true;
        return !!(await lic.current(tenantId, app));
      },
      tenantActive: async (tenantId) => {
        const tenant = deps.traits?.["tenant"];
        if (typeof tenant?.getTenant !== "function") return false;
        const t = await tenant.getTenant(tenantId);
        return !!t && t.status !== "suspended";
      },
    });

    const traitApi = {
      define: (
        name: string,
        fn: CloudFunctionHandler,
        validator?: CloudValidator | CloudValidatorFunction,
      ) => {
        if (typeof name !== "string" || typeof fn !== "function") {
          throw new Error("define(name, fn): both required");
        }
        registeredFunctions.set(name, { fn, validator: asValidator(name, validator, "function") });
        return { name, registeredAt: new Date().toISOString() };
      },

      undefine: (name: string) => registeredFunctions.delete(name),

      run: async (
        name: string,
        params: Record<string, unknown>,
        context: Record<string, unknown> = {},
      ) => {
        const entry = functionEntry(name);
        if (!entry) {
          throw Object.assign(new Error(`Invalid function: "${name}"`), { code: 141 });
        }
        const fn = entry.fn;
        // A copy: defaults set by the validator must not leak into the caller's object.
        params = { ...params };
        const request: CloudFunctionRequest = {
          functionName: name,
          params,
          user: context.user as { objectId: string; username?: string } | undefined,
          master: (context.master as boolean) || false,
          ip: context.ip as string | undefined,
          ...(context.ipSource
            ? { ipSource: context.ipSource as NonNullable<CloudFunctionRequest["ipSource"]> }
            : {}),
          headers: (context.headers as Record<string, string>) || {},
          auth: context.auth as { userId: string; roles: string[] } | undefined,
          installationId: context.installationId as string | undefined,
          context: clientContext(context.context),
          ...(context.principal ? { principal: context.principal as ZenithPrincipal } : {}),
          ...(context.tenantId ? { tenantId: String(context.tenantId) } : {}),
          ...(context.license ? { license: context.license as ZenEffectiveLicense } : {}),
          // Objects logged through request.log go out with sensitive params redacted (Z18).
          log: functionLog(name, entry.validator?.redact ?? [], params),
        };
        const user = context.user as { objectId: string; roles?: string[] } | undefined;
        await checkValidator(
          entry.validator,
          {
            master: (context.master as boolean) || false,
            user,
            apiKey: !!context.apiKey,
            ...(user ? { profile: () => profileOf(user.objectId) } : {}),
            count: (limit) =>
              countCall(deps.traits?.["ratelimit"], `fn:${name}`, limit, {
                ip: request.ip,
                userId: user?.objectId,
                sessionToken: context.sessionToken,
              }),
          },
          params,
          undefined,
          request,
        );
        // The second argument is Parse's `response`: callable as `response(code, message)`, with `.error()` and
        // `.success()`. The code is a Parse error code, not an HTTP status.
        const keyScopes = context.keyScopes;
        const head = context.head as CloudFunctionHead | undefined;
        // A public function starts no chain: it serves an API key as it serves an anonymous caller, helpers included.
        if (!Array.isArray(keyScopes) || functionAccess(entry.validator) === "public") {
          return await invokeCloudFunction(fn, request, name, entry.validator?.timeoutMs, head);
        }
        // An API key invoked this function: the chain it starts keeps the key's scopes, so every Zen.Cloud.run in
        // it reaches only what the key covers (core/context.ts keyChain). HTTP and MCP both run through here.
        const store = zenithContext.getStore();
        return await zenithContext.run(
          {
            ...(store ?? { appId: appToUse("cloud.run") ?? "" }),
            keyChain: { scopes: keyScopes.map(String) },
          },
          () => invokeCloudFunction(fn, request, name, entry.validator?.timeoutMs, head),
        );
      },

      beforeSave: (
        className: string,
        fn: CloudTriggerHandler,
        validator?: CloudValidator | CloudValidatorFunction,
      ) => {
        if (!beforeSaveTriggers.has(className)) beforeSaveTriggers.set(className, []);
        // deno-lint-ignore no-explicit-any
        beforeSaveTriggers.get(className)!.push(
          guarded("beforeSave", className, fn as any, validator) as any,
        );
      },

      afterSave: (
        className: string,
        fn: CloudTriggerHandler,
        validator?: CloudValidator | CloudValidatorFunction,
      ) => {
        if (!afterSaveTriggers.has(className)) afterSaveTriggers.set(className, []);
        // deno-lint-ignore no-explicit-any
        afterSaveTriggers.get(className)!.push(
          guarded("afterSave", className, fn as any, validator) as any,
        );
      },

      beforeFind: (
        className: string,
        fn: CloudBeforeFindHandler,
        validator?: CloudValidator | CloudValidatorFunction,
      ) => {
        if (!beforeFindTriggers.has(className)) beforeFindTriggers.set(className, []);
        // deno-lint-ignore no-explicit-any
        beforeFindTriggers.get(className)!.push(
          guarded("beforeFind", className, fn as any, validator) as any,
        );
      },

      afterFind: (
        className: string,
        fn: CloudAfterFindHandler,
        validator?: CloudValidator | CloudValidatorFunction,
      ) => {
        if (!afterFindTriggers.has(className)) afterFindTriggers.set(className, []);
        // deno-lint-ignore no-explicit-any
        afterFindTriggers.get(className)!.push(
          guarded("afterFind", className, fn as any, validator) as any,
        );
      },

      beforeDelete: (
        className: string,
        fn: CloudTriggerHandler,
        validator?: CloudValidator | CloudValidatorFunction,
      ) => {
        if (!beforeDeleteTriggers.has(className)) beforeDeleteTriggers.set(className, []);
        // deno-lint-ignore no-explicit-any
        beforeDeleteTriggers.get(className)!.push(
          guarded("beforeDelete", className, fn as any, validator) as any,
        );
      },

      afterDelete: (
        className: string,
        fn: CloudTriggerHandler,
        validator?: CloudValidator | CloudValidatorFunction,
      ) => {
        if (!afterDeleteTriggers.has(className)) afterDeleteTriggers.set(className, []);
        // deno-lint-ignore no-explicit-any
        afterDeleteTriggers.get(className)!.push(
          guarded("afterDelete", className, fn as any, validator) as any,
        );
      },

      beforeSaveFile: (fn: CloudTriggerHandler) => {
        fileTriggers.set("global", { ...(fileTriggers.get("global") || {}), beforeWrite: fn });
      },
      afterSaveFile: (fn: CloudTriggerHandler) => {
        fileTriggers.set("global", { ...(fileTriggers.get("global") || {}), afterWrite: fn });
      },
      beforeDeleteFile: (fn: CloudTriggerHandler) => {
        fileTriggers.set("global", { ...(fileTriggers.get("global") || {}), beforeDelete: fn });
      },
      afterDeleteFile: (fn: CloudTriggerHandler) => {
        fileTriggers.set("global", { ...(fileTriggers.get("global") || {}), afterDelete: fn });
      },

      express: {
        get: (path: string, handler: unknown, security?: ExpressRouteOptions) =>
          addRoute("GET", path, handler, security),
        post: (path: string, handler: unknown, security?: ExpressRouteOptions) =>
          addRoute("POST", path, handler, security),
        put: (path: string, handler: unknown, security?: ExpressRouteOptions) =>
          addRoute("PUT", path, handler, security),
        delete: (path: string, handler: unknown, security?: ExpressRouteOptions) =>
          addRoute("DELETE", path, handler, security),
      },

      /**
       * Starts the job `name` defined with `Zen.Cloud.job` (not a function: before, POST /jobs ran a function of
       * that name). Like Parse Server, it records a `_JobStatus` (`running`, then `succeeded` or `failed`, with
       * `message` from `request.message()`) and runs in the background. `null` when no job has that name.
       */
      startJob: async (
        name: string,
        params: Record<string, unknown> = {},
        origin: {
          source?: "api" | "schedule";
          schedule?: string;
          /** The `_JobSchedule` record of `schedule`. */
          scheduleId?: string;
          tenantId?: string;
        } = {},
      ): Promise<{ jobStatusId: string; done: Promise<void> } | null> => {
        const handler = typeof name === "string" ? _cloudCodeRegistry.getJob(name) : undefined;
        if (!handler) return null;
        const redact = _cloudCodeRegistry.getJobOptions(name).redact ?? [];
        // Free text (message(), an error) may repeat a secret param: those values are blanked out of it.
        const secrets = sensitiveValues(params ?? {}, redact);
        const clean = (text: string) => scrubText(text, secrets);
        const db = deps.traits?.["db"];
        const status = await db?.create?.("_JobStatus", {
          jobName: name,
          source: origin.source ?? "api",
          ...(origin.schedule ? { schedule: origin.schedule } : {}),
          ...(origin.scheduleId ? { scheduleId: origin.scheduleId } : {}),
          ...(origin.tenantId ? { tenantId: origin.tenantId } : {}),
          status: "running",
          // The record keeps the params without secrets (password, token, apiKey…: security/sanitize.ts).
          params: redactParams(params ?? {}, redact),
          startedAt: new Date().toISOString(),
          leaseUntil: jobLease(),
        });
        const jobStatusId = String(status?.objectId ?? crypto.randomUUID());
        // One write after another: a message still on its way must not land on top of how the job ended.
        let last: Promise<unknown> = Promise.resolve();
        const record = (data: Record<string, unknown>) =>
          last = last.then(() => status && db.update("_JobStatus", { objectId: jobStatusId }, data))
            .catch(() => {});
        // A job is not a request: it runs as the server in the app (and the customer of a scheduled run), never
        // with the identity of whoever started it.
        const jobContext = {
          appId: zenithContext.getStore()?.appId || appId || "",
          ...(origin.tenantId ? { tenantId: origin.tenantId } : {}),
          job: name,
          // The job's micro-app (by its name), for what it emits (Zen.Events).
          ...(appOfFunction(name) ? { microApp: appOfFunction(name)!.id } : {}),
        };
        const done = zenithContext.run(jobContext, async () => {
          // Let the response go out first, as Parse does.
          await new Promise((r) => setTimeout(r, 0));
          // While it runs, its record says so: without this, another instance takes it for dead.
          const alive = setInterval(
            () => void record({ status: "running", leaseUntil: jobLease() }),
            SCHEDULE_RENEW_MS,
          );
          Deno.unrefTimer(alive);
          try {
            const out = await handler({
              params: params ?? {},
              jobId: jobStatusId,
              jobName: name,
              log: functionLog(name, redact, params ?? {}),
              message: (msg: string) => void record({ message: clean(String(msg)) }),
              ...(origin.tenantId ? { tenantId: origin.tenantId } : {}),
              ...(origin.schedule ? { schedule: origin.schedule } : {}),
            });
            clearInterval(alive);
            await record({
              status: "succeeded",
              ...(out && typeof out === "string" ? { message: clean(out) } : {}),
              finishedAt: new Date().toISOString(),
            });
          } catch (e) {
            clearInterval(alive);
            console.error(
              `[CloudCode] job ${name} failed:`,
              clean(String((e as Error)?.stack ?? e)),
            );
            await record({
              status: "failed",
              message: clean(String((e as Error)?.message ?? e)),
              finishedAt: new Date().toISOString(),
            });
          }
        });
        jobsInProgress.add(done);
        void done.finally(() => jobsInProgress.delete(done));
        return { jobStatusId, done };
      },

      /** The app this engine serves (mod.ts): scheduled jobs run in its context. */
      configure: (
        o: {
          appId?: string;
          source?: Pick<SourceOptions, "enabled" | "paths">;
          bodyLimits?: FunctionBodyLimits;
        } = {},
      ) => {
        if (o.bodyLimits) bodyLimits = o.bodyLimits;
        if (typeof o.appId === "string" && o.appId) appId = o.appId;
        if (o.source) source = { ...o.source, compiled: Deno.build.standalone };
      },

      /** Runs the job schedules that are due (`Zen.Cloud.schedule`); the names that ran here. */
      runSchedules: () => scheduler.tick(),

      /**
       * Every `SCHEDULE_TICK_MS` (15 s), the schedules that are due, one instance per tick. The stored ones cost one
       * indexed read. Also the unique index on `_JobSchedule.name`, the `_JobStatus` indexes and its retention
       * (job-status-retention.ts): a pass a minute after boot, then every hour. And every three minutes, the runs whose
       * server stopped are marked failed.
       */
      startBackground: async () => {
        if (scheduleTimer !== null) return;
        await ensureIndexes(db(), "cloud", [
          [SCHEDULE_CLASS, { name: 1 }, { unique: true }],
          [SCHEDULE_CLASS, { source: 1, status: 1, nextAttemptAt: 1 }],
          ...JOB_STATUS_INDEXES,
        ]);
        const sweep = () =>
          void failDeadRuns(db()).then((n) => {
            if (n) console.warn(`[cloud] ${n} job runs cut by a stopped server marked as failed`);
          }).catch((e) =>
            console.warn(`[cloud] _JobStatus of stopped servers: ${(e as Error)?.message ?? e}`)
          );
        purgeTimers = [
          setTimeout(sweep, JOB_STATUS_FIRST_PURGE_MS),
          setInterval(sweep, SCHEDULE_RENEW_MS),
        ];
        const days = jobStatusRetentionDays();
        if (days !== null) {
          const purge = () =>
            void purgeJobStatus(db(), days).then((n) => {
              if (n) console.info(`[cloud] _JobStatus: ${n} runs older than ${days} days deleted`);
            }).catch((e) =>
              console.warn(`[cloud] _JobStatus retention: ${(e as Error)?.message ?? e}`)
            );
          purgeTimers.push(
            setTimeout(purge, JOB_STATUS_FIRST_PURGE_MS),
            setInterval(purge, JOB_STATUS_PURGE_EVERY_MS),
          );
        }
        for (const t of purgeTimers) Deno.unrefTimer(t);
        // Not awaited: each schedule runs on its own and one still running is skipped (scheduler.ts).
        scheduleTimer = setInterval(() => {
          void scheduler.tick().catch((e) =>
            console.warn(`[schedule] ${(e as Error)?.message ?? e}`)
          );
        }, SCHEDULE_TICK_MS);
        Deno.unrefTimer(scheduleTimer);
      },
      /** Resolves when the jobs in progress have ended; the caller puts the limit (core/lifecycle.ts). */
      stopBackground: async () => {
        if (scheduleTimer !== null) clearInterval(scheduleTimer);
        scheduleTimer = null;
        for (const t of purgeTimers) clearTimeout(t);
        purgeTimers = [];
        await Promise.all(jobsInProgress);
      },

      /** A function and its validator, local or global (mcp reads the tool declarations). */
      entry: (name: string) => functionEntry(name),
      listFunctions: () => {
        const traitFns = Array.from(registeredFunctions.keys());
        const globalFns = _cloudCodeRegistry.listFunctions();
        return Array.from(new Set([...traitFns, ...globalFns]));
      },

      runBeforeSave: (className: string, request: CloudTriggerRequest) =>
        once(`save:${className}`, async () => {
          try {
            await runGlobal("beforeSave", className, request as AnyRequest);
            const triggers = beforeSaveTriggers.get(className) || [];
            for (const fn of triggers) await fn(request);
          } catch (e) {
            throw triggerFailure(e);
          }
        }),

      runAfterSave: (className: string, request: CloudTriggerRequest) =>
        once(`save:${className}`, async () => {
          // The object is already saved: a failing afterSave is logged, not returned (Parse Server).
          try {
            await runGlobal("afterSave", className, request as AnyRequest);
            const triggers = afterSaveTriggers.get(className) || [];
            for (const fn of triggers) await fn(request);
          } catch (e) {
            console.error(`[Cloud:afterSave:${className}]`, (e as Error)?.message ?? e);
          }
        }),

      runBeforeFind: async (className: string, request: CloudBeforeFindRequest) => {
        try {
          await runGlobal("beforeFind", className, request as AnyRequest);
          const triggers = beforeFindTriggers.get(className) || [];
          for (const fn of triggers) await fn(request);
        } catch (e) {
          throw triggerFailure(e);
        }
      },

      runAfterFind: async (
        className: string,
        request: {
          className: string;
          objects: Record<string, unknown>[];
          query: Record<string, unknown>;
        },
      ) => {
        try {
          await runGlobal("afterFind", className, request as AnyRequest);
          const triggers = afterFindTriggers.get(className) || [];
          for (const fn of triggers) await fn(request);
        } catch (e) {
          throw triggerFailure(e);
        }
      },

      runBeforeDelete: (className: string, request: CloudTriggerRequest) =>
        once(deleteKey(className, request), async () => {
          try {
            await runGlobal("beforeDelete", className, request as AnyRequest);
            const triggers = beforeDeleteTriggers.get(className) || [];
            for (const fn of triggers) await fn(request);
          } catch (e) {
            throw triggerFailure(e);
          }
        }),

      runAfterDelete: (className: string, request: CloudTriggerRequest) =>
        once(deleteKey(className, request), async () => {
          // The object is already deleted: a failing afterDelete is logged, not returned (Parse Server).
          try {
            await runGlobal("afterDelete", className, request as AnyRequest);
            const triggers = afterDeleteTriggers.get(className) || [];
            for (const fn of triggers) await fn(request);
          } catch (e) {
            console.error(`[Cloud:afterDelete:${className}]`, (e as Error)?.message ?? e);
          }
        }),

      /** Whether Cloud Code has a trigger for `phase` of a file: only then does storage read a content for it. */
      hasFileTrigger: (phase: "beforeWrite" | "afterWrite"): boolean =>
        !!fileTriggers.get("global")?.[phase] ||
        !!_cloudCodeRegistry.getTrigger(
          phase === "beforeWrite" ? "beforeSaveFile" : "afterSaveFile",
          "_File",
        ),

      runFileTrigger: async (
        phase: "beforeWrite" | "afterWrite" | "beforeDelete" | "afterDelete",
        request: CloudTriggerRequest,
      ) => {
        const category = ({
          beforeWrite: "beforeSaveFile",
          afterWrite: "afterSaveFile",
          beforeDelete: "beforeDeleteFile",
          afterDelete: "afterDeleteFile",
        } as const)[phase];
        try {
          await runRegistryTrigger(category, "_File", request as AnyRequest);
          const triggers = fileTriggers.get("global");
          if (triggers && triggers[phase]) await triggers[phase]!(request);
        } catch (e) {
          // As for objects: a before* refusal reaches the client (142); an after* failure is logged.
          if (phase.startsWith("before")) throw triggerFailure(e);
          console.error(`[Cloud:${category}]`, (e as Error)?.message ?? e);
        }
      },

      loadCloudCode: async (cloudCodePath: string) => {
        // A path or a file:// URL: realPath only takes paths (a URL used to be reported "not found").
        const base = cloudCodePath.startsWith("file:") ? fromFileUrl(cloudCodePath) : cloudCodePath;
        const path = base.endsWith(".ts") ? base : `${base}/main.ts`;
        try {
          const resolved = await Deno.realPath(path);
          console.log(`[CloudCode] Loading cloud code from: ${resolved}`);
          // In nobody's context: every app shares what it registers (core/app-scope.ts).
          await asRequest(() => import(toFileUrl(resolved).href));
          const loaded = _cloudCodeRegistry.listFunctions();
          if (loaded.length > 0) {
            console.log(
              `[CloudCode] ✅ ${loaded.length} function(s) registered via global registry`,
            );
          }
        } catch (err) {
          if (err instanceof Deno.errors.NotFound) {
            console.warn(`[CloudCode] ⚠️ Cloud code path '${cloudCodePath}' not found, skipping.`);
            return;
          }
          throw err;
        }
      },
    };

    const scheduleDeps: JobSchedulesDeps = {
      db,
      jobs: () => _cloudCodeRegistry.listJobs(),
      declared: () => _cloudCodeRegistry.listSchedules(),
      recordOf: scheduler.recordOf,
      startJob: (name, params, origin) => traitApi.startJob(name, params, origin),
    };
    /** Read and run by the operator's team too (`/admin/system`). */
    const schedules = jobSchedules(scheduleDeps);
    Object.assign(traitApi, { schedules });
    const cloudcode_routes = [
      ...cloudCodeListingRoutes(() => source),
      {
        method: "POST" as const,
        path: "/functions/:functionName",
        _openapi: {
          summary: "Ejecuta una función de Cloud Code",
          parameters: [{
            name: "functionName",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
          requestBody: {
            content: {
              "application/json": { schema: { type: "object", additionalProperties: true } },
              "multipart/form-data": { schema: { type: "object", additionalProperties: true } },
            },
          },
        },
        // Who may call it is decided per function (validator.ts, functionAccess): master-only unless its
        // validator opens it. API keys need functions:invoke, or functions:invoke:<name|prefix*> covering this one.
        access: "public" as const,
        // The handler reads it, once it knows that the caller may run the function.
        maxBodyBytes: "own" as const,
        handler: async (
          incoming: Request,
          // deno-lint-ignore no-explicit-any
          ctx: any,
        ) => {
          const functionName = decodeURIComponent(
            new URL(incoming.url).pathname.split("/").pop() ?? "",
          );
          const entry = functionEntry(functionName);
          // An unknown function answers like a master-only one: a caller without the master key cannot tell
          // which functions exist.
          const refusal = denied(
            functionAccess(entry?.validator),
            ctx ?? {},
            functionScope(functionName),
          );
          if (refusal) return refusal;
          const { req, params: body } = await functionBody(incoming, bodyLimits);
          const json = (status: number, payload: unknown) =>
            new Response(wireJson(payload), {
              status,
              headers: { "content-type": "application/json" },
            });
          try {
            const head: CloudFunctionHead = { status: 200, headers: new Headers() };
            const result = await traitApi.run(functionName, body, {
              head,
              user: ctx?.user,
              master: ctx?.master === true || ctx?.masterKey === true,
              apiKey: !!ctx?.apiKey && !ctx?.user,
              // With a key (also next to a session), the chain this call starts keeps its scopes.
              ...(ctx?.apiKey && ctx?.master !== true && ctx?.masterKey !== true
                ? { keyScopes: ctx.apiKey.scopes ?? [] }
                : {}),
              ...requestInfo(req, ctx),
              ipSource: ctx?.clientIpSource,
              sessionToken: ctx?.sessionToken,
              principal: ctx?.principal,
              tenantId: ctx?.tenantId,
              license: ctx?.license,
            });
            head.headers.set("content-type", "application/json");
            return new Response(
              [204, 205, 304].includes(head.status) ? null : wireJson({ result }),
              head,
            );
          } catch (e: unknown) {
            // Parse Server: HTTP 400 with the Parse error code (142 validation, 141 script failed or unknown
            // function, or whatever code the function chose with response.error). Before, the code was used as
            // the HTTP status, and new Response() throws for 141.
            const err = e as { code?: number; message?: string };
            // Metering tells a refusal (119, 101, 209) from a failure without changing the answer (gates.ts).
            if (ctx) ctx.outcome = outcomeOfCode(err?.code);
            if (e instanceof CloudValidationError) {
              return json(400, { code: e.code, error: e.message });
            }
            // The message goes back only when the function meant it for the client: a ZenithError, or an error that
            // carries a Parse code (Parse.Error, response.error, an unknown function). Anything else (a TypeError, a
            // driver error) is logged and answered with a generic message: before, its text (queries, hosts, stack
            // details) reached any caller.
            if (e instanceof ZenithError || Number.isInteger(err.code)) {
              const code = Number.isInteger(err.code) ? err.code! : 141;
              // Zen.Auth.requireRecentAuth's refusal says why, so the client knows to sign in again.
              const reason = e instanceof ZenReauthRequired || e instanceof ZenLicenseRequired
                ? { reason: e.reason }
                : {};
              const status = code === ZenithErrorCode.REQUEST_LIMIT_EXCEEDED
                ? 429
                // A timeout (124) too: Parse's SDK repeats a 5xx by itself, and the function is still running.
                : 400;
              return json(status, {
                ...(e instanceof ZenithError ? e.extra : {}),
                code,
                error: err.message ?? "Cloud function failed.",
                ...reason,
              });
            }
            console.error(`[Cloud:${functionName}] failed:`, e);
            return json(400, { code: 141, error: "Cloud function failed." });
          }
        },
      },
      {
        method: "GET" as const,
        path: "/functions",
        readOnly: true,
        _openapi: { summary: "Lista las funciones de Cloud Code registradas" },
        handler: async () =>
          new Response(JSON.stringify({ functions: traitApi.listFunctions() }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      },
      {
        method: "POST" as const,
        path: "/jobs/:jobName",
        // The master key, as in Parse Server, or an API key with jobs:invoke (all jobs) or jobs:invoke:<job>
        // (that one). `user` only so the router lets such a key through; the handler refuses sessions.
        access: "user" as const,
        scope: "jobs:invoke:{jobName}" as const,
        _openapi: {
          summary: "Lanza un job de Cloud Code",
          description:
            "Un job de Zen.Cloud.job. El id de su _JobStatus llega en las cabeceras Zen-Job-Status-Id y X-Parse-Job-Status-Id. Con la master key o con una API key con jobs:invoke (todos los jobs) o jobs:invoke:<job> (solo ese); una sesión de usuario o una key de un cliente responden 403 (119).",
          parameters: [{ name: "jobName", in: "path", required: true, schema: { type: "string" } }],
          requestBody: {
            content: {
              "application/json": { schema: { type: "object", additionalProperties: true } },
            },
          },
        },
        handler: async (req: Request, ctx: any) => {
          // A job runs with master rights over the whole app: the master key, or an app key whose scope the
          // router already checked. A session alone, or a customer's key, never starts one.
          const byMaster = ctx?.masterKey === true && !ctx?.apiKey;
          if (!byMaster && !ctx?.apiKey) {
            return new Response(
              JSON.stringify({ code: 119, error: "This operation requires the master key." }),
              { status: 403, headers: { "content-type": "application/json" } },
            );
          }
          if (ctx?.apiKey?.tenantId) {
            return new Response(
              JSON.stringify({ code: 119, error: "A tenant's API key cannot run jobs." }),
              { status: 403, headers: { "content-type": "application/json" } },
            );
          }
          const jobName = ctx?.params?.jobName ??
            decodeURIComponent(new URL(req.url).pathname.split("/").pop() ?? "");
          if (ctx?.apiKey) {
            // Who ran what: the key's public id only, never its secret (api-key audit log).
            await apiKeyAudit.jobInvoked(ctx.apiKey.id, jobName, ctx.clientIp);
          }
          const params = await req.json().catch(() => ({}));
          const started = await traitApi.startJob(jobName, params);
          if (!started) {
            return new Response(JSON.stringify({ code: 141, error: "Invalid job." }), {
              status: 400,
              headers: { "content-type": "application/json" },
            });
          }
          return new Response(JSON.stringify({ jobStatusId: started.jobStatusId }), {
            status: 200,
            headers: {
              "content-type": "application/json",
              "X-Parse-Job-Status-Id": started.jobStatusId,
              "Zen-Job-Status-Id": started.jobStatusId,
            },
          });
        },
      },
      ...jobScheduleRoutes(scheduleDeps, schedules),
    ];

    describeBodies(cloudcode_routes, {
      "POST /functions/:functionName": free("Los parámetros de la función"),
      "POST /jobs/:jobName": free("Los parámetros del job"),
    });

    describeAnswers(cloudcode_routes, {
      "POST /functions/:functionName": object({ result: "any Lo que devuelve la función" }, {
        required: ["result"],
      }),
      "GET /functions": object({ functions: "string[]!" }),
      "POST /jobs/:jobName": object({ jobStatusId: "string!" }),
    });

    return {
      "cloudcode-routes": cloudcode_routes,
      // Zen.API.defineRoute and express, mounted after every engine route. Read when asked: Cloud Code loads later.
      [CUSTOM_ROUTES_CAPABILITY]: customRoutes,
      "cloud": traitApi,
      "triggers": {
        runBeforeSave: traitApi.runBeforeSave,
        runAfterSave: traitApi.runAfterSave,
        runBeforeFind: traitApi.runBeforeFind,
        runAfterFind: traitApi.runAfterFind,
        runBeforeDelete: traitApi.runBeforeDelete,
        runAfterDelete: traitApi.runAfterDelete,
        hasFileTrigger: traitApi.hasFileTrigger,
        runFileTrigger: traitApi.runFileTrigger,
      },
      "cloud-functions": {
        loadCloudCode: traitApi.loadCloudCode,
      },
    };
  },
});
