/**
 * What Cloud Code holds, for whoever administers the server (master access):
 *
 * - `GET /zen/cloud-code`: the functions with who may call them, triggers, jobs, schedules and routes, and whether the
 *   source can be read here.
 * - `GET /zen/cloud-code/files` and `GET /zen/cloud-code/file?path=`: the source, with `cloudCodeSource: true` in the
 *   config. Only `.ts` and `.js` files under the directories of `cloudCodePath`, never through a link, and only a path
 *   the list itself gives.
 */
import { describeAnswers, listOf, object, oneOf, results } from "../../core/openapi-body.ts";
import { fromFileUrl, join, relative } from "@std/path";
import { _cloudCodeRegistry, type CloudValidator, customRouteTable } from "../../core/cloud.ts";
import { appOfFunction } from "../../core/micro-apps.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { functionAccess } from "./validator.ts";
import { errRes, jsonRes } from "../../core/trait-utils.ts";

const SOURCE = /\.(ts|tsx|js|jsx|mjs)$/;
/** Directories that hold other people's code, or none. */
const SKIPPED = new Set(["node_modules", "vendor"]);
const MAX_FILES = 2_000;
const MAX_FILE_BYTES = 1024 * 1024;

/** Why the source cannot be read, or `null` when it can. */
export type SourceState = "disabled" | "compiled" | "not-found" | null;
export interface SourceOptions {
  /** `cloudCodeSource` of the config. */
  readonly enabled: boolean;
  /** `cloudCodePath` of the config. */
  readonly paths: readonly string[];
  /** Whether this program is a compiled binary, which carries no source files. */
  readonly compiled: boolean;
}
interface SourceFile {
  /** As the routes name it: the root's name and the path inside, with `/`. */
  path: string;
  size: number;
  absolute: string;
}

/** The directories of the entries, resolved; one that is not there is left out. */
async function rootsOf(paths: readonly string[]): Promise<{ name: string; dir: string }[]> {
  const roots = new Map<string, string>();
  for (const p of paths) {
    const base = p.startsWith("file:") ? fromFileUrl(p) : p;
    try {
      const dir = await Deno.realPath(SOURCE.test(base) ? join(base, "..") : base);
      if (roots.has(dir)) continue;
      // Two micro-apps may both keep theirs in cloud/: the second one is cloud-2.
      const own = dir.split(/[\\/]/).filter(Boolean).at(-1) ?? "cloud";
      const taken = [...roots.values()];
      let name = own;
      for (let n = 2; taken.includes(name); n++) name = `${own}-${n}`;
      roots.set(dir, name);
    } catch (e) {
      if (!(e instanceof Deno.errors.NotFound)) throw e;
    }
  }
  return [...roots].map(([dir, name]) => ({ name, dir }));
}

/** Every source file under the roots, by path. Links are not followed and hidden names are left out. */
async function sourceFiles(paths: readonly string[]): Promise<SourceFile[]> {
  const found: SourceFile[] = [];
  const walk = async (root: { name: string; dir: string }, dir: string): Promise<void> => {
    for await (const e of Deno.readDir(dir)) {
      if (e.name.startsWith(".") || e.isSymlink || found.length >= MAX_FILES) continue;
      const absolute = join(dir, e.name);
      if (e.isDirectory && !SKIPPED.has(e.name)) await walk(root, absolute);
      else if (e.isFile && SOURCE.test(e.name)) {
        found.push({
          path: `${root.name}/${relative(root.dir, absolute).replaceAll("\\", "/")}`,
          size: (await Deno.stat(absolute)).size,
          absolute,
        });
      }
    }
  };
  for (const root of await rootsOf(paths)) await walk(root, root.dir);
  return found.sort((a, b) => a.path.localeCompare(b.path));
}

async function sourceState(o: SourceOptions): Promise<SourceState> {
  if (!o.enabled) return "disabled";
  if (o.compiled) return "compiled";
  return (await rootsOf(o.paths)).length ? null : "not-found";
}

const REASONS: Record<Exclude<SourceState, null>, string> = {
  "disabled": "The Cloud Code source is not readable: set cloudCodeSource to true.",
  "compiled": "This server is a compiled binary: the Cloud Code source is not embedded.",
  "not-found": "The directory of cloudCodePath is not on this server.",
};

/** Who may call a function, in one word, and what it declares. */
function describe(name: string, v: CloudValidator | undefined) {
  const roles = [v?.requireAnyUserRoles, v?.requireAllUserRoles].flatMap((r) =>
    Array.isArray(r) ? r : []
  );
  const fields = v?.fields ?? {};
  const app = appOfFunction(name)?.id;
  return {
    name,
    access: functionAccess(v),
    ...(roles.length ? { roles } : {}),
    ...(app ? { app } : {}),
    ...(v?.mcp ? { mcp: true } : {}),
    params: Array.isArray(fields)
      ? fields.map((param) => ({ name: param, required: true }))
      : Object.entries(fields).map(([param, f]) =>
        typeof f === "string" ? { name: f, required: true } : {
          name: param,
          ...(f?.type ? { type: typeof f.type === "string" ? f.type : f.type.name } : {}),
          required: f?.required === true,
        }
      ),
  };
}

