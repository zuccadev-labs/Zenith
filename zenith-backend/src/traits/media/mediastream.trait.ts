/**
 * Media rooms: the signalling of the client SDK's media room (`GET /media/:roomId`, WebSocket; see media-room.ts).
 * Media travels peer to peer between the room members: the server neither receives nor stores it.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { sessionAuthenticator } from "../../core/ws.ts";
import { createMediaRoomServer } from "./media-room.ts";
import { tenantDoor } from "./tenant-door.ts";

/**
 * @barrits-trait ZenithMediaStream
 * @barrits-summary ZenithMediaStream
 * @barrits-provides mediastream-routes, mediastream, mediaRooms
 * @barrits-tags uses:tenantManager
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const MediaStreamTrait = createTraitDescriptor({
  name: "ZenithMediaStream",
  provides: ["mediastream-routes", "mediastream", "mediaRooms"],
  runtimes: ["deno"],
  summary: "Media room signalling over WebSocket (/media/:roomId).",
  create: (deps: Record<string, any>) => {
    const mediaRooms = createMediaRoomServer({
      authenticate: (token: string) => sessionAuthenticator(deps.traits["authentication"])(token),
      sessions: {
        ref: async (token) => await deps.traits["authentication"]?.sessionRef?.(token) ?? null,
        stands: async (ref, userId) =>
          await deps.traits["authentication"].sessionStands(ref, userId),
      },
      probe: async () => await deps.traits["db"]?.find?.("_Session", {}, { limit: 1 }),
      tenants: tenantDoor(() => deps.traits["tenantManager"]),
    });

    const mediastream_routes = [
      {
        method: "GET" as const,
        path: "/media/:roomId",
        // Entering a room is taking part in it.
        readOnly: false,
        // Open so the socket can be upgraded; the room asks for a session in `join` (see media-room.ts).
        access: "public",
        _openapi: {
          tag: "Media",
          summary: "Señalización de una sala de medios (WebSocket)",
          description:
            "Pasa a WebSocket: se entra con una sesión de usuario y luego las ofertas, respuestas y candidatos ICE se reenvían solo a su destinatario en la misma sala. peer_joined y peer_left anuncian a los miembros.",
          parameters: [
            { name: "roomId", in: "path", required: true, schema: { type: "string" } },
            { name: "appId", in: "query", schema: { type: "string" } },
          ],
          responses: {
            "101": { description: "Switching to WebSocket" },
            "400": { description: "Invalid room id" },
            "426": { description: "Not a WebSocket upgrade" },
          },
        },
        handler: (req: Request, ctx: any) =>
          Promise.resolve(mediaRooms.handleUpgrade(req, ctx, String(ctx.params?.roomId ?? ""))),
      },
    ];

    return {
      "mediastream-routes": mediastream_routes,
      "mediastream": mediaRooms,
      "mediaRooms": mediaRooms,
    };
  },
});
