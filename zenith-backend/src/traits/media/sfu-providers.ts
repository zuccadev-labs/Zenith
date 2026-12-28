/**
 * @module @zenith/traits/media/sfu-providers
 *
 * The media server (SFU) of the `mediaSfu` piece: LiveKit, or an object of the project's own that implements
 * {@link SfuProvider}. Zenith decides who enters which room; a provider only turns that decision into the server's
 * own terms: a token, a removal, a permission.
 *
 * The signing key stays in the provider. No method returns it and no error or log line carries it.
 */
import {
  hmac,
  sha256,
  sha256Hex,
  timingSafeEqual,
  timingSafeEqualString,
  toBase64,
  toBase64Url,
} from "../../core/crypto.ts";
import { type OutboundPolicy, outboundRequest } from "../../security/outbound-http.ts";
import type { S3Upload } from "../../adapters/storage/s3-content.ts";

/** What a member may send. `video` is the camera and the shared screen; `audio`, the microphone and its sound. */
export type SfuKind = "audio" | "video";

/** Who enters which room, and what they may send. Everybody inside receives. */
export interface SfuGrant {
  /** The room's name in the media server, as Zenith gives it. */
  readonly room: string;
  /** The member's name in the media server: one per connection, never used again. */
  readonly identity: string;
  /** What the others see. */
  readonly name?: string;
  readonly publish: readonly SfuKind[];
  /** Seconds the token can be used to enter. */
  readonly ttlSeconds: number;
}

/** Something the media server tells, already verified. Times are Unix seconds. */
export interface SfuEvent {
  /** Unique per event: a repeated one is ignored. */
  readonly id: string;
  /** `recording`: something changed in a recording of the room. */
  readonly type: "joined" | "left" | "closed" | "recording" | "other";
  readonly room: string;
  /** This life of the room: a room opened again has another. */
  readonly roomSid: string;
  readonly at: number;
  readonly identity?: string;
  /** This stay of the member: a reconnection has another. */
  readonly sid?: string;
  readonly joinedAt?: number;
}

/** Why the media server did not do what was asked. Its text can reach a client. */
export class SfuError extends Error {
  override name = "SfuError";
  constructor(
    message: string,
    /** `unavailable`: no answer. `rejected`: it answered no (a wrong key, usually). */
    readonly kind: "unavailable" | "rejected" = "unavailable",
  ) {
    super(message);
  }
}

/** A recording, as the media server tells it. */
export interface SfuRecording {
  readonly id: string;
  /** `saving`: over, and still being written; `done`: its file is in the bucket. */
  readonly state: "starting" | "recording" | "saving" | "done" | "failed";
  /** Where in the bucket. */
  readonly path: string;
  readonly seconds?: number;
  readonly error?: string;
}

/** What records the rooms of a media server. */
export interface SfuRecorder {
  /** Records everybody in one MP4, written in `to`: with its credentials, which are not to be logged or kept. */
  start(room: string, to: S3Upload): Promise<SfuRecording>;
  /** Already over is fine. */
  stop(id: string): Promise<void>;
  /** The recordings of a room, over or not. */
  list(room: string): Promise<SfuRecording[]>;
}

/** A media server that receives each member's media once and forwards it. */
export interface SfuProvider {
  /** The client SDK's transport: `livekit`. */
  readonly name: string;
  /** Which server and account, without the secret: two providers with the same `id` see the same rooms. */
  readonly id: string;
  /** Where browsers connect. */
  readonly url: string;
  /** Makes sure the room exists, which also proves that the server answers and takes our key. */
  open(room: string, maxParticipants: number): Promise<void>;
  /** The token of one member. */
  token(grant: SfuGrant): Promise<string>;
  /** Takes a member out. Already gone is fine. */
  remove(room: string, identity: string): Promise<void>;
  /** Changes what a member inside may send, at once: what they no longer may, stops. Not inside is fine. */
  allow(room: string, identity: string, publish: readonly SfuKind[]): Promise<void>;
  /** Ends the room for everybody. Already ended is fine. */
  close(room: string): Promise<void>;
  /** The names of those inside. */
  identities(room: string): Promise<string[]>;
  /** The event of a webhook delivery, or null when its signature does not hold. */
  webhook(rawBody: Uint8Array, headers: Headers): Promise<SfuEvent | null>;
  /** Without it, its rooms are not recorded. */
  readonly recorder?: SfuRecorder;
}

