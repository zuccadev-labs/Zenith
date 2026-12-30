/**
 * MCP (Model Context Protocol) over Zenith (ADR-022): Cloud Code functions that declare `mcp` are tools an agent
 * calls with a URL and a credential.
 *
 * - **Transport:** Streamable HTTP without state: `POST /mcp` and `POST /t/:tenantId/mcp` answer each JSON-RPC
 *   message with JSON (no SSE, no sessions); `GET` answers 405. Methods: `initialize`, `ping`, `tools/list` and
 *   `tools/call`; notifications get 202.
 * - **Credentials:** an API key with `functions:invoke` (or `functions:invoke:<name|prefix*>`, which shows and runs
 *   only the tools it covers), a session, or, on `/t/:tenantId/mcp`, a token of the
 *   customer's identity provider (multiTenant). Without one: 401 with `WWW-Authenticate` naming the RFC 9728
 *   metadata (`/.well-known/oauth-protected-resource/t/:tenantId/mcp`).
 * - **Tools:** a function is a tool only if its validator declares `mcp`. `tools/list` shows what the caller may
 *   run: the function's access, its micro-app's license for the caller's customer.
 * - **Calls** go the way `POST /functions/:name` goes: access, validator, license, quota and metering
 *   (`fn:<name>`). A refusal is a tool result with `isError: true` and `forbidden: …`, not a protocol error, so
 *   the agent understands it and goes on.
 * - **Origin:** a request with `Origin` must name one of `mcp.allowedOrigins` (DNS rebinding from a browser).
 */
import { describeAnswers, describeBodies, object, refused } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import type { CloudMcpTool, CloudValidator } from "../../core/cloud.ts";
import type { GateContext } from "../../core/gates.ts";
import { outcomeOfCode } from "../../core/gates.ts";
import { safeHeaders } from "../cloud/request-info.ts";
import { functionAccess } from "../cloud/validator.ts";
import { functionScope, hasScope, invokesSomeFunction } from "../../security/api-keys/scopes.ts";

/** Protocol revisions this server speaks; the first is the one it offers when the client's is unknown. */
export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];

export interface McpOptions {
  /** Origins a browser may call from; any other `Origin` is refused. */
  allowedOrigins?: string[];
  /** Server name in `initialize` (`zenith` by default). */
  name?: string;
  /** Instructions for the agent, in `initialize`. */
  instructions?: string;
}

interface RpcMessage {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

const JSON_HEADERS = { "content-type": "application/json" };
const reply = (id: unknown, result: unknown) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), { headers: JSON_HEADERS });
const rpcError = (id: unknown, code: number, message: string, status = 200) =>
  new Response(JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }), {
    status,
    headers: JSON_HEADERS,
  });
const toolText = (text: string, isError: boolean, structured?: unknown) => ({
  content: [{ type: "text", text }],
  ...(structured !== undefined ? { structuredContent: structured } : {}),
  isError,
});

