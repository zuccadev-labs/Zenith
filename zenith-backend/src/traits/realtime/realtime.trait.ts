/**
 * Realtime/WebSocket layer: the LiveQuery server (`GET /livequery`, Parse LiveQuery protocol, see livequery.ts),
 * the channels and presence of its clients (channels.ts), and in-process pub/sub for other traits.
 *
 * `liveQuery.publish` delivers a write to this replica's sockets and hands it to the fan-out (fanout.ts), which
 * carries it to the other replicas; `liveQuery.useFanout` installs one (the boot does, from `liveQuery.fanout`).
 */
import { describeAnswers, object, results } from "../../core/openapi-body.ts";
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { sessionAuthenticator } from "../../core/ws.ts";
import { createLiveQueryServer, type LiveQueryOp } from "./livequery.ts";
import { type LiveQueryFanout, localFanout } from "./fanout.ts";
import { createChannelHub } from "./channels.ts";
import { fileRefs } from "../storage/storage.trait.ts";
import { errRes, jsonObject, jsonRes } from "../../core/trait-utils.ts";
import { ZenithErrors } from "../../core/errors.ts";
import { SUPERADMIN } from "../../security/permissions.ts";

/**
 * @barrits-trait ZenithRealtime
 * @barrits-summary ZenithRealtime
 * @barrits-provides realtime-routes, realtime, realtimeServer, liveQuery, realtimeChannels
 * @barrits-consumes db, schema
 * @barrits-tags uses:events, uses:tenantManager, uses:api-key-manager, uses:field-encryption
 * @barrits-state channels, subscribers
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const RealtimeTrait = createTraitDescriptor({
  name: "ZenithRealtime",
  provides: ["realtime-routes", "realtime", "realtimeServer", "liveQuery", "realtimeChannels"],
  consumes: ["db", "schema"],
  tags: ["uses:events", "uses:tenantManager", "uses:api-key-manager", "uses:field-encryption"],
  state: ["channels", "subscribers"],
  runtimes: ["deno"],
  summary:
    "Realtime/WebSocket layer: LiveQuery over WebSocket (Parse protocol, ACL and CLP on every event), channel pub/sub and presence.",
  create: (deps: Record<string, any>) => {
    const events = deps.traits["events"];
    const channels = createChannelHub();
    // Read at call time: barrits fills `traits` as the composition goes on.
    const server = createLiveQueryServer({
      channels,
      schema: { resolve: (c: string) => deps.traits["schema"].resolve(c) },
      // A session limited to a micro-app subscribes only to its app's classes (livequery.ts, classAllowed).
      authenticate: (token: string) =>
        sessionAuthenticator(deps.traits["authentication"], { appSessions: true })(token),
      // The multiTenant piece, when composed: customers' connections and objects (livequery.ts).
      tenants: () => {
        const t = deps.traits["tenantManager"];
        return typeof t?.getTenant === "function" && typeof t?.memberRole === "function" ? t : null;
      },
      // Keys of long-lived sockets are checked again with the sessions: a revoked one closes its socket.
      apiKeyActive: async (id: string) => {
        const m = deps.traits["api-key-manager"]?.();
        // Without a key manager no key could have opened the socket; nothing to recheck.
        return m && typeof m.isActive === "function" ? await m.isActive(id) : true;
      },
      // The operator watching a customer: `superadmin` in `_Role`, as the tenant gate resolves it.
      isOperator: async (userId: string) => {
        const resolve = deps.traits["authentication"]?.resolveUserRoles;
        if (typeof resolve !== "function") return false;
        const roles = await resolve(userId);
        return Array.isArray(roles) && roles.map(String).includes(SUPERADMIN);
      },
      signFiles: async (objects, caller, base) => {
        const storage = deps.traits["storage"];
        if (typeof storage?.signFileFields === "function") {
          await storage.signFileFields(objects, caller, { base });
        } else for (const f of fileRefs(objects)) delete f.url;
      },
      fileBase: (req: Request) => deps.traits["storage"]?.urlBase?.(req),
      // The fieldEncryption piece, when composed: ranges and patterns on sensitive fields answer 102.
      whereGuard: async (className: string, where: Record<string, unknown>) => {
        const fe = deps.traits["field-encryption"];
        if (typeof fe?.checkLiveQueryWhere === "function") {
          await fe.checkLiveQueryWhere(className, where);
        }
      },
    });

    let fanout: LiveQueryFanout = localFanout();
    const liveQuery = {
      ...server,
      /** This replica's sockets at once; the other replicas through the fan-out. A fan-out failure is logged. */
      publish: async (op: LiveQueryOp, className: string, object: any, original?: any) => {
        const remote = fanout.publish({ op, className, object, original }).catch((e: unknown) =>
          console.error("[ZenithRealtime] LiveQuery fan-out publish failed:", e)
        );
        await server.publish(op, className, object, original);
        await remote;
      },
      /** Replaces the fan-out (stopping the previous one) and starts receiving the other replicas' writes. */
      useFanout: async (next: LiveQueryFanout) => {
        await fanout.stop();
        fanout = next;
        await fanout.start((e) => server.publish(e.op, e.className, e.object, e.original));
      },
      fanoutKind: () => fanout.kind,
      /** Closes the sockets and stops the fan-out (shutdown). */
      close: async () => {
        server.closeAll();
        await channels.stop();
        await fanout.stop();
      },
    };

    // socket → channel → removes that channel's bus listener and close handler.
    const listeners = new Map<WebSocket, Map<string, () => void>>();

    const traitApi: any = {
      channels: new Map<string, Set<WebSocket>>(),
      subscribers: new Map<string, Set<{ socket: WebSocket; query: any }>>(),

      /**
       * Adds `socket` to `channel` and forwards the bus event `<channel>.changed` to it. Subscribing twice is a
       * no-op; the bus listener goes away with `unsubscribe` or when the socket closes, and so does an empty channel.
       */
      subscribe: (channel: string, socket: WebSocket) => {
        let subs = listeners.get(socket);
        if (subs?.has(channel)) return;
        if (!subs) listeners.set(socket, subs = new Map());
        if (!traitApi.channels.has(channel)) traitApi.channels.set(channel, new Set());
        traitApi.channels.get(channel)!.add(socket);
        const off = events?.on(`${channel}.changed`, (payload: any) => {
          if (socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify({ channel, payload }));
          }
        });
        const onClose = () => traitApi.unsubscribe(channel, socket);
        socket.addEventListener("close", onClose);
        subs.set(channel, () => {
          if (typeof off === "function") off();
          socket.removeEventListener("close", onClose);
        });
      },

      unsubscribe: (channel: string, socket: WebSocket) => {
        const set = traitApi.channels.get(channel);
        set?.delete(socket);
        if (set && set.size === 0) traitApi.channels.delete(channel);
        const subs = listeners.get(socket);
        subs?.get(channel)?.();
        subs?.delete(channel);
        if (subs && subs.size === 0) listeners.delete(socket);
      },

      /** Bus listeners held for channel sockets, for tests and metrics. */
      listenerCount: () => [...listeners.values()].reduce((n, m) => n + m.size, 0),

      /**
       * Sends to the sockets of `subscribe` (their number is returned) and, as the event `message`, to the clients in
       * that channel on every replica.
       */
      broadcast: (channel: string, payload: any) => {
        channels.broadcast(channel, "message", payload).catch((e) =>
          console.error("[ZenithRealtime] broadcast failed:", e)
        );
        const subs = traitApi.channels.get(channel);
        if (!subs) return 0;
        let sent = 0;
        for (const ws of subs) {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ channel, payload, timestamp: Date.now() }));
            sent++;
          }
        }
        return sent;
      },

      presence: (channel: string, userId: string, status: "online" | "offline") => {
        return traitApi.broadcast(`${channel}:presence`, { userId, status, timestamp: Date.now() });
      },
    };

    const tenantOption = (tenantId: unknown) => {
      if (tenantId === undefined || tenantId === null) return {};
      if (typeof tenantId !== "string" || !tenantId) {
        throw ZenithErrors.invalidRequest("tenantId must be a tenant id.");
      }
      return { tenantId };
    };

    const realtime_routes = [
      {
        method: "GET" as const,
        path: "/livequery",
        // Events leave without the redaction of JSON answers.
        readOnly: false,
        // The route is open so the socket can be upgraded; the protocol authenticates: `connect` and
        // `subscribe` carry the session, and nothing is sent without one (or the master key).
        access: "public",
        _openapi: {
          tag: "LiveQuery",
          summary: "WebSocket de LiveQuery",
          description:
            "Pasa a WebSocket y habla el protocolo Parse LiveQuery: connect, subscribe, update, unsubscribe; eventos create, enter, update, leave, delete. Cada evento se filtra por la CLP de la clase y la ACL del objeto para el suscriptor.",
          parameters: [{ name: "appId", in: "query", schema: { type: "string" } }],
          responses: {
            "101": { description: "Switching to WebSocket" },
            "426": { description: "Not a WebSocket upgrade" },
          },
        },
        handler: (req: Request, ctx: any) => Promise.resolve(server.handleUpgrade(req, ctx)),
      },
      {
        method: "POST" as const,
        path: "/zen/channels/broadcast",
        access: "master" as const,
        _openapi: {
          tag: "LiveQuery",
          summary: "Manda un mensaje a un canal",
          description:
            "Lo reciben los clientes que están en el canal, en todas las réplicas. No se guarda. Con `tenantId`, el canal es el de ese cliente.",
          requestBody: {
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    channel: { type: "string" },
                    event: { type: "string" },
                    payload: {},
                    tenantId: { type: "string" },
                  },
                  required: ["channel", "event"],
                },
              },
            },
          },
        },
        handler: async (req: Request) => {
          try {
            const { channel, event, payload, tenantId } = await jsonObject(req);
            await channels.broadcast(channel, event, payload, tenantOption(tenantId));
            return jsonRes({ sent: true });
          } catch (e) {
            return errRes(e);
          }
        },
      },
      {
        method: "GET" as const,
        path: "/zen/channels/members",
        readOnly: true,
        access: "master" as const,
        _openapi: {
          tag: "LiveQuery",
          summary: "Lista quién está en un canal",
          parameters: [
            { name: "channel", in: "query", required: true, schema: { type: "string" } },
            { name: "tenantId", in: "query", schema: { type: "string" } },
          ],
        },
        handler: async (req: Request) => {
          try {
            const q = new URL(req.url).searchParams;
            const results = await channels.members(
              q.get("channel") as string,
              tenantOption(q.get("tenantId") ?? undefined),
            );
            return jsonRes({ results });
          } catch (e) {
            return errRes(e);
          }
        },
      },
    ];

    describeAnswers(realtime_routes, {
      "POST /zen/channels/broadcast": object({ sent: "boolean!" }),
      "GET /zen/channels/members": results(object({
        clientId: "string!",
        userId: "string?!",
        joinedAt: "date!",
        state: "any Lo que el cliente dijo de sí mismo",
      })),
    });

    return {
      "realtime-routes": realtime_routes,
      "realtime": traitApi,
      "realtimeServer": traitApi,
      "liveQuery": liveQuery,
      // `closeConnections` runs at shutdown: the other replicas hear at once that this one's members left.
      "realtimeChannels": { ...channels, closeConnections: () => channels.stop() },
    };
  },
});
