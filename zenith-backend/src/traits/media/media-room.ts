/**
 * @module @zenith/traits/media/media-room
 *
 * The signaling server of the client SDK's media room (`ZenithMediaRoom`, `useZenithMedia`): a WebSocket at
 * `GET /media/:roomId` that relays WebRTC offers, answers and ICE candidates between the members of a room. The
 * media itself goes peer to peer (a mesh); the server never sees it.
 *
 * Protocol, as sdk/Typescript/src/media/media.ts speaks it:
 * - The client sends `{type: "join", sessionToken?, username?, e2eeMode?}` first. The session can also come in the
 *   URL (`?sessionToken=`) or the session header; the master key only through the headers. Without a valid session
 *   the socket is closed: the participant id is the user's objectId, never something the client picks.
 * - The server answers `{type: "joined", participantId, participants}` and sends `{type: "peer_joined",
 *   participantId, username}` to the others, who then send their offers.
 * - `{type: "offer" | "answer" | "candidate", target, sdp | candidate}` is relayed only to `target`, in the same
 *   room, as `{type: "standard_signal" | "e2ee_signal", senderId, payload: {type, sdp, candidate, username}}`
 *   (`e2ee_signal` when the sender joined with `e2eeMode: "strict_sframe"`).
 * - When a member leaves, the others get `{type: "peer_left", participantId}`. A user who joins again (another tab, a
 *   reconnection) replaces their previous socket.
 *
 * Who may join which room: any signed-in user of the app, unless Cloud Code says otherwise with
 * `Zen.Cloud.beforeWatch` (key `MediaStream`, request `{roomId, user, master}`): if it throws, the join is refused.
 *
 * What a member publishes: every `offer` and `answer` describes the media its sender sends to the target, so
 * `Zen.Cloud.beforePublish` (key `MediaStream`, request `{roomId, participantId, target, type, sdp, user, master}`)
 * runs before relaying each one. If it throws, the signal is dropped and the sender gets `{type: "error", code: 355}`
 * (its socket stays open); if it replaces `request.sdp`, the target receives that one. ICE candidates are relayed
 * without it.
 *
 * `Zen.Cloud.onStreamEvent` (key `MediaStream`) is told, after the fact, of `join`, `leave` and `publish` (an offer or
 * answer relayed), with `{event, roomId, participantId, participants, target?, type?, user, master}`. It only
 * observes: it does not hold the socket, and what it throws is only logged.
 *
 * Rooms live in this process and in this app: with several replicas, two members only meet on the same replica.
 */
import { ZenithErrorCode } from "../../core/errors.ts";
import { runRegistryTrigger } from "../cloud/registry-triggers.ts";
import {
  callerOfContext,
  DEFAULT_SOCKET_LIMITS,
  isUpgrade,
  jsonResponse,
  type SocketCaller,
  socketGuard,
  type SocketLimits,
  upgradeSource,
} from "../../core/ws.ts";
import type { ZenithRequestContext } from "../../core/types.ts";

export interface MediaRoomLimits extends SocketLimits {
  /** Members of one room. Every member connects to every other one, so a mesh beyond a few dozen does not hold. */
  maxParticipantsPerRoom: number;
  maxRooms: number;
  /** Time to send `join` after the socket opens. */
  joinTimeoutMs: number;
}

export const DEFAULT_MEDIA_ROOM_LIMITS: MediaRoomLimits = {
  ...DEFAULT_SOCKET_LIMITS,
  maxParticipantsPerRoom: 16,
  maxRooms: 1_000,
  joinTimeoutMs: 10_000,
};

/** Room ids: what fits in a URL path segment without escaping. */
export const ROOM_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SIGNALS = new Set(["offer", "answer", "candidate"]);

export interface MediaRoomDeps {
  authenticate: (token: string) => Promise<SocketCaller | null>;
  runTrigger?: typeof runRegistryTrigger;
  limits?: Partial<MediaRoomLimits>;
  log?: (message: string, error?: unknown) => void;
}

interface Member {
  participantId: string;
  username?: string;
  e2ee: boolean;
  guard: ReturnType<typeof socketGuard>;
  caller: SocketCaller;
}

export interface MediaRoomServer {
  handleUpgrade(
    req: Request,
    ctx: ZenithRequestContext & Record<string, unknown>,
    roomId: string,
  ): Response;
  stats(): { rooms: number; participants: number };
  closeAll(): void;
}

const cleanName = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, 64) : undefined;

