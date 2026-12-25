/**
 * Realtime/WebSocket layer: the LiveQuery server (`GET /livequery`, Parse LiveQuery protocol, see livequery.ts),
 * plus in-process channel pub/sub and presence for other traits.
 *
 * `liveQuery.publish` delivers a write to this replica's sockets and hands it to the fan-out (fanout.ts), which
 * carries it to the other replicas; `liveQuery.useFanout` installs one (the boot does, from `liveQuery.fanout`).
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { sessionAuthenticator } from "../../core/ws.ts";
import { createLiveQueryServer, type LiveQueryOp } from "./livequery.ts";
import { type LiveQueryFanout, localFanout } from "./fanout.ts";
import { SUPERADMIN } from "../../security/permissions.ts";

/**
 * @barrits-trait ZenithRealtime
 * @barrits-summary ZenithRealtime
 * @barrits-provides realtime-routes, realtime, realtimeServer, liveQuery
 * @barrits-consumes db, schema
 * @barrits-tags uses:events, uses:tenantManager, uses:api-key-manager, uses:field-encryption
 * @barrits-state channels, subscribers
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const RealtimeTrait = createTraitDescriptor({
  name: "ZenithRealtime",
  provides: ["realtime-routes", "realtime", "realtimeServer", "liveQuery"],
  consumes: ["db", "schema"],
  tags: ["uses:events", "uses:tenantManager", "uses:api-key-manager", "uses:field-encryption"],
  state: ["channels", "subscribers"],
  runtimes: ["deno"],
  summary:
    "Realtime/WebSocket layer: LiveQuery over WebSocket (Parse protocol, ACL and CLP on every event), channel pub/sub and presence.",
  create: (deps: Record<string, any>) => {
    const events = deps.traits["events"];
    // Read at call time: barrits fills `traits` as the composition goes on.
    const server = createLiveQueryServer({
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

      broadcast: (channel: string, payload: any) => {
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
    ];

    return {
      "realtime-routes": realtime_routes,
      "realtime": traitApi,
      "realtimeServer": traitApi,
      "liveQuery": liveQuery,
    };
  },
});
