/**
 * gRPC server with mTLS and SPKI pinning (ADR-002): the app's routes for other nodes and clients (federation.ts).
 */
import { asRequest } from "../../core/context.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { Buffer } from "node:buffer";
import { productionMode } from "../../core/pipeline.ts";
import type { AppHandler } from "./federation.ts";

/** Where the gRPC server listens (`grpc` in the configuration, with `"grpc"` in the topology). */
export interface GrpcConfig {
  /** Default 50051, the Helm chart's. */
  readonly port?: number;
  /** Default: every address with mTLS; only this machine without it (development). */
  readonly hostname?: string;
}

const DEFAULT_GRPC_PORT = 50051;
const STOP_MS = 5000;

/** Apps of one process with the same port share its server: `targetAppId` picks one. */
interface SharedServer {
  readonly server: import("@grpc/grpc-js").Server;
  readonly apps: Map<string, AppHandler | null>;
  readonly port: number;
  readonly secure: boolean;
}
const SERVERS = new Map<string, Promise<SharedServer>>();

/**
 * @barrits-trait ZenithgRPC
 * @barrits-summary ZenithgRPC
 * @barrits-provides grpc, grpc-server
 * @barrits-consumes telemetry
 * @barrits-tags uses:mtls
 * @barrits-state grpcServer, mtlsConfig
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const gRPCTrait = createTraitDescriptor({
  name: "ZenithgRPC",
  provides: ["grpc", "grpc-server"],
  consumes: ["telemetry"],
  tags: ["uses:mtls"],
  state: ["grpcServer", "mtlsConfig"],
  runtimes: ["deno"],
  summary:
    "gRPC server with mTLS and SPKI pinning (ADR-002): the app's routes, with the access of HTTP, for other nodes and clients.",
  // deno-lint-ignore no-explicit-any
  create: (deps: Record<string, any>) => {
    const mtls = deps.traits["mtls"];
    const telemetry = deps.traits["telemetry"];

    let listening: { key: string; appId: string } | undefined;
    const isDevMode = Deno.args.includes("--mode=development") ||
      Deno.env.get("ZENITH_MODE") === "development";

    const traitApi = {
      grpcServer: null as unknown,
      mtlsConfig: null as unknown,

      startServer: async (port: number, services: Record<string, unknown> = {}) => {
        const grpcModule = await asRequest(() => import("@grpc/grpc-js"));
        const server = new grpcModule.Server();

        for (const [, svc] of Object.entries(services)) {
          const typedSvc = svc as {
            definition: import("@grpc/grpc-js").ServiceDefinition;
            implementation: import("@grpc/grpc-js").UntypedServiceImplementation;
          };
          server.addService(typedSvc.definition, typedSvc.implementation);
        }

        if (mtls?.isConfigured?.()) {
          const mtlsCreds = await mtls.createServerCredentials();
          await new Promise<void>((resolve, reject) => {
            server.bindAsync(`0.0.0.0:${port}`, mtlsCreds, (err: Error | null, _p: number) => {
              if (err) reject(err);
              else {
                traitApi.grpcServer = server;
                resolve();
              }
            });
          });
          if (telemetry && typeof telemetry === "object" && "log" in telemetry) {
            (telemetry as { log: (msg: string) => void }).log(
              `[gRPC] mTLS server listening on :${port}`,
            );
          }
          return { port, secure: true };
        }

        if (isDevMode) {
          const insecureCreds = grpcModule.ServerCredentials.createInsecure();
          await new Promise<void>((resolve, reject) => {
            server.bindAsync(`0.0.0.0:${port}`, insecureCreds, (err: Error | null, _p: number) => {
              if (err) reject(err);
              else {
                traitApi.grpcServer = server;
                resolve();
              }
            });
          });
          console.warn(
            `[gRPC] ⚠️ Development mode: INSECURE gRPC server listening on :${port}. Do NOT use in production.`,
          );
          return { port, secure: false };
        }

        throw new Error(
          "[gRPC] mTLS is not configured, and outside development the server never listens without it (ADR-002). " +
            "Set ZENITH_TLS_CA_PATH, ZENITH_TLS_CERT_PATH, ZENITH_TLS_KEY_PATH and ZENITH_PEER_SPKI_PINS " +
            "(the boot loads them), or run with --mode=development.",
        );
      },

      /**
       * Serves the app's routes (`zenith.ZenithFederation`). `handler` is null on a node without HTTP routes. Throws
       * when the port is taken, and in production without mTLS.
       */
      listen: async (
        options: GrpcConfig & { appId: string; handler: AppHandler | null },
      ): Promise<{ port: number; secure: boolean }> => {
        const { appId, handler, port = DEFAULT_GRPC_PORT } = options;
        if (!Number.isInteger(port) || port < 0 || port > 65_535) {
          throw new Error("grpc.port must be a port number.");
        }
        const secure = mtls?.isConfigured?.() === true;
        if (!secure && productionMode()) {
          throw new Error(
            "[gRPC] mTLS is not configured: production never listens without it (ADR-002).",
          );
        }
        const address = `${options.hostname ?? (secure ? "0.0.0.0" : "127.0.0.1")}:${port}`;
        const start = async (): Promise<SharedServer> => {
          const grpc = await asRequest(() => import("@grpc/grpc-js"));
          const { federationDefinition, federationService } = await asRequest(() =>
            import("./federation.ts")
          );
          const apps = new Map<string, AppHandler | null>();
          const server = new grpc.Server();
          server.addService(federationDefinition, federationService(apps));
          const credentials = secure
            ? await mtls.createServerCredentials()
            : grpc.ServerCredentials.createInsecure();
          const bound = await new Promise<number>((resolve, reject) =>
            server.bindAsync(
              address,
              credentials,
              (e, p) =>
                e
                  ? reject(new Error(`[gRPC] cannot listen on ${address}: ${e.message}`))
                  : resolve(p),
            )
          );
          console.log(
            `[gRPC] listening on ${address.replace(/:0$/, `:${bound}`)}${
              secure ? " with mTLS" : " WITHOUT TLS (development)"
            }`,
          );
          return { server, apps, port: bound, secure };
        };
        // Port 0 asks for a free one: it is never shared.
        const key = port === 0 ? `${address}#${crypto.randomUUID()}` : address;
        let shared = SERVERS.get(key);
        if (!shared) {
          SERVERS.set(key, shared = start());
          shared.catch(() => SERVERS.delete(key));
        }
        const s = await shared;
        s.apps.set(appId, handler);
        listening = { key, appId };
        return { port: s.port, secure: s.secure };
      },

      /** Leaves the server; the last app closes it, once the calls in progress end or after five seconds. */
      closeConnections: async (): Promise<void> => {
        if (!listening) return;
        const { key, appId } = listening;
        listening = undefined;
        const s = await SERVERS.get(key);
        s?.apps.delete(appId);
        if (!s || s.apps.size > 0) return;
        SERVERS.delete(key);
        await new Promise<void>((done) => {
          const timer = setTimeout(() => {
            s.server.forceShutdown();
            done();
          }, STOP_MS - 500);
          s.server.tryShutdown(() => {
            clearTimeout(timer);
            done();
          });
        });
      },

      stopServer: async () => {
        if (traitApi.grpcServer) {
          (traitApi.grpcServer as { forceShutdown: () => void }).forceShutdown();
          traitApi.grpcServer = null;
        }
      },

      /**
       * Unary call to `/<serviceName>/<methodName>` with a generic grpc-js client. `zenith.ZenithFederation` speaks
       * protobuf; the messages of any other service travel as JSON, so its server must register the method with JSON
       * (de)serializers. `metadata` carries the headers of a `Call`.
       */
      callService: async (
        address: string,
        serviceName: string,
        methodName: string,
        request: unknown,
        metadata: Record<string, string> = {},
      ) => {
        const grpcModule = await asRequest(() => import("@grpc/grpc-js"));
        const { FEDERATION, federationDefinition } = await asRequest(() =>
          import("./federation.ts")
        );
        const method = serviceName === FEDERATION ? federationDefinition[methodName] : undefined;
        const md = new grpcModule.Metadata();
        for (const [k, v] of Object.entries(metadata)) md.set(k, v);
        const creds = mtls?.isConfigured?.()
          ? await mtls.createClientCredentials(address)
          : isDevMode
          ? grpcModule.credentials.createInsecure()
          : grpcModule.credentials.createSsl();
        const client = new grpcModule.Client(address, creds);
        try {
          return await new Promise((resolve, reject) => {
            client.makeUnaryRequest(
              `/${serviceName}/${methodName}`,
              method?.requestSerialize ?? ((value: unknown) => Buffer.from(JSON.stringify(value))),
              method?.responseDeserialize ??
                ((bytes: Buffer) => JSON.parse(bytes.toString("utf8"))),
              request,
              md,
              (err: Error | null, response?: unknown) => (err ? reject(err) : resolve(response)),
            );
          });
        } finally {
          client.close();
        }
      },
    };

    return {
      "grpc": traitApi,
      "grpc-server": traitApi,
    };
  },
});
