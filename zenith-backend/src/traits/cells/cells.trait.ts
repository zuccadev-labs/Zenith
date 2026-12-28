/**
 * Cells: Zenith's standard unit of stateful work (ADR-019). A cell is a single-threaded actor with
 * its own SQLite database, addressed by name or id, with the Cloudflare Durable Objects API (which
 * workerd implements too): `DurableObjectNamespace`/`Id`/`Stub`, `ctx.storage` (key-value, `sql.exec`,
 * transactions, alarms), `blockConcurrencyWhile`, plus KV and Queue bindings.
 *
 * - **Providers:** `local` (default; this process, one SQLite file per cell, hibernation, alarms,
 *   limits) and `workerd` (experimental; cells served by workerd and reached over HTTP).
 * - **Configured** after composition with `config.cells` (mod.ts). Until then the local provider uses
 *   `ZENITH_CELLS_DIR` (or `.zenith/cells`) and touches the disk only when a cell runs.
 * - **Cloud Code:** `Zen.Cells.define(className, Class, { binding })`, `Zen.Cells.get(binding, name)`.
 * - **Admin API** (master key only): `GET /zen/cells`, `GET /zen/cells/:binding`,
 *   `POST /zen/cells/:binding/:name/rpc/:method` (`{ args }`) and
 *   `POST /zen/cells/:binding/:name/hibernate`.
 * - **Calls back** of the cells on workerd: `POST /zen/cells/bindings`, with the grant of the call (grant.ts), and
 *   `POST /zen/cells/bindings/stream` for the contents of the R2 buckets (r2.ts).
 */
import {
  content,
  describeAnswers,
  describeBodies,
  listOf,
  object,
  oneOf,
} from "../../core/openapi-body.ts";
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { errRes, jsonRes, pathParams } from "../../core/trait-utils.ts";
import { type CellsApi, createCellsApi } from "./api.ts";
import { CELL_STATUS, cellParseCode, cellStatus, opError } from "./bindings.ts";
import { cellFrame, cellUnframe } from "./r2.ts";
import type { GrantedCall } from "./grant.ts";
import { cellDecode, cellEncode } from "./portable.ts";
import type { JobQueueLike } from "./queue.ts";
import { eventLines, LINES_TYPE } from "./stream.ts";
import { CellError } from "./types.ts";

/** A failure over HTTP: Parse's number in `code`, the runtime's word (`CellError.code`) in `reason`. */
function cellErr(e: unknown): Response {
  // An error of the runtime, also when a cell on workerd sent it (then it is not an instance).
  const { name, code, message } = (e ?? {}) as CellError;
  if (e instanceof CellError || (name === "CellError" && typeof code === "string")) {
    return jsonRes({ code: cellParseCode(code), reason: code, error: message }, cellStatus(code));
  }
  // On workerd a cell's TypeError arrives as an Error with its name.
  const remote = (e as { remote?: boolean })?.remote && ["TypeError", "SyntaxError"].includes(name);
  if (e instanceof TypeError || e instanceof SyntaxError || remote) {
    return jsonRes(
      { code: cellParseCode("bad_request"), reason: "bad_request", error: message },
      400,
    );
  }
  return errRes(e);
}

/** What the call back of a cell reads: a page of 1000 objects is under it, and so is the longest conversation. */
const CALL_BACK_BYTES = 1024 * 1024;

