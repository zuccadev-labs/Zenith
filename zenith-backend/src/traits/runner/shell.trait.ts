/**
 * Read-only system commands for the operator: an allowed list with the options of each one, a deadline and a history.
 */
import { describeAnswers, listOf, object } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithErrors } from "../../core/errors.ts";
import { errRes, jsonObject, jsonRes } from "../../core/trait-utils.ts";
import { parseShellCommand, ShellRefusal, shellRoots } from "./shell-policy.ts";

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
/** What the history keeps of each output. */
const HISTORY_OUTPUT_CHARS = 4096;

export interface ShellConfig {
  /** Directories whose files `cat`, `ls`, `grep`… may read. Without them, those commands are refused. */
  readonly roots?: readonly string[];
}

export interface ShellResult {
  output: string;
  exitCode: number;
  durationMs: number;
  allowed: boolean;
  /** The deadline passed and the command was stopped. */
  timedOut?: boolean;
  /** The output passed 1 MiB: it was cut and the command stopped. */
  truncated?: boolean;
}

/** Runs one program with an empty environment and input, until it ends, the deadline or the output limit. */
async function runProgram(
  program: string,
  args: string[],
  timeoutMs: number,
): Promise<Pick<ShellResult, "output" | "exitCode" | "timedOut" | "truncated">> {
  const child = new Deno.Command(program, {
    args,
    // The server's environment holds its secrets.
    clearEnv: true,
    env: { PATH: Deno.env.get("PATH") ?? "/usr/local/bin:/usr/bin:/bin", LC_ALL: "C.UTF-8" },
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  let timedOut = false, truncated = false, size = 0;
  const stop = () => {
    try {
      child.kill("SIGKILL");
    } catch { /* it already ended */ }
  };
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, timeoutMs);
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder();
    let text = "";
    for await (const chunk of stream) {
      const room = MAX_OUTPUT_BYTES - size;
      size += chunk.byteLength;
      text += decoder.decode(chunk.subarray(0, Math.max(room, 0)), { stream: true });
      if (chunk.byteLength > room) {
        truncated = true;
        stop();
      }
    }
    return text + decoder.decode();
  };
  try {
    const [out, err, status] = await Promise.all([
      read(child.stdout),
      read(child.stderr),
      child.status,
    ]);
    return {
      output: out + err,
      exitCode: timedOut ? 124 : status.code,
      ...(timedOut ? { timedOut } : {}),
      ...(truncated ? { truncated } : {}),
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * @barrits-trait ZenithShellAPI
 * @barrits-summary ZenithShellAPI
 * @barrits-provides shell-routes, shell, commandRunner
 * @barrits-consumes telemetry
 * @barrits-state execHistory, maxHistory
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const ShellApiTrait = createTraitDescriptor({
  name: "ZenithShellAPI",
  provides: ["shell-routes", "shell", "commandRunner"],
  consumes: ["telemetry"],
  state: ["execHistory", "maxHistory"],
  runtimes: ["deno"],
  summary:
    "Read-only system commands for the operator: an allowed list with the options of each one, a deadline and a history.",
  create: (deps: Record<string, any>) => {
    const telemetry = deps.traits["telemetry"];

    let roots: string[] = [];

    const remember = (command: string, output: string, exitCode: number, userId: string) => {
      traitApi.execHistory.push({
        command,
        output: output.slice(0, HISTORY_OUTPUT_CHARS),
        exitCode,
        timestamp: Date.now(),
        userId,
      });
      if (traitApi.execHistory.length > traitApi.maxHistory) traitApi.execHistory.shift();
    };

    const traitApi: any = {
      execHistory: [] as Array<
        { command: string; output: string; exitCode: number; timestamp: number; userId: string }
      >,
      maxHistory: 100,

      /** Applies `config.shell`. A root that is not a directory stops the boot. */
      configure: async (config: ShellConfig = {}): Promise<void> => {
        roots = await shellRoots(config.roots ?? []);
      },

      isAllowed: async (command: string): Promise<boolean> => {
        try {
          await parseShellCommand(command, roots);
          return true;
        } catch {
          return false;
        }
      },

      execute: async (
        command: string,
        options: { userId?: string; timeout?: number } = {},
      ): Promise<ShellResult> => {
        if (typeof command !== "string" || !command.trim()) {
          throw ZenithErrors.invalidRequest("command must be a non-empty string.");
        }
        const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS;
        if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT_MS) {
          throw ZenithErrors.invalidRequest(
            `timeout must be a whole number of milliseconds from 1 to ${MAX_TIMEOUT_MS}.`,
          );
        }
        const start = Date.now();
        const userId = options.userId || "anonymous";
        try {
          const { program, args } = await parseShellCommand(command, roots);
          const result = await runProgram(program, args, timeout);
          remember(command, result.output, result.exitCode, userId);
          telemetry?.log?.(
            `[Shell] ${userId}@localhost: ${command} (exit=${result.exitCode}, ${
              Date.now() - start
            }ms)`,
          );
          return { ...result, durationMs: Date.now() - start, allowed: true };
        } catch (e) {
          const refused = e instanceof ShellRefusal;
          const output = refused ? `PERMISSION DENIED: ${e.message}` : (e as Error).message;
          const exitCode = refused ? 126 : 127;
          remember(command, output, exitCode, userId);
          if (refused) telemetry?.warn?.(`[Shell] DENIED command: ${command} (user: ${userId})`);
          return { output, exitCode, durationMs: Date.now() - start, allowed: false };
        }
      },

      getHistory: (userId?: string) => {
        if (userId) {
          return traitApi.execHistory.filter((r: { userId: string }) => r.userId === userId);
        }
        return traitApi.execHistory;
      },

      clearHistory: () => {
        traitApi.execHistory = [];
      },
    };

    const shell_routes = [
      {
        method: "POST" as const,
        path: "/shell/exec",
        _openapi: {
          summary: "Ejecuta un comando de shell permitido",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: { command: { type: "string" }, timeout: { type: "integer" } },
                  required: ["command"],
                },
              },
            },
          },
        },
        handler: async (req: Request, ctx: any) => {
          try {
            const { command, timeout } = await jsonObject(req);
            const userId = ctx?.user?.objectId || "anonymous";
            const result = await traitApi.execute(command, { userId, timeout });
            return jsonRes(result, result.allowed ? 200 : 403);
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "GET" as const,
        path: "/shell/history",
        // Command lines may carry credentials.
        readOnly: false,
        _openapi: { summary: "Lee el historial de comandos de shell" },
        handler: async (_req: Request, ctx: any) => {
          const userId = ctx?.user?.masterKey ? undefined : ctx?.user?.objectId;
          const history = traitApi.getHistory(userId);
          return new Response(JSON.stringify({ history }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
    ];

    const result = object({
      output: "string!",
      exitCode: "integer!",
      durationMs: "integer!",
      allowed: "boolean!",
      timedOut: "boolean",
      truncated: "boolean La salida pasó de 1 MiB",
    });
    describeAnswers(shell_routes, {
      // A command that is refused answers 403 with the same fields.
      "POST /shell/exec": { 200: result, 403: result },
      "GET /shell/history": object({
        history: listOf(object({
          command: "string!",
          output: "string!",
          exitCode: "integer!",
          timestamp: "integer! Milisegundos Unix",
          userId: "string!",
        })),
      }, { required: ["history"] }),
    });

    return {
      "shell-routes": shell_routes,
      "shell": traitApi,
      "commandRunner": traitApi,
    };
  },
});