/** Where a LiveKit server is. The secret is given apart. */
export interface LiveKitEndpoint {
  readonly type: "livekit";
  /** Where browsers connect: `wss://livekit.example.com`. */
  readonly url: string;
  /** Where Zenith calls its API, when it is not `url` (an internal address): `https://…`. */
  readonly apiUrl?: string;
  readonly apiKey: string;
}

/** What a provider is built with. */
export interface SfuProviderDeps {
  /** Which addresses Zenith may call (`webhookOutboundPolicy`). */
  readonly policy?: OutboundPolicy;
  /** Lets browsers be sent to `ws:` addresses: development only. */
  readonly allowInsecure?: boolean;
  readonly now?: () => number;
}

const TIMEOUT_MS = 5_000;
/** LiveKit looks for a free recorder for some 20 s before saying that there is none. */
const RECORDER_TIMEOUT_MS = 30_000;
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
/** What LiveKit itself asks of a secret. */
export const MIN_SECRET = 32;
/** Longer than a token can be used to enter, so the room is still there when its first member arrives. */
const EMPTY_SECONDS = 120;
const DEPARTURE_SECONDS = 20;
const WEBHOOK_LEEWAY = 60;

const SOURCES: Record<SfuKind, readonly string[]> = {
  audio: ["microphone", "screen_share_audio"],
  video: ["camera", "screen_share"],
};
const RECORDING_STATES: Record<string, SfuRecording["state"]> = {
  EGRESS_STARTING: "starting",
  EGRESS_ACTIVE: "recording",
  EGRESS_ENDING: "saving",
  EGRESS_COMPLETE: "done",
  // Its own limit of time or size: the file is good up to there.
  EGRESS_LIMIT_REACHED: "done",
};
const sourcesOf = (publish: readonly SfuKind[]) => publish.flatMap((k) => SOURCES[k]);

