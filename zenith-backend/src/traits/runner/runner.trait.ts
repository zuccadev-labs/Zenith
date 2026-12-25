/**
 * Code runner: scripts of the operator in a process of their own without permissions, with a memory limit and a deadline.
 */
import { describeAnswers, object } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { errRes, jsonObject, jsonRes } from "../../core/trait-utils.ts";
import { runSandboxed, type SandboxRun } from "./sandbox.ts";

export interface RunnerConfig {
  /**
   * Path of the `deno` binary that runs the scripts. By default, the one running the server; a compiled server has
   * none and needs it, with `--allow-run` for that path.
   */
  readonly deno?: string;
}

/** An optional whole number of a request between `min` and `max`. */
function limit(name: string, value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw ZenithErrors.invalidRequest(`${name} must be a whole number from ${min} to ${max}.`);
  }
  return value as number;
}

/**
 * @barrits-trait ZenithRunner
 * @barrits-summary ZenithRunner
 * @barrits-provides runner-routes, runner, codeRunner
 * @barrits-consumes db
 * @barrits-state activeRuns
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const RunnerTrait = createTraitDescriptor({
  name: "ZenithRunner",
  provides: ["runner-routes", "runner", "codeRunner"],
  consumes: ["db"],
  state: ["activeRuns"],
  runtimes: ["deno"],
  summary:
    "Code runner: scripts of the operator in a process of their own without permissions, with a memory limit and a deadline.",
  create: (_deps: Record<string, any>) => {
    let denoPath: string | undefined;
    const unavailable = (what: string) =>
      new ZenithError(
        ZenithErrorCode.MISSING_PROVIDER,
        `The runner cannot start scripts: ${what}.`,
        501,
      );

    const traitApi: any = {
      /** Applies `config.runner`. */
      configure: (config: RunnerConfig = {}): void => {
        denoPath = config.deno;
      },

      activeRuns: new Map<string, { startedAt: number; cancel: () => void }>(),

      runScript: async (
        code: string,
        options: { timeout?: number; memoryMb?: number } = {},
      ): Promise<{ output: string; error?: string; durationMs: number }> => {
        const timeoutMs = limit("timeout", options.timeout, 30_000, 1, 300_000);
        const memoryMb = limit("memoryMb", options.memoryMb, 128, 16, 1024);
        if (typeof code !== "string" || !code.trim()) {
          throw ZenithErrors.invalidRequest("code must be a non-empty string.");
        }
        // A compiled server is not a Deno that runs scripts: the operator names one.
        const deno = denoPath ?? (Deno.build.standalone ? undefined : Deno.execPath());
        if (!deno) throw unavailable("set runner.deno to the path of a deno binary");
        const start = Date.now();
        const runId = crypto.randomUUID();
        let run: SandboxRun;
        try {
          run = runSandboxed(deno, code, { timeoutMs, memoryMb });
        } catch (e) {
          if (e instanceof Deno.errors.NotCapable) {
            throw unavailable("start the server with --allow-run=<path of deno>");
          }
          if (e instanceof Deno.errors.NotFound) throw unavailable("runner.deno does not exist");
          throw e;
        }
        traitApi.activeRuns.set(runId, { startedAt: start, cancel: run.cancel });
        try {
          return { ...(await run.result), durationMs: Date.now() - start };
        } finally {
          traitApi.activeRuns.delete(runId);
        }
      },

      cancelRun: (runId: string) => {
        const run = traitApi.activeRuns.get(runId);
        run?.cancel();
        return { cancelled: !!run };
      },

      listActive: () => Array.from(traitApi.activeRuns.keys()),
    };

    const runner_routes = [
      {
        method: "POST" as const,
        path: "/runner/execute",
        _openapi: {
          summary: "Ejecuta un script en un sandbox",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    code: { type: "string" },
                    timeout: { type: "integer", minimum: 1, maximum: 300000 },
                    memoryMb: { type: "integer", minimum: 16, maximum: 1024 },
                  },
                  required: ["code"],
                },
              },
            },
          },
        },
        handler: async (req: Request) => {
          try {
            const { code, timeout, memoryMb } = await jsonObject(req);
            const result = await traitApi.runScript(code, { timeout, memoryMb });
            return result.error
              ? jsonRes({ code: ZenithErrorCode.SCRIPT_FAILED, ...result }, 500)
              : jsonRes(result);
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "GET" as const,
        path: "/runner/active",
        readOnly: true,
        _openapi: { summary: "Lista los scripts en ejecución" },
        handler: async () =>
          new Response(JSON.stringify({ activeRuns: traitApi.listActive() }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      },
    ];

    const run = { output: "string!", durationMs: "integer!" } as const;
    describeAnswers(runner_routes, {
      // A script that fails is a 500 with what it wrote before.
      "POST /runner/execute": {
        200: object(run),
        500: object({
          code: "integer! 141",
          error: "string! Por qué falló o se paró",
          ...run,
        }),
      },
      "GET /runner/active": object({ activeRuns: "string[]!" }),
    });

    return {
      "runner-routes": runner_routes,
      "runner": traitApi,
      "codeRunner": traitApi,
    };
  },
});
