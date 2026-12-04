// deno-lint-ignore-file no-unused-vars
/**
 * Media rooms and live streams: the signalling of the client SDK's media room (`GET /media/:roomId`,
 * WebSocket; see media-room.ts) and the bookkeeping of HLS streams (`/streams/:channelId/start`, `stop` and
 * `manifest.m3u8`). There is no WHIP/WHEP ingest: media travels peer to peer between the room members.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { sessionAuthenticator } from "../../core/ws.ts";
import { createMediaRoomServer } from "./media-room.ts";
import { ZenithErrors } from "../../core/errors.ts";

/**
 * @barrits-trait ZenithMediaStream
 * @barrits-summary ZenithMediaStream
 * @barrits-provides mediastream-routes, mediastream, streaming, mediaRooms
 * @barrits-consumes db, storage
 * @barrits-state activeStreams
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const MediaStreamTrait = createTraitDescriptor({
  name: "ZenithMediaStream",
  provides: ["mediastream-routes", "mediastream", "streaming", "mediaRooms"],
  consumes: ["db", "storage"],
  state: ["activeStreams"],
  runtimes: ["deno"],
  summary:
    "Media room signalling over WebSocket (/media/:roomId) and HLS stream bookkeeping (/streams/:channelId/start, stop and manifest.m3u8).",
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const storage = deps.traits["storage"];
    const mediaRooms = createMediaRoomServer({
      authenticate: (token: string) => sessionAuthenticator(deps.traits["authentication"])(token),
    });

    const traitApi: any = {
      activeStreams: new Map<string, { channelId: string; startedAt: number; viewers: number }>(),

      startStream: async (
        channelId: string,
        options: { quality?: string; protocol?: "hls" | "dash" } = {},
      ) => {
        const stream = {
          channelId,
          quality: options.quality || "1080p",
          protocol: options.protocol || "hls",
          startedAt: Date.now(),
          viewers: 0,
          manifestUrl: `/streams/${channelId}/manifest.m3u8`,
        };
        traitApi.activeStreams.set(channelId, stream);
        await db.create("_MediaStream", stream);
        return stream;
      },

      /** Throws 350 (`STREAM_NOT_FOUND`, 404) when the channel has no active stream in this process. */
      stopStream: async (channelId: string) => {
        if (!traitApi.activeStreams.has(channelId)) throw ZenithErrors.streamNotFound(channelId);
        traitApi.activeStreams.delete(channelId);
        const streams = await db.find("_MediaStream", { channelId });
        for (const s of streams) await db.delete("_MediaStream", { objectId: s.objectId });
        return { stopped: true };
      },

      joinStream: async (channelId: string, userId: string) => {
        const stream = traitApi.activeStreams.get(channelId);
        if (!stream) throw ZenithErrors.streamNotFound(channelId);
        stream.viewers++;
        return { channelId, manifestUrl: stream.manifestUrl, token: crypto.randomUUID() };
      },

      /** Throws 350 (`STREAM_NOT_FOUND`, 404) when the channel has no active stream in this process. */
      generateManifest: (channelId: string): string => {
        if (!traitApi.activeStreams.has(channelId)) throw ZenithErrors.streamNotFound(channelId);
        return `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:10
#EXT-X-MEDIA-SEQUENCE:0
#EXTINF:10.0,
https://cdn.zenith.example/streams/${channelId}/segment-0.ts
#EXTINF:10.0,
https://cdn.zenith.example/streams/${channelId}/segment-1.ts
#EXT-X-ENDLIST`;
      },
    };

    const mediastream_routes = [
      {
        method: "GET" as const,
        path: "/media/:roomId",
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
      {
        method: "POST" as const,
        path: "/streams/:channelId/start",
        _openapi: {
          summary: "Inicia un stream en directo",
          parameters: [{
            name: "channelId",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
        },
        handler: async (req: Request) => {
          const channelId = new URL(req.url).pathname.split("/")[2];
          const body = await req.json().catch(() => ({}));
          const stream = await traitApi.startStream(channelId, body);
          return new Response(JSON.stringify(stream), {
            status: 201,
            headers: { "content-type": "application/json" },
          });
        },
      },
      {
        method: "POST" as const,
        path: "/streams/:channelId/stop",
        _openapi: {
          summary: "Detiene un stream en directo",
          parameters: [{
            name: "channelId",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
          responses: {
            "200": { description: "Stream stopped" },
            "404": { description: "No active stream on this channel (code 350)" },
          },
        },
        handler: async (req: Request) => {
          const channelId = new URL(req.url).pathname.split("/")[2];
          if (!traitApi.activeStreams.has(channelId)) {
            return ZenithErrors.streamNotFound(channelId).toResponse();
          }
          const result = await traitApi.stopStream(channelId);
          return new Response(JSON.stringify(result), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
      {
        method: "GET" as const,
        path: "/streams/:channelId/manifest.m3u8",
        _openapi: {
          summary: "Lee el manifiesto HLS de un stream",
          parameters: [{
            name: "channelId",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
          responses: {
            "200": { description: "HLS manifest" },
            "404": { description: "No active stream on this channel (code 350)" },
          },
        },
        handler: async (req: Request) => {
          const channelId = new URL(req.url).pathname.split("/")[2];
          if (!traitApi.activeStreams.has(channelId)) {
            return ZenithErrors.streamNotFound(channelId).toResponse();
          }
          return new Response(traitApi.generateManifest(channelId), {
            status: 200,
            headers: { "content-type": "application/vnd.apple.mpegurl" },
          });
        },
      },
    ];

    return {
      "mediastream-routes": mediastream_routes,
      "mediastream": traitApi,
      "mediaRooms": mediaRooms,
      "streaming": traitApi,
    };
  },
});