export function createMediaRoomServer(deps: MediaRoomDeps): MediaRoomServer {
  const limits: MediaRoomLimits = { ...DEFAULT_MEDIA_ROOM_LIMITS, ...deps.limits };
  const runTrigger = deps.runTrigger ?? runRegistryTrigger;
  const log = deps.log ?? ((m: string, e?: unknown) => console.error(`[MediaRoom] ${m}`, e ?? ""));
  const rooms = new Map<string, Map<string, Member>>();

  const refuse = (guard: Member["guard"], code: number, error: string, close: number) => {
    guard.send({ type: "error", code, error });
    guard.close(close, error.slice(0, 120));
  };

  const hookCaller = (m: Member) => ({ user: m.caller.user ?? undefined, master: m.caller.master });

  /** `onStreamEvent`: observes after the fact; it never holds the socket and what it throws is only logged. */
  const notify = (
    event: "join" | "leave" | "publish",
    roomId: string,
    member: Member,
    extra: Record<string, unknown> = {},
  ) => {
    const request = {
      event,
      roomId,
      participantId: member.participantId,
      participants: rooms.get(roomId)?.size ?? 0,
      ...hookCaller(member),
      ...extra,
    };
    try {
      void runTrigger("onStreamEvent", "MediaStream", request).catch((e) =>
        log(`onStreamEvent (${event}) failed`, e)
      );
    } catch (e) {
      log(`onStreamEvent (${event}) failed`, e);
    }
  };

  const handleUpgrade = (
    req: Request,
    ctx: ZenithRequestContext & Record<string, unknown>,
    roomId: string,
  ) => {
    if (!isUpgrade(req)) {
      return jsonResponse(426, ZenithErrorCode.INVALID_JSON, "Expected a WebSocket upgrade.");
    }
    if (!ROOM_ID.test(roomId)) {
      return jsonResponse(400, ZenithErrorCode.INVALID_JSON, "Invalid room id.");
    }
    if (!rooms.has(roomId) && rooms.size >= limits.maxRooms) {
      return jsonResponse(503, ZenithErrorCode.STREAM_QUOTA_EXCEEDED, "Too many media rooms.");
    }
    const urlToken = new URL(req.url).searchParams.get("sessionToken") ?? undefined;
    const headerCaller = callerOfContext(ctx);
    const { socket, response } = Deno.upgradeWebSocket(upgradeSource(req), {
      idleTimeout: limits.idleTimeoutSeconds,
    });
    const guard = socketGuard(socket, limits);
    let me: Member | undefined;
    let joining = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const leave = () => {
      if (!me) return;
      const room = rooms.get(roomId);
      // Only if this socket is still the member's: a replaced socket leaves nothing behind.
      const left = me;
      me = undefined;
      if (room?.get(left.participantId) === left) {
        room.delete(left.participantId);
        for (const other of room.values()) {
          other.guard.send({ type: "peer_left", participantId: left.participantId });
        }
        if (room.size === 0) rooms.delete(roomId);
        notify("leave", roomId, left);
      }
    };

    const join = async (msg: Record<string, unknown>) => {
      joining = true;
      const token = (typeof msg.sessionToken === "string" && msg.sessionToken) || urlToken;
      let caller: SocketCaller = headerCaller;
      if (token) {
        const c = await deps.authenticate(token).catch(() => null);
        if (c) caller = headerCaller.master ? { ...c, master: true } : c;
        else if (!headerCaller.master) {
          return refuse(
            guard,
            ZenithErrorCode.INVALID_SESSION_TOKEN,
            "Invalid session token.",
            4001,
          );
        }
      }
      if (!caller.user && !caller.master) {
        return refuse(
          guard,
          ZenithErrorCode.MEDIA_UNAUTHORIZED,
          "A user session is required.",
          4001,
        );
      }
      try {
        await runTrigger("beforeWatch", "MediaStream", {
          roomId,
          user: caller.user ?? undefined,
          master: caller.master,
        });
      } catch (e) {
        return refuse(
          guard,
          ZenithErrorCode.MEDIA_UNAUTHORIZED,
          (e as Error)?.message ?? "Refused.",
          4003,
        );
      }
      if (socket.readyState !== WebSocket.OPEN) return;
      const participantId = caller.user?.objectId ?? `master-${crypto.randomUUID()}`;
      let room = rooms.get(roomId);
      if (!room) {
        if (rooms.size >= limits.maxRooms) {
          return refuse(
            guard,
            ZenithErrorCode.STREAM_QUOTA_EXCEEDED,
            "Too many media rooms.",
            1013,
          );
        }
        room = new Map();
        rooms.set(roomId, room);
      }
      const previous = room.get(participantId);
      if (!previous && room.size >= limits.maxParticipantsPerRoom) {
        if (room.size === 0) rooms.delete(roomId);
        return refuse(guard, ZenithErrorCode.STREAM_QUOTA_EXCEEDED, "The room is full.", 1013);
      }
      me = {
        participantId,
        username: cleanName(msg.username),
        e2ee: msg.e2eeMode === "strict_sframe",
        guard,
        caller,
      };
      room.set(participantId, me);
      if (previous) previous.guard.close(4002, "Joined from another connection.");
      guard.send({
        type: "joined",
        participantId,
        participants: [...room.values()]
          .filter((m) => m !== me)
          .map((m) => ({ participantId: m.participantId, username: m.username })),
      });
      for (const other of room.values()) {
        if (other === me) continue;
        other.guard.send({ type: "peer_joined", participantId, username: me.username });
      }
      notify("join", roomId, me);
    };

    const unknownTarget = () =>
      guard.send({
        type: "error",
        code: ZenithErrorCode.OBJECT_NOT_FOUND,
        error: "Unknown target.",
      });
    const targetOf = (msg: Record<string, unknown>) => {
      const target = typeof msg.target === "string"
        ? rooms.get(roomId)?.get(msg.target)
        : undefined;
      return me && target && target !== me ? target : undefined;
    };

    const relay = async (msg: Record<string, unknown>) => {
      let target = targetOf(msg);
      if (!me || !target) return unknownTarget();
      let sdp = msg.sdp;
      const publishes = msg.type === "offer" || msg.type === "answer";
      if (publishes) {
        const sender = me;
        const request = {
          roomId,
          participantId: sender.participantId,
          target: target.participantId,
          type: msg.type,
          sdp,
          ...hookCaller(sender),
        };
        try {
          await runTrigger("beforePublish", "MediaStream", request);
        } catch (e) {
          return guard.send({
            type: "error",
            code: ZenithErrorCode.MEDIA_UNAUTHORIZED,
            error: (e as Error)?.message ?? "Refused by beforePublish.",
          });
        }
        sdp = request.sdp;
        // The trigger ran asynchronously: the sender or the target may have left meanwhile.
        if (me !== sender) return;
        target = targetOf(msg);
        if (!target) return unknownTarget();
      }
      target.guard.send({
        type: me.e2ee ? "e2ee_signal" : "standard_signal",
        senderId: me.participantId,
        payload: {
          type: msg.type,
          ...(sdp !== undefined ? { sdp } : {}),
          ...(msg.candidate !== undefined ? { candidate: msg.candidate } : {}),
          ...(me.username ? { username: me.username } : {}),
        },
      });
      if (publishes) {
        notify("publish", roomId, me, { target: target.participantId, type: msg.type });
      }
    };

    const onMessage = async (data: unknown) => {
      const text = guard.accept(data);
      if (text === null) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(text);
        if (!msg || typeof msg !== "object" || Array.isArray(msg)) throw new Error();
      } catch {
        return guard.send({
          type: "error",
          code: ZenithErrorCode.INVALID_JSON,
          error: "Messages are JSON objects.",
        });
      }
      if (msg.type === "join") {
        if (joining) {
          return guard.send({
            type: "error",
            code: ZenithErrorCode.INVALID_JSON,
            error: "Already joined.",
          });
        }
        return await join(msg);
      }
      if (!me) {
        return refuse(guard, ZenithErrorCode.MEDIA_UNAUTHORIZED, "Send join first.", 4001);
      }
      if (typeof msg.type === "string" && SIGNALS.has(msg.type)) return await relay(msg);
      guard.send({
        type: "error",
        code: ZenithErrorCode.INVALID_JSON,
        error: `Unknown type ${JSON.stringify(msg.type)}.`,
      });
    };

    let queue: Promise<unknown> = Promise.resolve();
    socket.onopen = () => {
      timer = setTimeout(() => {
        if (!me) guard.close(4000, "join not received.");
      }, limits.joinTimeoutMs);
    };
    socket.onmessage = (e) => {
      queue = queue.then(() => onMessage(e.data)).catch((err) => log("message failed", err));
    };
    socket.onclose = () => {
      clearTimeout(timer);
      leave();
    };
    socket.onerror = () => {/* onclose follows */};
    return response;
  };

  return {
    handleUpgrade,
    stats: () => ({
      rooms: rooms.size,
      participants: [...rooms.values()].reduce((n, r) => n + r.size, 0),
    }),
    closeAll: () => {
      for (const r of rooms.values()) for (const m of r.values()) m.guard.close(1001, "Shutdown.");
    },
  };
}