/** The routes of `cells`: the admin ones (master key only) and the calls back of the cells on workerd. */
export function cellsRoutes(cells: CellsApi): unknown[] {
  const tags = ["Cells"];
  const routes = [
    {
      method: "GET" as const,
      path: "/zen/cells",
      readOnly: true,
      _openapi: { summary: "Proveedor, clases y contadores de las cells", tags },
      handler: () => {
        try {
          return jsonRes(cells.stats());
        } catch (e) {
          return cellErr(e);
        }
      },
    },
    {
      method: "GET" as const,
      path: "/zen/cells/:binding",
      readOnly: true,
      _openapi: {
        summary: "Cells existentes de una clase",
        description: "Con el proveedor local.",
        tags,
      },
      handler: (req: Request) => {
        try {
          const p = pathParams("/zen/cells/:binding", req.url)!;
          const local = cells.local();
          if (!local) throw new CellError("unsupported", "listing needs the local provider");
          local.namespace(p.binding); // 404 if unknown
          const cls = local.stats().classes.find((c) =>
            c.binding === p.binding || c.className === p.binding
          )!;
          return jsonRes({ className: cls.className, cells: local.list(cls.className) });
        } catch (e) {
          return cellErr(e);
        }
      },
    },
    {
      method: "POST" as const,
      path: "/zen/cells/:binding/:name/rpc/:method",
      _openapi: {
        summary: "Llama a un método de una cell",
        description: "La cell se llama :name.",
        tags,
        requestBody: {
          content: {
            "application/json": {
              schema: { type: "object", properties: { args: { type: "array" } } },
            },
          },
        },
      },
      handler: async (req: Request) => {
        try {
          const p = pathParams("/zen/cells/:binding/:name/rpc/:method", req.url)!;
          const body = await req.json().catch(() => ({}));
          const args = Array.isArray(body?.args) ? body.args : [];
          const stub = cells.namespace(p.binding).getByName(
            decodeURIComponent(p.name),
          ) as unknown as Record<
            string,
            (...a: unknown[]) => Promise<unknown>
          >;
          const value = await stub[p.method](...args);
          return jsonRes({ value: value === undefined ? null : value });
        } catch (e) {
          return cellErr(e);
        }
      },
    },
    {
      method: "POST" as const,
      path: "/zen/cells/:binding/:name/hibernate",
      _openapi: {
        summary: "Hiberna una cell",
        description: "Hiberna ya la cell :name, si está inactiva.",
        tags,
      },
      handler: (req: Request) => {
        try {
          const p = pathParams("/zen/cells/:binding/:name/hibernate", req.url)!;
          const local = cells.local();
          if (!local) throw new CellError("unsupported", "hibernate needs the local provider");
          const ns = local.namespace(p.binding);
          const cls = local.stats().classes.find((c) =>
            c.binding === p.binding || c.className === p.binding
          )!;
          const id = ns.idFromName(decodeURIComponent(p.name));
          return jsonRes({ hibernated: local.hibernate(cls.className, id) });
        } catch (e) {
          return cellErr(e);
        }
      },
    },
  ];

  const back = {
    method: "POST" as const,
    path: "/zen/cells/bindings",
    // Not public: `grantOf` refuses whoever has no grant signed by Zenith, before the body is read.
    access: "public" as const,
    maxBodyBytes: CALL_BACK_BYTES,
    _openapi: {
      summary: "Llamada de una celda de workerd a Zenith",
      description:
        "La hace el proyecto generado, con la cabecera Zen-Cells-Grant que Zenith firmó " +
        "para esa llamada, esa clase, esa app y ese cliente. Sin ella responde 401.",
      tags,
    },
    handler: async (req: Request) => {
      let granted: GrantedCall;
      try {
        granted = await cells.grantOf(req);
      } catch (e) {
        return errRes(e);
      }
      try {
        const body = await req.json();
        if (typeof body?.op !== "string" || !Array.isArray(body.args)) {
          throw new CellError("bad_request", "op: a text; args: a list");
        }
        const id = body.id;
        if (id !== undefined && !(typeof id === "string" && /^[A-Za-z0-9_-]{8,128}$/.test(id))) {
          throw new CellError("bad_request", "id: 8 to 128 letters, digits, - or _");
        }
        if (body.op === "ai.stream") {
          const off = new AbortController();
          const args = cellDecode(body.args) as unknown[];
          const events = cells.runStream(granted, body.op, args, off.signal);
          return await eventLines(events, () => off.abort(), opError);
        }
        const value = await cells.runOp(granted, body.op, cellDecode(body.args) as unknown[], id);
        // Not jsonRes: it rewrites every ACL for the SDKs, and a cell reads what Zen.DB answers.
        return Response.json({ value: cellEncode(value) });
      } catch (e) {
        return failedOp(e);
      }
    },
  };
  /** What a call back gets for an operation that failed. */
  const failedOp = (e: unknown) => {
    const { name, message, code, httpStatus } = opError(e);
    const pending = (e as { extra?: { pending?: boolean } })?.extra?.pending;
    return jsonRes({ code, error: message, name, ...(pending ? { pending } : {}) }, httpStatus);
  };
  const stream = {
    method: "POST" as const,
    path: "/zen/cells/bindings/stream",
    // As the one above. The content is not read into memory: the bucket stops it at `cells.maxObjectBytes`.
    access: "public" as const,
    maxBodyBytes: "own" as const,
    _openapi: {
      summary: "Llamada de una celda de workerd con un contenido (R2)",
      description:
        "Como POST /zen/cells/bindings, con la misma cabecera. El cuerpo es una línea de JSON con op y args, y " +
        "después el contenido en trozos, cada uno tras su longitud (4 bytes) y con uno de longitud 0 al final; la " +
        "respuesta, igual, con value en la línea.",
      tags,
      requestBody: {
        content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
      },
    },
    handler: async (req: Request) => {
      let granted: GrantedCall;
      try {
        granted = await cells.grantOf(req);
      } catch (e) {
        await req.body?.cancel().catch(() => {});
        return errRes(e);
      }
      let sent: ReadableStream<Uint8Array> | undefined;
      try {
        const { head, body } = await cellUnframe(req.body);
        sent = body;
        const { op, args } = (head ?? {}) as { op?: unknown; args?: unknown };
        if (typeof op !== "string" || !Array.isArray(args)) {
          throw new CellError("bad_request", "op: a text; args: a list");
        }
        const out = await cells.runWithBody(granted, op, args, body);
        return new Response(
          cellFrame({ value: out.value }, out.body ?? null) as BodyInit,
          { headers: { "content-type": "application/octet-stream", "cache-control": "no-store" } },
        );
      } catch (e) {
        await sent?.cancel().catch(() => {});
        return failedOp(e);
      }
    },
  };
  describeBodies([...routes, back], {
    "POST /zen/cells/:binding/:name/hibernate": null,
    "POST /zen/cells/bindings": object({
      op:
        "string! La operación: db.find, ai.chat, ai.stream, functions.run, agents.turn, queue.send…",
      args: "array! Sus argumentos",
      id: "string Id de la llamada: repetida con el mismo, una escritura no se hace dos veces",
    }),
  });
  describeAnswers([back, stream], {
    "POST /zen/cells/bindings": {
      content: {
        "application/json": { schema: object({ value: "any Lo que devuelve la operación" }) },
        [LINES_TYPE]: {
          schema: {
            type: "string",
            description:
              "Con ai.stream: un JSON por línea, { value } por trozo y al final { end } o { error }",
          },
        },
      },
    },
    "POST /zen/cells/bindings/stream": content("application/octet-stream"),
  });
  const failed = object({
    code: "integer!",
    reason: oneOf(Object.keys(CELL_STATUS)),
    error: "string!",
  }, { required: ["reason"] });
  describeAnswers(routes, {
    "GET /zen/cells": {
      oneOf: [
        object({
          provider: oneOf(["local"]),
          classes: listOf(object({ className: "string!", binding: "string!" })),
          resident: "integer! En memoria",
          activations: "integer!",
          hibernations: "integer!",
          alarms: "integer! Pendientes",
        }, { required: ["provider", "classes"] }),
        object({ provider: oneOf(["workerd"]), url: "string!", classes: "string[]!" }, {
          required: ["provider"],
        }),
      ],
    },
    "GET /zen/cells/:binding": object({
      className: "string!",
      cells: listOf(object({ id: "string!", name: "string?!" })),
    }, { required: ["cells"] }),
    "POST /zen/cells/:binding/:name/rpc/:method": {
      200: object({ value: "any! Lo que devuelve el método, o null" }),
      400: failed,
      404: failed,
    },
    "POST /zen/cells/:binding/:name/hibernate": object({
      hibernated: "boolean! false si estaba ocupada o no estaba en memoria",
    }),
  });

  return [back, stream, ...routes];
}

