/**
 * @module @zenith/cluster/federation
 *
 * The `zenith.ZenithFederation` gRPC service (zenith.proto): `Call` runs a route of an app, and `Ping` says the node is
 * alive.
 *
 * `Call` goes through the app's own HTTP handler: the call's metadata are the request's headers and its peer is the
 * request's client. So sessions, API keys, the master key's limits, rate limits and the access of each route are the
 * ones of HTTP, and there is no second place where they could be missing.
 */
import * as grpc from "@grpc/grpc-js";
import { fromJSON } from "@grpc/proto-loader";
import { ZENITH_VERSION } from "../../version.ts";

export type AppHandler = (
  req: Request,
  info?: Deno.ServeHandlerInfo,
) => Response | Promise<Response>;

export interface RpcRequest {
  targetAppId: string;
  /** `<METHOD> <path>`: `POST /functions/hello`, `GET /classes/Post?limit=5`. */
  action: string;
  /** The body, as JSON text. Empty for none. */
  payloadJson: string;
}

export interface RpcResponse {
  success: boolean;
  dataJson: string;
  error: string;
  errorCode: number;
  httpStatus: number;
}

const field = (type: string, id: number) => ({ type, id });

/** zenith.proto, as protobuf.js reads it: the engine runs from JSR and from a compiled binary, without the file. */
const DESCRIPTOR = {
  nested: {
    zenith: {
      nested: {
        ZenithFederation: {
          methods: {
            Call: { requestType: "RpcRequest", responseType: "RpcResponse" },
            Ping: { requestType: "PingRequest", responseType: "PingResponse" },
          },
        },
        RpcRequest: {
          fields: {
            targetAppId: field("string", 1),
            action: field("string", 2),
            payloadJson: field("string", 3),
          },
        },
        RpcResponse: {
          fields: {
            success: field("bool", 1),
            dataJson: field("string", 2),
            error: field("string", 3),
            errorCode: field("int32", 4),
            httpStatus: field("int32", 5),
          },
        },
        PingRequest: { fields: { nodeId: field("string", 1) } },
        PingResponse: { fields: { alive: field("bool", 1), version: field("string", 2) } },
      },
    },
  },
};

export const FEDERATION = "zenith.ZenithFederation";
export const federationDefinition = fromJSON(DESCRIPTOR as Parameters<typeof fromJSON>[0], {
  keepCase: true,
  defaults: true,
})[FEDERATION] as grpc.ServiceDefinition;

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]);
/** Headers of the transport, not of the caller. */
const HOP = /^(:|grpc-|connection$|content-length$|host$|te$|transfer-encoding$|upgrade$)/;
/** What a response may weigh: gRPC clients refuse more than 4 MiB by default. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024 - 1024;

class RpcError extends Error {
  constructor(readonly code: grpc.status, message: string) {
    super(message);
  }
}

/** `ipv4:1.2.3.4:5`, `1.2.3.4:5` or `[::1]:5` as a socket address. */
function peerAddress(peer: string): Deno.NetAddr {
  const m = /^(?:ipv[46]:)?(?:\[(.+)\]|(.+)):(\d+)$/.exec(peer);
  return { transport: "tcp", hostname: m?.[1] ?? m?.[2] ?? "unknown", port: Number(m?.[3] ?? 0) };
}

function httpRequest(rpc: RpcRequest, metadata: grpc.Metadata, appId: string): Request {
  const m = /^([A-Z]+) (\/\S*)$/.exec(rpc.action);
  if (!m || !METHODS.has(m[1]) || m[2].startsWith("//")) {
    throw new RpcError(
      grpc.status.INVALID_ARGUMENT,
      'action must be "<METHOD> <path>", such as "GET /classes/Post".',
    );
  }
  const headers = new Headers();
  for (const name of Object.keys(metadata.getMap())) {
    if (HOP.test(name) || name.endsWith("-bin")) continue;
    for (const v of metadata.get(name)) headers.append(name, String(v));
  }
  headers.set("content-type", "application/json");
  headers.set("x-parse-application-id", appId);
  headers.delete("zen-application-id");
  const bodyless = m[1] === "GET";
  if (bodyless && rpc.payloadJson) {
    throw new RpcError(
      grpc.status.INVALID_ARGUMENT,
      "A GET has no payloadJson: use the path's query.",
    );
  }
  return new Request(`http://localhost${m[2]}`, {
    method: m[1],
    headers,
    ...(bodyless || !rpc.payloadJson ? {} : { body: rpc.payloadJson }),
  });
}

async function rpcResponse(res: Response): Promise<RpcResponse> {
  const type = res.headers.get("content-type") ?? "";
  if (res.body && !type.includes("json")) {
    // A file, a page or an event stream that would never end.
    await res.body.cancel();
    throw new RpcError(grpc.status.UNIMPLEMENTED, "This route does not answer JSON: use HTTP.");
  }
  const dataJson = await res.text();
  if (new TextEncoder().encode(dataJson).length > MAX_RESPONSE_BYTES) {
    throw new RpcError(
      grpc.status.RESOURCE_EXHAUSTED,
      "The answer is larger than 4 MiB: ask for less.",
    );
  }
  const out: RpcResponse = {
    success: res.ok,
    dataJson,
    error: "",
    errorCode: 0,
    httpStatus: res.status,
  };
  if (!res.ok) {
    let e: { code?: unknown; error?: unknown } | null = null;
    try {
      e = JSON.parse(dataJson);
    } catch { /* an error without a body */ }
    out.error = typeof e?.error === "string" ? e.error : `HTTP ${res.status}`;
    out.errorCode = typeof e?.code === "number" ? e.code : 0;
  }
  return out;
}

/** The service over the apps of this port. An app without HTTP routes (`null`) only answers `Ping`. */
export function federationService(
  apps: ReadonlyMap<string, AppHandler | null>,
): grpc.UntypedServiceImplementation {
  const call = async (c: grpc.ServerUnaryCall<RpcRequest, RpcResponse>): Promise<RpcResponse> => {
    const named = c.request.targetAppId ||
      String(c.metadata.get("x-parse-application-id")[0] ?? "");
    const handler = apps.get(named);
    if (handler === undefined) {
      throw new RpcError(grpc.status.NOT_FOUND, "Invalid or missing targetAppId.");
    }
    if (!handler) {
      throw new RpcError(
        grpc.status.FAILED_PRECONDITION,
        'This node has no routes: add "http" to its topology.',
      );
    }
    const req = httpRequest(c.request, c.metadata, named);
    const info = { remoteAddr: peerAddress(c.getPeer()), completed: Promise.resolve() };
    return await rpcResponse(await handler(req, info as Deno.ServeHandlerInfo));
  };
  return {
    Call: (
      c: grpc.ServerUnaryCall<RpcRequest, RpcResponse>,
      done: grpc.sendUnaryData<RpcResponse>,
    ) => {
      call(c).then((r) => done(null, r), (e) => {
        if (e instanceof RpcError) return done({ code: e.code, details: e.message });
        console.error("[gRPC] call failed:", e);
        done({ code: grpc.status.INTERNAL, details: "Internal server error." });
      });
    },
    Ping: (_c: unknown, done: grpc.sendUnaryData<{ alive: boolean; version: string }>) =>
      done(null, { alive: true, version: ZENITH_VERSION }),
  };
}