/** What is registered. Cloud Code is one registry per process: every app of the server shares it. */
export function cloudCodeListing() {
  const r = _cloudCodeRegistry;
  const byName = <T extends { name: string }>(rows: T[]) =>
    rows.sort((a, b) => a.name.localeCompare(b.name));
  return {
    functions: byName(r.listFunctions().map((n) => describe(n, r.getFunction(n)?.validator))),
    triggers: r.triggerCategories().flatMap((type) =>
      r.listTriggers(type).sort().map((className) => ({ type, className }))
    ),
    jobs: byName(r.listJobs().map((name) => ({ name }))),
    schedules: byName(
      r.listSchedules().map(({ name, job, tenant, app, spec }) => ({
        name,
        job,
        ...spec,
        ...(tenant ? { tenant } : {}),
        ...(app ? { app } : {}),
      })),
    ),
    routes: customRouteTable.map(({ method, path, access }) => ({ method, path, access })),
  };
}

export function cloudCodeListingRoutes(options: () => SourceOptions) {
  const readable = async (): Promise<SourceFile[]> => {
    const state = await sourceState(options());
    if (state) throw new ZenithError(ZenithErrorCode.OPERATION_FORBIDDEN, REASONS[state], 403);
    return await sourceFiles(options().paths);
  };
  const route = (
    path: string,
    summary: string,
    description: string,
    readOnly: boolean,
    handler: (req: Request) => Promise<unknown>,
    parameters: unknown[] = [],
  ) => ({
    method: "GET" as const,
    path,
    access: "master" as const,
    readOnly,
    _openapi: { summary, description, parameters },
    handler: async (req: Request) => {
      try {
        return jsonRes(await handler(req));
      } catch (e) {
        return errRes(e);
      }
    },
  });
  const access = oneOf(["public", "user", "master"]);
  const file = { path: "string!", size: "integer! Bytes" };
  return describeAnswers([
    route(
      "/zen/cloud-code",
      "Lista lo que hay en Cloud Code",
      "Funciones con su acceso, triggers, jobs, horarios y rutas, y si se puede leer el código.",
      true,
      async () => {
        const state = await sourceState(options());
        return {
          ...cloudCodeListing(),
          source: {
            available: state === null,
            ...(state ? { reason: state, message: REASONS[state] } : {}),
          },
        };
      },
    ),
    // The source may carry a secret someone wrote in it: read-only access does not get it.
    route(
      "/zen/cloud-code/files",
      "Lista los archivos de Cloud Code",
      "Necesita cloudCodeSource. Un binario compilado no los lleva.",
      false,
      async () => ({ results: (await readable()).map(({ path, size }) => ({ path, size })) }),
    ),
    route(
      "/zen/cloud-code/file",
      "Lee un archivo de Cloud Code",
      "path, como lo da la lista. Solo lectura, hasta 1 MiB.",
      false,
      async (req) => {
        const path = new URL(req.url).searchParams.get("path") ?? "";
        const file = (await readable()).find((f) => f.path === path);
        if (!file) throw ZenithErrors.notFound("File", path.slice(0, 200));
        if (file.size > MAX_FILE_BYTES) {
          throw ZenithErrors.validationFailed("The file is larger than 1 MiB.");
        }
        return { path, size: file.size, content: await Deno.readTextFile(file.absolute) };
      },
      [{ name: "path", in: "query", required: true, schema: { type: "string" } }],
    ),
  ], {
    "GET /zen/cloud-code": object({
      functions: listOf(object({
        name: "string!",
        access,
        roles: "string[]",
        app: "string Su micro-app",
        mcp: "boolean",
        params: listOf(object({ name: "string!", type: "string", required: "boolean!" })),
      }, { required: ["access", "params"] })),
      triggers: listOf(object({ type: "string!", className: "string!" })),
      jobs: listOf(object({ name: "string!" })),
      schedules: listOf(object({
        name: "string!",
        job: "string!",
        every: "string",
        at: "string",
        cron: "string",
        timezone: "string",
        tenant: "string",
        app: "string",
      })),
      routes: listOf(
        object({ method: "string!", path: "string!", access }, { required: ["access"] }),
      ),
      source: object({
        available: "boolean!",
        reason: oneOf(["disabled", "compiled", "not-found"]),
        message: "string",
      }),
    }, { required: ["functions", "triggers", "jobs", "schedules", "routes", "source"] }),
    "GET /zen/cloud-code/files": results(object(file)),
    "GET /zen/cloud-code/file": object({ ...file, content: "string!" }),
  });
}