/**
 * The `cells` feature: the capability, its admin routes and the local/workerd providers.
 *
 * @barrits-trait ZenithCells
 * @barrits-summary ZenithCells
 * @barrits-provides cells-routes, cells
 * @barrits-consumes
 * @barrits-tags uses:queue
 * @barrits-state cellsConfig
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const CellsTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithCells",
  provides: ["cells-routes", "cells"],
  consumes: [],
  tags: ["uses:queue"],
  state: ["cellsConfig"],
  runtimes: ["deno"],
  summary:
    "Cells (Durable Objects): single-threaded actors with their own SQLite, alarms and hibernation; Cloudflare-compatible bindings; local provider and experimental workerd provider.",
  create: (deps: Record<string, any>) => {
    const cells = createCellsApi({}, {
      jobs: () => deps.traits?.["queue"] as JobQueueLike | undefined,
      db: () => deps.traits?.["db"],
      ai: () => deps.traits?.["ai"],
      contents: () => deps.traits?.["storage"]?.contents?.(),
      ratelimit: () => deps.traits?.["ratelimit"],
      metrics: () => deps.traits?.["metric-registry"],
      identity: {
        authentication: () => deps.traits?.["authentication"],
        tenants: () => deps.traits?.["tenantManager"],
      },
    });
    return { cells, "cells-routes": cellsRoutes(cells) };
  },
});
