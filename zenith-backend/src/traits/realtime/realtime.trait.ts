/**
 * Realtime/WebSocket layer: the LiveQuery server (`GET /livequery`, Parse LiveQuery protocol, see livequery.ts),
 * plus in-process channel pub/sub and presence for other traits.
 *
 * @barrits-trait
 * @barrits-summary ZenithRealtime
 * @barrits-provides realtime-routes, realtime, realtimeServer, liveQuery
 * @barrits-consumes db, schema
 * @barrits-tags uses:events
 * @barrits-state channels, subscribers
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { sessionAuthenticator } from "../../core/ws.ts";
import { createLiveQueryServer } from "./livequery.ts";

export const RealtimeTrait = createTraitDescriptor({
  name: "ZenithRealtime",
  provides: ["realtime-routes", "realtime", "realtimeServer", "liveQuery"],
  consumes: ["db", "schema"],
  tags: ["uses:events"],
  state: ["channels", "subscribers"],
  runtimes: ["deno"],
  summary:
    "Realtime/WebSocket layer: LiveQuery over WebSocket (Parse protocol, ACL and CLP on every event), channel pub/sub and presence.",
  create: (deps: Record<string, any>) => {
    const events = deps.traits["events"];
    // Read at call time: barrits fills `traits` as the composition goes on.
    const liveQuery = createLiveQueryServer({
      schema: { resolve: (c: string) => deps.traits["schema"].resolve(c) },
      authenticate: (token: string) => sessionAuthenticator(deps.traits["authentication"])(token),
    });

    const traitApi: any = {
      channels: new Map<string, Set<WebSocket>>(),
      subscribers: new Map<string, Set<{ socket: WebSocket; query: any }>>(),

      subscribe: (channel: string, socket: WebSocket) => {
        if (!traitApi.channels.has(channel)) traitApi.channels.set(channel, new Set());
        traitApi.channels.get(channel)!.add(socket);
        socket.addEventListener("close", () => {
          traitApi.channels.get(channel)?.delete(socket);
        });
        if (events) {
          events.on(`${channel}.changed`, (payload: any) => {
            if (socket.readyState === WebSocket.OPEN) {
              socket.send(JSON.stringify({ channel, payload }));
            }
          });
        }
      },

      unsubscribe: (channel: string, socket: WebSocket) => {
        traitApi.channels.get(channel)?.delete(socket);
      },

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
        // The route is open so the socket can be upgraded; the protocol authenticates: `connect` and
        // `subscribe` carry the session, and nothing is sent without one (or the master key).
        access: "public",
        _openapi: {
          tag: "LiveQuery",
          summary: "LiveQuery WebSocket (Parse LiveQuery protocol)",
          description:
            "Upgrade to a WebSocket and speak the Parse LiveQuery protocol: connect, subscribe, update, unsubscribe; events create, enter, update, leave, delete. Each event is filtered by the class CLP and the object ACL of the subscriber.",
          parameters: [{ name: "appId", in: "query", schema: { type: "string" } }],
          responses: {
            "101": { description: "Switching to WebSocket" },
            "426": { description: "Not a WebSocket upgrade" },
          },
        },
        handler: (req: Request, ctx: any) => Promise.resolve(liveQuery.handleUpgrade(req, ctx)),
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
