// deno-lint-ignore-file no-unused-vars
/**
 * Media streaming (HLS/DASH), live ingest endpoint, transcoding queue, bandwidth adaptation. Parse Server-compatible media file handling.
 * Also the signaling of the client SDK's media room (`GET /media/:roomId`, WebSocket; see media-room.ts).
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { sessionAuthenticator } from "../../core/ws.ts";
import { createMediaRoomServer } from "./media-room.ts";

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
    "Media streaming (HLS/DASH), live ingest endpoint, transcoding queue, bandwidth adaptation. Parse Server-compatible media file handling.",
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

      stopStream: async (channelId: string) => {
        traitApi.activeStreams.delete(channelId);
        const streams = await db.find("_MediaStream", { channelId });
        for (const s of streams) await db.delete("_MediaStream", { objectId: s.objectId });
        return { stopped: true };
      },

      joinStream: async (channelId: string, userId: string) => {
        const stream = traitApi.activeStreams.get(channelId);
        if (!stream) throw new Error("stream not active");
        stream.viewers++;
        return { channelId, manifestUrl: stream.manifestUrl, token: crypto.randomUUID() };
      },

      generateManifest: (channelId: string): string => {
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
          summary: "Media room signaling (WebSocket)",
          description:
            "Upgrade to a WebSocket: join with a user session, then offers, answers and ICE candidates are relayed only to their target in the same room. peer_joined and peer_left announce the members.",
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
          summary: "Start a live media stream",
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
          summary: "Stop a live media stream",
          parameters: [{
            name: "channelId",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
        },
        handler: async (req: Request) => {
          const channelId = new URL(req.url).pathname.split("/")[2];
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
          summary: "Get HLS manifest for a stream",
          parameters: [{
            name: "channelId",
            in: "path",
            required: true,
            schema: { type: "string" },
          }],
        },
        handler: async (req: Request) => {
          const channelId = new URL(req.url).pathname.split("/")[2];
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