const text = new TextEncoder();
type Json = Record<string, unknown>;
const segment = (o: unknown) => toBase64Url(text.encode(JSON.stringify(o)));
const parse = (s: string): Json | null => {
  try {
    const v = JSON.parse(s);
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
};

/** Checks an endpoint's fields; throws an `Error` that says what is wrong. */
export function checkLiveKit(c: LiveKitEndpoint, secret: string, allowInsecure = false): void {
  const address = (name: string, v: unknown, schemes: string[]) => {
    const u = typeof v === "string" && URL.canParse(v) ? new URL(v) : null;
    if (!u || !schemes.includes(u.protocol) || u.username || u.password || u.search || u.hash) {
      throw new Error(`${name}: an address such as ${schemes[0]}//livekit.example.com.`);
    }
  };
  address("url", c.url, allowInsecure ? ["wss:", "ws:"] : ["wss:"]);
  if (c.apiUrl !== undefined) address("apiUrl", c.apiUrl, ["https:", "http:"]);
  if (typeof c.apiKey !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(c.apiKey)) {
    throw new Error("apiKey: the name of the key, as LiveKit's configuration has it.");
  }
  if (typeof secret !== "string" || secret.length < MIN_SECRET || secret.length > 512) {
    throw new Error(`The API secret must have ${MIN_SECRET} characters or more.`);
  }
}

/**
 * LiveKit (https://docs.livekit.io), self-hosted or hired: HS256 tokens, the RoomService API and signed webhooks. It
 * needs no LiveKit library: the three are HTTP and JSON.
 */
export async function liveKit(
  c: LiveKitEndpoint,
  secret: string,
  deps: SfuProviderDeps = {},
): Promise<SfuProvider> {
  checkLiveKit(c, secret, deps.allowInsecure);
  const now = () => Math.floor((deps.now?.() ?? Date.now()) / 1000);
  const base = (c.apiUrl ?? c.url.replace(/^ws/, "http")).replace(/\/+$/, "");
  const key = text.encode(secret);

  const sign = async (claims: Json, ttl: number) => {
    const body = `${segment({ alg: "HS256", typ: "JWT" })}.${
      segment({ iss: c.apiKey, nbf: now() - 10, exp: now() + ttl, ...claims })
    }`;
    return `${body}.${toBase64Url(await hmac("sha256", key, body))}`;
  };

  /** Calls the room API, or the recorder's; null when what was named is not there. */
  const call = async (
    method: string,
    video: Json,
    body: Json,
    service: "RoomService" | "Egress" = "RoomService",
  ): Promise<Json | null> => {
    let answer;
    try {
      answer = await outboundRequest(`${base}/twirp/livekit.${service}/${method}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${await sign({ video }, 60)}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      }, {
        ...deps.policy,
        timeoutMs: service === "Egress" ? RECORDER_TIMEOUT_MS : TIMEOUT_MS,
        maxResponseBytes: MAX_ANSWER_BYTES,
      });
    } catch (e) {
      console.warn(`[media-sfu] the media server could not be reached: ${(e as Error)?.name}`);
      throw new SfuError("The media server is not available. Try again in a moment.");
    }
    const json = parse(new TextDecoder().decode(answer.body));
    if (answer.status === 200 && json) return json;
    if (answer.status === 404 && json?.code === "not_found") return null;
    // Stopping a recording that is over.
    if (method === "StopEgress" && json?.code === "failed_precondition") return null;
    console.warn(`[media-sfu] the media server answered HTTP ${answer.status} to ${method}`);
    throw answer.status === 401 || answer.status === 403
      ? new SfuError("The media server does not take this server's key.", "rejected")
      : service === "Egress"
      ? new SfuError("The recorder is not available: LiveKit records with its Egress service.")
      : new SfuError("The media server is not available. Try again in a moment.");
  };

  const recording = (e: Json): SfuRecording => {
    const file = (Array.isArray(e.file_results) ? e.file_results[0] : undefined) as
      | Json
      | undefined;
    const ns = Number(file?.duration);
    return {
      id: String(e.egress_id ?? ""),
      state: RECORDING_STATES[String(e.status)] ?? "failed",
      path: String(file?.filename ?? ""),
      ...(ns > 0 ? { seconds: Math.round(ns / 1e9) } : {}),
      ...(e.error ? { error: `The recorder failed: ${String(e.error).slice(0, 300)}` } : {}),
    };
  };
  const roomRecord = { roomRecord: true };
  const recorder: SfuRecorder = {
    async start(room, to) {
      const made = await call("StartRoomCompositeEgress", roomRecord, {
        room_name: room,
        file_outputs: [{
          file_type: "MP4",
          filepath: to.path,
          disable_manifest: true,
          s3: {
            access_key: to.accessKeyId,
            secret: to.secretAccessKey,
            ...(to.sessionToken ? { session_token: to.sessionToken } : {}),
            region: to.region,
            ...(to.endpoint ? { endpoint: to.endpoint } : {}),
            bucket: to.bucket,
            force_path_style: to.forcePathStyle,
          },
        }],
      }, "Egress");
      if (!made) throw new SfuError("The room is not open in the media server.", "rejected");
      return recording(made);
    },
    async stop(id) {
      await call("StopEgress", roomRecord, { egress_id: id }, "Egress");
    },
    async list(room) {
      const r = await call("ListEgress", roomRecord, { room_name: room }, "Egress");
      return (Array.isArray(r?.items) ? r.items as Json[] : []).map(recording);
    },
  };

  return {
    recorder,
    name: "livekit",
    id: (await sha256Hex(`livekit\0${base}\0${c.apiKey}`)).slice(0, 16),
    url: c.url,
    async open(room, maxParticipants) {
      const made = await call("CreateRoom", { roomCreate: true }, {
        name: room,
        empty_timeout: EMPTY_SECONDS,
        departure_timeout: DEPARTURE_SECONDS,
        // Zenith holds the limit. Here a little more, for those who come back before their old connection goes.
        max_participants: maxParticipants + 10,
      });
      if (made?.name !== room) {
        throw new SfuError("The media server is not available. Try again in a moment.");
      }
    },
    token: (g) =>
      sign({
        sub: g.identity,
        ...(g.name ? { name: g.name } : {}),
        video: {
          room: g.room,
          roomJoin: true,
          canSubscribe: true,
          canPublish: g.publish.length > 0,
          ...(g.publish.length ? { canPublishSources: sourcesOf(g.publish) } : {}),
          // LiveKit gives what a token does not mention.
          canPublishData: false,
          canUpdateOwnMetadata: false,
        },
      }, g.ttlSeconds),
    async remove(room, identity) {
      await call("RemoveParticipant", { roomAdmin: true, room }, { room, identity });
    },
    async allow(room, identity, publish) {
      await call("UpdateParticipant", { roomAdmin: true, room }, {
        room,
        identity,
        permission: {
          can_subscribe: true,
          can_publish: publish.length > 0,
          can_publish_sources: sourcesOf(publish).map((s) => s.toUpperCase()),
          can_publish_data: false,
          can_update_metadata: false,
        },
      });
    },
    async close(room) {
      await call("DeleteRoom", { roomCreate: true }, { room });
    },
    async identities(room) {
      const r = await call("ListParticipants", { roomAdmin: true, room }, { room });
      const list = Array.isArray(r?.participants) ? r.participants as Json[] : [];
      return list.map((p) => String(p.identity ?? ""));
    },
    async webhook(rawBody, headers) {
      // `Authorization` carries a JWT signed with our secret whose `sha256` is that of the body.
      const token = (headers.get("authorization") ?? "").replace(/^Bearer /, "");
      const parts = token.split(".");
      if (parts.length !== 3 || token.length > 4096) return null;
      const expected = toBase64Url(await hmac("sha256", key, `${parts[0]}.${parts[1]}`));
      if (!(await timingSafeEqualString(expected, parts[2]))) return null;
      const part = (i: number) => {
        try {
          return parse(atob(parts[i].replaceAll("-", "+").replaceAll("_", "/")));
        } catch {
          return null;
        }
      };
      const claims = part(1);
      if (part(0)?.alg !== "HS256" || !claims || claims.iss !== c.apiKey) return null;
      const t = now();
      if (typeof claims.exp !== "number" || claims.exp + WEBHOOK_LEEWAY < t) return null;
      if (typeof claims.nbf === "number" && claims.nbf - WEBHOOK_LEEWAY > t) return null;
      // A member's token is signed with the same key, and says nothing of a body.
      if (typeof claims.sha256 !== "string") return null;
      const digest = text.encode(toBase64(await sha256(rawBody)));
      if (!timingSafeEqual(digest, text.encode(claims.sha256))) return null;

      const e = parse(new TextDecoder().decode(rawBody));
      const room = e?.room as Json | undefined;
      const who = e?.participant as Json | undefined;
      if (!e || typeof e.id !== "string" || !e.id || e.id.length > 200) return null;
      const type = ({
        participant_joined: "joined",
        participant_left: "left",
        room_finished: "closed",
      } as const)[String(e.event)] ??
        (/^egress_(started|updated|ended)$/.test(String(e.event)) ? "recording" : "other");
      return {
        id: e.id,
        type,
        room: String(room?.name ?? (e.egressInfo as Json | undefined)?.roomName ?? ""),
        roomSid: String(room?.sid ?? ""),
        at: Number(e.createdAt) || t,
        ...(who
          ? {
            identity: String(who.identity ?? ""),
            sid: String(who.sid ?? ""),
            joinedAt: Number(who.joinedAt) || undefined,
          }
          : {}),
      };
    },
  };
}