/**
 * @barrits-trait ZenithMcp
 * @barrits-summary ZenithMcp
 * @barrits-provides mcp, mcp-routes
 * @barrits-consumes cloud
 * @barrits-tags uses:tenant, uses:licenses, uses:metering, uses:captcha
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const McpTrait = createTraitDescriptor({
  name: "ZenithMcp",
  provides: ["mcp", "mcp-routes"],
  consumes: ["cloud"],
  tags: ["uses:tenant", "uses:licenses", "uses:metering", "uses:captcha"],
  runtimes: ["deno"],
  summary:
    "MCP server (Streamable HTTP, stateless): Cloud Code functions that declare mcp are tools, with the same access, licenses and metering as /functions.",
  // deno-lint-ignore no-explicit-any
  create: (deps: Record<string, any>) => {
    const cloud = deps.traits["cloud"];
    const opts: Required<Pick<McpOptions, "allowedOrigins" | "name">> & McpOptions = {
      allowedOrigins: [],
      name: "zenith",
    };

    // deno-lint-ignore no-explicit-any
    const isMaster = (ctx: any) => ctx.master === true || ctx.masterKey === true;

    /** The tool declarations, with each function's validator. */
    const declared = (): Array<{ name: string; tool: CloudMcpTool; validator: CloudValidator }> => {
      const out = [];
      for (const name of cloud.listFunctions() as string[]) {
        const entry = cloud.entry(name);
        const tool = entry?.validator?.mcp as CloudMcpTool | undefined;
        if (tool?.description) out.push({ name, tool, validator: entry.validator });
      }
      return out;
    };

    /** A per-call view of the request, for the gates of one tool. */
    // deno-lint-ignore no-explicit-any
    const gateFor = (
      req: Request,
      ctx: any,
      name: string,
      validator: CloudValidator,
    ): GateContext => ({
      req,
      ctx: {
        ...ctx,
        microApp: undefined,
        license: undefined,
        outcome: undefined,
        skipMetering: false,
      },
      route: {
        method: "POST",
        path: "/functions/:functionName",
        access: functionAccess(validator),
      },
      functionName: name,
    });

    /** Why the caller may not run this function (access only), or null. */
    // deno-lint-ignore no-explicit-any
    const accessRefusal = (ctx: any, name: string, validator: CloudValidator): string | null => {
      const access = functionAccess(validator);
      if (isMaster(ctx)) return null;
      if (access === "master") return "this tool needs master access";
      if (access === "public") return null;
      // As on POST /functions/:name: a key reaches only the functions its scopes cover.
      if (ctx.apiKey && !hasScope(ctx.apiKey.scopes ?? [], functionScope(name))) {
        return "this API key's scopes do not cover this tool";
      }
      if (ctx.user || ctx.apiKey || ctx.principal?.kind === "oauth") return null;
      return "this tool needs a credential";
    };

    const refusalText = async (r: Response) => {
      try {
        return String((await r.json()).error ?? r.statusText);
      } catch (_e) {
        return r.statusText || `HTTP ${r.status}`;
      }
    };

    // deno-lint-ignore no-explicit-any
    const listTools = async (req: Request, ctx: any) => {
      const tools = [];
      for (const { name, tool, validator } of declared()) {
        if (accessRefusal(ctx, name, validator)) continue;
        const licenses = deps.traits["licenses"];
        if (licenses?.check && await licenses.check(gateFor(req, ctx, name, validator))) continue;
        tools.push({
          name,
          ...(tool.title ? { title: tool.title } : {}),
          description: tool.description,
          inputSchema: tool.inputSchema ?? { type: "object" },
          ...(tool.annotations ? { annotations: tool.annotations } : {}),
        });
      }
      return { tools };
    };

    // deno-lint-ignore no-explicit-any
    const callTool = async (
      req: Request,
      ctx: any,
      params: Record<string, unknown>,
      id: unknown,
    ) => {
      const name = String(params?.name ?? "");
      const args = params?.arguments ?? {};
      const found = declared().find((t) => t.name === name);
      // A master-only function is not a tool for anyone else: it answers as if it did not exist.
      if (!found || (functionAccess(found.validator) === "master" && !isMaster(ctx))) {
        return rpcError(id, -32602, `Unknown tool: ${name}`);
      }
      if (typeof args !== "object" || Array.isArray(args) || args === null) {
        return rpcError(id, -32602, "arguments must be an object");
      }
      const g = gateFor(req, ctx, name, found.validator);
      const metering = deps.traits["metering"];
      const done = (result: "ok" | "error" | "denied", body: unknown) => {
        metering?.record?.(g, result);
        return reply(id, body);
      };
      const why = accessRefusal(ctx, name, found.validator);
      if (why) return done("denied", toolText(`forbidden: ${why}`, true));
      for (const gate of [deps.traits["licenses"], metering, deps.traits["captcha"]]) {
        const cut = gate?.check ? await gate.check(g) : undefined;
        if (cut instanceof Response) {
          const prefix = cut.status === 429 ? "rate_limited" : "forbidden";
          return done("denied", toolText(`${prefix}: ${await refusalText(cut)}`, true));
        }
      }
      try {
        const result = await cloud.run(name, args as Record<string, unknown>, {
          user: ctx.user,
          master: isMaster(ctx),
          // A machine credential (an API key, a customer's token) passes requireUser, never role requirements.
          apiKey: !ctx.user && (!!ctx.apiKey || g.ctx.principal?.kind === "oauth"),
          // With a key, the chain this tool call starts keeps its scopes (core/context.ts keyChain).
          ...(ctx.apiKey && !isMaster(ctx) ? { keyScopes: ctx.apiKey.scopes ?? [] } : {}),
          ip: ctx.clientIp,
          headers: safeHeaders(req.headers),
          principal: g.ctx.principal,
          tenantId: g.ctx.tenantId,
          license: g.ctx.license,
        });
        const structured = result !== null && typeof result === "object" && !Array.isArray(result)
          ? result
          : undefined;
        return done("ok", toolText(JSON.stringify(result ?? null), false, structured));
      } catch (e) {
        const err = e as { code?: number; message?: string };
        const coded = Number.isInteger(err?.code);
        const outcome = coded ? outcomeOfCode(err.code) : "error";
        if (!coded) console.error(`[mcp] tool ${name} failed:`, e);
        const text = outcome === "denied"
          ? `forbidden: ${err.message}`
          : coded
          ? `error ${err.code}: ${err.message}`
          : "error: the tool failed";
        return done(outcome, toolText(text, true));
      }
    };

    /** The 401 that tells an MCP client where to sign in. */
    const unauthorized = (req: Request, tenantId?: string) => {
      const tenant = deps.traits["tenant"];
      const meta = tenantId && tenant?.resourceUrl
        ? tenant.resourceUrl(req, `/.well-known/oauth-protected-resource/t/${tenantId}/mcp`)
        : undefined;
      return new Response(JSON.stringify({ code: 209, error: "Authentication required." }), {
        status: 401,
        headers: {
          ...JSON_HEADERS,
          "WWW-Authenticate": meta ? `Bearer resource_metadata="${meta}"` : "Bearer",
        },
      });
    };

    // deno-lint-ignore no-explicit-any
    const handle = async (req: Request, ctx: any): Promise<Response> => {
      const origin = req.headers.get("origin");
      if (origin && !opts.allowedOrigins.includes(origin)) {
        return new Response(JSON.stringify({ code: 119, error: "Origin not allowed." }), {
          status: 403,
          headers: JSON_HEADERS,
        });
      }
      const tenantId: string | undefined = ctx.params?.tenantId;
      const identified = isMaster(ctx) || ctx.user || ctx.apiKey || ctx.principal?.kind === "oauth";
      if (!identified) return unauthorized(req, tenantId);
      if (ctx.apiKey && !isMaster(ctx) && !invokesSomeFunction(ctx.apiKey.scopes ?? [])) {
        return new Response(
          JSON.stringify({ code: 119, error: "This API key needs scope functions:invoke." }),
          { status: 403, headers: JSON_HEADERS },
        );
      }
      const version = req.headers.get("mcp-protocol-version");
      if (version && !MCP_PROTOCOL_VERSIONS.includes(version)) {
        return rpcError(null, -32600, `Unsupported MCP-Protocol-Version: ${version}`, 400);
      }
      let msg: RpcMessage;
      try {
        msg = await req.json();
      } catch (_e) {
        return rpcError(null, -32700, "Parse error", 400);
      }
      if (Array.isArray(msg) || !msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
        return rpcError(null, -32600, "Invalid request: one JSON-RPC 2.0 message per POST", 400);
      }
      // A notification or a response from the client: accepted, nothing to answer.
      if (msg.id === undefined || msg.id === null || !msg.method) {
        return new Response(null, { status: 202 });
      }
      const id = msg.id;
      // The HTTP request itself is not metered: each tool call is, as fn:<name>.
      ctx.skipMetering = true;
      switch (msg.method) {
        case "initialize": {
          const asked = String(msg.params?.protocolVersion ?? "");
          return reply(id, {
            protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked)
              ? asked
              : MCP_PROTOCOL_VERSIONS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: opts.name, version: "1" },
            ...(opts.instructions ? { instructions: opts.instructions } : {}),
          });
        }
        case "ping":
          return reply(id, {});
        case "tools/list":
          return reply(id, await listTools(req, ctx));
        case "tools/call":
          return await callTool(req, ctx, msg.params ?? {}, id);
        default:
          return rpcError(id, -32601, `Method not found: ${msg.method}`);
      }
    };

    const notAllowed = () =>
      new Response(
        JSON.stringify({ code: 119, error: "Use POST: this server has no SSE stream." }),
        {
          status: 405,
          headers: { ...JSON_HEADERS, Allow: "POST" },
        },
      );
    const tidParam = { name: "tenantId", in: "path", required: true, schema: { type: "string" } };

    const routes = [
      {
        method: "POST" as const,
        path: "/mcp",
        access: "public" as const,
        appIdOptional: true,
        _openapi: {
          tag: "MCP",
          summary: "Servidor MCP (Streamable HTTP, sin estado)",
          description:
            "JSON-RPC 2.0: initialize, ping, tools/list y tools/call. Con una API key con functions:invoke o una sesión.",
        },
        handler: handle,
      },
      {
        method: "GET" as const,
        path: "/mcp",
        readOnly: false,
        access: "public" as const,
        appIdOptional: true,
        handler: notAllowed,
        _openapi: { tag: "MCP", summary: "Responde 405: el servidor no abre flujo SSE" },
      },
      {
        method: "POST" as const,
        path: "/t/:tenantId/mcp",
        access: "public" as const,
        appIdOptional: true,
        _openapi: {
          tag: "MCP",
          summary: "Servidor MCP de un cliente",
          description:
            "Como /mcp, y además acepta tokens OAuth del proveedor de identidad del cliente (multiTenant).",
          parameters: [tidParam],
        },
        handler: handle,
      },
      {
        method: "GET" as const,
        path: "/t/:tenantId/mcp",
        readOnly: false,
        access: "public" as const,
        appIdOptional: true,
        handler: notAllowed,
        _openapi: {
          tag: "MCP",
          summary: "Responde 405: el servidor no abre flujo SSE",
          parameters: [tidParam],
        },
      },
      {
        method: "GET" as const,
        path: "/.well-known/oauth-protected-resource/t/:tenantId/mcp",
        readOnly: false,
        access: "public" as const,
        appIdOptional: true,
        _openapi: {
          tag: "MCP",
          summary: "Metadatos del recurso protegido (RFC 9728)",
          description: "El servidor de autorización del cliente para su /t/:tenantId/mcp.",
          parameters: [tidParam],
        },
        // deno-lint-ignore no-explicit-any
        handler: async (req: Request, ctx: any) => {
          const tenant = deps.traits["tenant"];
          const t = tenant ? await tenant.getTenant(ctx.params.tenantId) : null;
          if (!t?.oauth?.issuer || t.status === "suspended") {
            return new Response(JSON.stringify({ code: 101, error: "Not found." }), {
              status: 404,
              headers: JSON_HEADERS,
            });
          }
          return new Response(
            JSON.stringify({
              resource: tenant.resourceUrl(req, `/t/${t.tenantId}/mcp`),
              authorization_servers: [t.oauth.issuer],
              ...(t.oauth.scopes?.length ? { scopes_supported: t.oauth.scopes } : {}),
              bearer_methods_supported: ["header"],
            }),
            { headers: { ...JSON_HEADERS, "cache-control": "public, max-age=300" } },
          );
        },
      },
    ];

    const rpc = object({
      jsonrpc: { type: "string", enum: ["2.0"] },
      id: { type: ["string", "integer"], description: "Sin id es una notificación" },
      method: "string! initialize, ping, tools/list o tools/call",
      params: "object",
    }, { required: ["jsonrpc"] });
    describeBodies(routes, {
      "POST /mcp": rpc,
      "POST /t/:tenantId/mcp": rpc,
    });

    const answered = {
      200: object({
        jsonrpc: { type: "string", enum: ["2.0"] },
        id: { type: ["string", "integer"] },
        result: "object Según method",
        error: object({ code: "integer!", message: "string!" }),
      }, { required: ["jsonrpc", "id"] }),
      202: null, // a notification
    };
    describeAnswers(routes, {
      "POST /mcp": answered,
      "GET /mcp": { 405: refused },
      "POST /t/:tenantId/mcp": answered,
      "GET /t/:tenantId/mcp": { 405: refused },
      "GET /.well-known/oauth-protected-resource/t/:tenantId/mcp": object({
        resource: "string!",
        authorization_servers: "string[]!",
        scopes_supported: "string[]",
        bearer_methods_supported: "string[]!",
      }),
    });

    const api = {
      configure: (o: McpOptions) =>
        Object.assign(opts, o, { allowedOrigins: o.allowedOrigins ?? [] }),
      tools: () => declared().map(({ name, tool }) => ({ name, ...tool })),
      handle,
    };
    return { mcp: api, "mcp-routes": routes };
  },
});
