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
 * - The server answers `{type: "joined", participantId, participants, iceServers?}` and sends `{type: "peer_joined",
 *   participantId, username}` to the others, who then send their offers.
 * - `{type: "offer" | "answer" | "candidate", target, sdp | candidate}` is relayed only to `target`, in the same
 *   room, as `{type: "standard_signal" | "e2ee_signal", senderId, payload: {type, sdp, candidate, offer, username}}`
 *   (`e2ee_signal` when the sender joined with `e2eeMode: "strict_sframe"`). `offer` is a number the client gives its
 *   offer; the answer repeats it, so that nobody takes an answer to an offer that no longer stands.
 * - When a member leaves, the others get `{type: "peer_left", participantId}`. A user who joins again (another tab, a
 *   reconnection) replaces their previous socket.
 *
 * The room of a customer: with the `multiTenant` piece on, `join` may name one (`tenantId`; the client SDK sends the active
 * one). The caller has to be a member of it, and it active, or the join is refused; the same room id of two customers, or
 * of none, is a different room. `beforeWatch`, `beforePublish` and `onStreamEvent` get the `tenantId`.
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
 * Who may stay: every `recheckMs`, the session of each member and, in the room of a customer, their membership are looked
 * at again. Whoever has none any more is closed with 4001 (the session ended) or 4003 (not of the customer, or it is
 * suspended), and the others get `peer_left`. A check that fails takes nobody out. `{type: "session", sessionToken}` gives
 * the token that renews the member's; another user's is an error. A cookie session needs none: its token changes, the
 * session does not.
 *
 * With the `mediaSfu` piece on, the room has a media server (sfu.trait.ts) and there are no signals to relay:
 * - `joined` carries `transport: "sfu"` and `sfu: {provider, url, token, publish, moderate}`; the client sends its
 *   media there.
 * - `join` with `e2ee: true` says that the client encrypts its media with a key of the app, which never comes here. The
 *   room is then for those who do (`sfu.e2ee: true`): encrypted and clear do not mix. A room that needs it
 *   (`permissions.e2ee`, or `sfu.requireE2ee` in the configuration) refuses the others. `e2eeMode: "strict_sframe"`
 *   without it is refused: an SDK older than 0.11.0 asks for it and would send in clear.
 * - `beforeWatch` gets `transport: "sfu"` and `permissions: {publish: ["audio", "video"], moderate:
 *   false, e2ee: false}`, which it may change. `beforePublish` runs once, at the door, with `type: "media"`: if it throws, the
 *   member enters and only listens.
 * - A member who may moderate sends `{type: "remove" | "mute" | "close", id?, target?, kinds?, muted?, forSeconds?}`
 *   and gets `{type: "done", id}` or `{type: "error", id, code, error}`.
 * - With `sfu.recording`, `{type: "record", on?}` of a member who may moderate starts or stops recording the room; `done`
 *   carries `recording`, or null when there was none to stop. Everybody inside knows from the media server.
 * - `{type: "permissions", publish}` tells a member what they may send from now on. A socket closed with 4001, 4003 or
 *   4006 (session ended, taken out, room closed) is final.
 *
 * Rooms belong to one app. Who is in them is kept by a registry (room-registry.ts): in this process by default, or in
 * the app's MongoDB (`useRegistry`), and then members connected to different replicas meet in the same room.
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import type { IceServer } from "./ice-servers.ts";
import type { MediaParticipant } from "./sfu.trait.ts";
import type { MediaRecording } from "./recordings.ts";
import { RECHECK_SECONDS, type Stay, type TenantDoor, whyOut } from "./tenant-door.ts";
import type { SfuKind } from "./sfu-providers.ts";
import {
  localRoomRegistry,
  type MediaRoomRegistry,
  type RoomEntry,
  type RoomMessage,
} from "./room-registry.ts";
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
  /** How often the session and the customer of each member are looked at again. */
  recheckMs: number;
}

export const DEFAULT_MEDIA_ROOM_LIMITS: MediaRoomLimits = {
  ...DEFAULT_SOCKET_LIMITS,
  maxParticipantsPerRoom: 16,
  maxRooms: 1_000,
  joinTimeoutMs: 10_000,
  recheckMs: RECHECK_SECONDS * 1000,
};

/** Room ids: what fits in a URL path segment without escaping. */
export const ROOM_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SIGNALS = new Set(["offer", "answer", "candidate"]);
const MODERATION = new Set(["remove", "mute", "close", "record"]);

/** What a member may do in a room with a media server. Cloud Code's `beforeWatch` may change it. */
export interface MediaPermissions {
  /** `audio` (microphone) and `video` (camera and screen); empty, only listen. */
  publish: SfuKind[];
  /** Whether they may take others out, mute them and close the room. */
  moderate: boolean;
  /** Whether only those who encrypt end to end enter. */
  e2ee: boolean;
}

/** A member's place in the media server. */
export interface MediaServerSeat {
  provider: string;
  url: string;
  token: string;
  publish: SfuKind[];
  moderate: boolean;
  /** Whether the room is encrypted end to end: whoever is in it has said that they encrypt. */
  e2ee: boolean;
  /** Takes the token that renews theirs; false when it is not a session of the same user. */
  renew(sessionToken: string): Promise<boolean>;
  /** Takes them out. Calling it again does nothing. */
  end(): Promise<void>;
}

/** A room in the media server. Its methods throw `ZenithError`. */
export interface MediaServerRoom {
  /** The room's name in the registry: never one of a mesh room. */
  key: string;
  max: number;
  /** `MediaPermissions.e2ee` before `beforeWatch`. */
  requireE2ee: boolean;
  open(): Promise<void>;
  /** `e2ee`: whether they encrypt. */
  admit(
    who: MediaPermissions & { participantId: string; conn: string; username?: string },
  ): Promise<MediaServerSeat>;
  participants(): Promise<MediaParticipant[]>;
  remove(participantId: unknown, forSeconds?: number): Promise<{ removed: number }>;
  mute(participantId: unknown, kinds?: unknown, muted?: boolean): Promise<{ publish: SfuKind[] }>;
  close(): Promise<{ removed: number }>;
  /** Starts recording, for whoever this room was asked for, or stops. */
  record(on: boolean): Promise<{ recording: MediaRecording | null }>;
  recordings(): Promise<MediaRecording[]>;
}

/** Where a room's media goes instead of the mesh (the `mediaSfu` piece). */
export interface MediaServerTransport {
  enabled(): boolean;
  /** The room for this caller, once their customer is checked; throws `ZenithError` when it is not theirs. */
  room(
    ask: Omit<Stay, "tenantId"> & { roomId: string; tenantId?: unknown },
  ): Promise<{ room: MediaServerRoom; tenantId?: string }>;
}

export interface MediaRoomDeps {
  authenticate: (token: string) => Promise<SocketCaller | null>;
  /** The session behind a token, and whether it still stands: an answer that does not depend on the token of now. */
  sessions?: {
    ref(token: string): Promise<string | null>;
    stands(ref: string, userId: string): Promise<boolean>;
  };
  /** Throws when the database does not answer: then nobody is taken out for having no session. */
  probe?: () => Promise<unknown>;
  runTrigger?: typeof runRegistryTrigger;
  /** Who may enter the rooms of each customer. Without it, a `tenantId` in `join` means nothing. */
  tenants?: TenantDoor;
  limits?: Partial<MediaRoomLimits>;
  log?: (message: string, error?: unknown) => void;
}

interface Member extends Stay {
  participantId: string;
  conn: string;
  /** Its entry number; 0 while the registry has not answered. */
  seq: number;
  username?: string;
  e2ee: boolean;
  guard: ReturnType<typeof socketGuard>;
  /** With a media server. */
  seat?: MediaServerSeat;
  /** Leaves the room now, whether or not the client answers the close. */
  drop: () => void;
}

/** What this replica knows of a room in which it has members. */
interface Room {
  /** People it takes. */
  max: number;
  /** Members connected here. */
  local: Map<string, Member>;
  /** Connections waiting for the registry, with the signals that arrived for them meanwhile. */
  pending: Map<Member, Record<string, unknown>[]>;
  /** Everybody, here or elsewhere, by their latest entry. Those who left stay a while, to know a late message. */
  view: Map<string, RoomEntry & { goneAt?: number }>;
}

/** How long a departed member is remembered: longer than any message takes. */
const REMEMBER_MS = 60_000;

export interface MediaRoomServer {
  handleUpgrade(
    req: Request,
    ctx: ZenithRequestContext & Record<string, unknown>,
    roomId: string,
  ): Response;
  stats(): { rooms: number; participants: number };
  closeAll(): void;
  /** Replaces the registry; call it before any socket opens. */
  useRegistry(next: MediaRoomRegistry): Promise<void>;
  /** Sends the media of the rooms opened from now on through a media server (sfu.trait.ts). */
  useTransport(next: MediaServerTransport): void;
  /** Why a member may no longer be in; null while they may. Throws when it cannot be known now. */
  whyOut(member: Stay, tenants: TenantDoor): Promise<[code: number, why: string] | null>;
  /** Gives a member the token that renews theirs; false when it is not a session of the same user. */
  renew(member: Stay, sessionToken: string): Promise<boolean>;
  /** One round of checks of the peer-to-peer rooms, as the timer does (tests). */
  check(): Promise<void>;
  /** Closes a connection to a room, on whichever replica it is. */
  evict(room: string, conn: string, code: number, reason: string): Promise<void>;
  /** Sends a message to a member, on whichever replica they are. */
  tell(room: string, participantId: string, payload: Record<string, unknown>): Promise<void>;
  /** Gives these STUN and TURN servers to everyone who enters a room (ice-servers.ts). */
  useIceServers(of: (userId: string) => Promise<IceServer[]>): void;
  registryKind(): MediaRoomRegistry["kind"];
  /** Closes the sockets, waits for the rooms to know, and stops the registry. */
  stop(): Promise<void>;
  /** The engine's lifecycle (core/lifecycle.ts): the checks of who may stay; a shutdown calls `stop`. */
  startBackground(): void;
  stopBackground(): Promise<void>;
}

/** `permissions` for a trigger, which works on a copy that keeps the accessors: replacing it whole works too. */
const withPermissions = (request: Record<string, unknown>, permissions: MediaPermissions) =>
  Object.defineProperty(request, "permissions", {
    enumerable: true,
    get: () => permissions,
    // Something that is not a permission has to refuse the entry (checkPermissions), not leave the defaults.
    set: (v: MediaPermissions) => Object.assign(permissions, v ?? { publish: undefined }),
  });

/** What `beforeWatch` left: anything that is not exactly a permission refuses the entry. */
function checkPermissions(p: MediaPermissions): void {
  if (!Array.isArray(p.publish) || p.publish.some((k) => k !== "audio" && k !== "video")) {
    throw new Error('permissions.publish: a list with "audio", "video", both or none.');
  }
  if (typeof p.moderate !== "boolean") throw new Error("permissions.moderate: true or false.");
  if (typeof p.e2ee !== "boolean") throw new Error("permissions.e2ee: true or false.");
}

const seatOf = ({ provider, url, token, publish, moderate, e2ee }: MediaServerSeat) => ({
  provider,
  url,
  token,
  publish,
  moderate,
  e2ee,
});

const cleanName = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, 64) : undefined;

export function createMediaRoomServer(deps: MediaRoomDeps): MediaRoomServer {
  const limits: MediaRoomLimits = { ...DEFAULT_MEDIA_ROOM_LIMITS, ...deps.limits };
  const runTrigger = deps.runTrigger ?? runRegistryTrigger;
  const log = deps.log ?? ((m: string, e?: unknown) => console.error(`[MediaRoom] ${m}`, e ?? ""));
  const rooms = new Map<string, Room>();
  let registry: MediaRoomRegistry = localRoomRegistry();
  let transport: MediaServerTransport | undefined;
  let iceServersOf: ((userId: string) => Promise<IceServer[]>) | undefined;
  let renewing: ReturnType<typeof setInterval> | undefined;
  const inFlight = new Set<Promise<unknown>>();

  const refOf = (token: string | undefined) =>
    token && deps.sessions ? deps.sessions.ref(token) : Promise.resolve(null);
  const stay = {
    authenticate: deps.authenticate,
    ...(deps.sessions ? { sessionStands: deps.sessions.stands } : {}),
    tenants: deps.tenants,
    probe: deps.probe ?? (() => Promise.resolve()),
  };
  const renewSession = async (m: Stay, token: string) => {
    const same = (await deps.authenticate(token))?.user?.objectId;
    if (!same || same !== m.caller.user?.objectId) return false;
    const ref = await refOf(token);
    m.sessionToken = token;
    m.sessionRef = ref ?? undefined;
    return true;
  };

  /** In the order they entered: `view` is in the order the news arrived, which differs between replicas. */
  const live = (room: Room | undefined) =>
    room
      ? [...room.view.values()].filter((e) => e.goneAt === undefined).sort((x, y) => x.seq - y.seq)
      : [];
  const forgetIfEmpty = (roomId: string, room: Room) => {
    if (room.local.size === 0 && room.pending.size === 0 && rooms.get(roomId) === room) {
      rooms.delete(roomId);
    }
  };
  /** Work that outlives its socket: failures are logged, and `stop` waits for it. */
  const background = (what: string, work: Promise<unknown>) => {
    const p: Promise<unknown> = work.catch((e) => log(`${what} failed`, e)).finally(() =>
      inFlight.delete(p)
    );
    inFlight.add(p);
  };

  /** Somebody entered. Those who were there before are told, and will send their offers. */
  const entered = (room: Room, e: RoomEntry) => {
    const known = room.view.get(e.participantId);
    if (known && known.seq >= e.seq) return;
    const replaced = room.local.get(e.participantId);
    if (replaced && replaced.conn !== e.conn) {
      room.local.delete(e.participantId);
      replaced.guard.close(4002, "Joined from another connection.");
    }
    room.view.set(e.participantId, e);
    for (const m of room.local.values()) {
      if (m.participantId === e.participantId || m.seq >= e.seq) continue;
      m.guard.send({
        type: "peer_joined",
        participantId: e.participantId,
        username: e.username,
      });
    }
  };

  /** Somebody left with the entry `seq`: a later entry of theirs stays. */
  const exited = (room: Room, participantId: string, seq: number) => {
    const known = room.view.get(participantId);
    const now = Date.now();
    if (!known) {
      return void room.view.set(participantId, { participantId, conn: "", seq, goneAt: now });
    }
    if (known.goneAt !== undefined || known.seq > seq) return;
    known.goneAt = now;
    for (const m of room.local.values()) {
      if (m.participantId !== participantId) m.guard.send({ type: "peer_left", participantId });
    }
    for (const [id, e] of room.view) {
      if (e.goneAt !== undefined && now - e.goneAt > REMEMBER_MS) room.view.delete(id);
    }
  };

  const deliver = (room: Room, to: string, payload: Record<string, unknown>) => {
    room.local.get(to)?.guard.send(payload);
    for (const [m, waiting] of room.pending) if (m.participantId === to) waiting.push(payload);
  };

  const onRemote = (msg: RoomMessage) => {
    const room = rooms.get(msg.room);
    if (!room) return;
    if (msg.k === "joined") entered(room, msg.entry);
    else if (msg.k === "left") exited(room, msg.participantId, msg.seq);
    else if (msg.k === "evict") expel(room, msg.conn, msg.code, msg.reason);
    else deliver(room, msg.to, msg.payload);
  };

  const expel = (room: Room | undefined, conn: string, code: number, reason: string) => {
    const m = [...room?.local.values() ?? []].find((x) => x.conn === conn);
    if (!m) return false;
    m.guard.close(code, reason);
    m.drop();
    return true;
  };

  const enter = (roomId: string, m: Member, max: number) =>
    registry.join(roomId, {
      participantId: m.participantId,
      conn: m.conn,
      username: m.username,
    }, max);

  /** Those whose replica stopped renewing them. */
  const announceGone = async (roomId: string, room: Room, gone: RoomEntry[]) => {
    for (const e of gone) {
      exited(room, e.participantId, e.seq);
      await registry.publish({
        k: "left",
        room: roomId,
        participantId: e.participantId,
        seq: e.seq,
      });
    }
  };

  /** Renews this replica's members and corrects what a lost message left wrong. */
  const renew = async (roomId: string, room: Room) => {
    const state = await registry.renew!(roomId, [...room.local.values()].map((m) => m.conn));
    const seq = state?.seq ?? Infinity;
    if (state) {
      await announceGone(roomId, room, state.gone);
      for (const e of state.members) entered(room, e);
    }
    const present = new Set(state?.members.map((e) => e.conn));
    for (const e of live(room)) {
      const mine = room.local.get(e.participantId);
      if (present.has(e.conn) || e.seq > seq) continue;
      if (!mine || mine.conn !== e.conn) {
        exited(room, e.participantId, e.seq);
        continue;
      }
      // The lease of a member still connected here ran out (the database was away): it enters again.
      const again = await enter(roomId, mine, room.max);
      const entry = again?.members.find((x) => x.conn === mine.conn);
      if (!entry) mine.guard.close(1013, "The room is full.");
      else if (room.local.get(mine.participantId) !== mine) await registry.leave(roomId, mine.conn);
      else {
        mine.seq = entry.seq;
        entered(room, entry);
        await registry.publish({ k: "joined", room: roomId, entry });
      }
    }
  };

  /**
   * Takes out of the peer-to-peer rooms the members connected here whose session ended, or who are no longer of the
   * customer. Those of a media server are checked by its piece, which also takes them out of it.
   */
  let checking: Promise<void> | undefined;
  const check = () =>
    checking ??= (async () => {
      const here = [...rooms].flatMap(([key, room]) =>
        [...room.local.values()].filter((m) => !m.seat).map((m) => ({ key, m }))
      );
      for (let i = 0; i < here.length; i += 10) {
        await Promise.all(
          here.slice(i, i + 10).map(async ({ key, m }) => {
            try {
              const out = await whyOut(m, stay);
              if (out) expel(rooms.get(key), m.conn, ...out);
            } catch (e) {
              log("a member could not be checked; trying again", e);
            }
          }),
        );
      }
    })().finally(() => checking = undefined);
  let rechecking: ReturnType<typeof setInterval> | undefined;

  const refuse = (guard: Member["guard"], code: number, error: string, close: number) => {
    guard.send({ type: "error", code, error });
    guard.close(close, error.slice(0, 120));
  };

  const refuseWith = (guard: Member["guard"], e: unknown) => {
    if (!(e instanceof ZenithError)) log("joining a room failed", e);
    const known = e instanceof ZenithError ? e : new ZenithError(
      ZenithErrorCode.INTERNAL_SERVER_ERROR,
      "The room is not available now. Try again.",
      503,
    );
    refuse(guard, known.code, known.message, known.httpStatus >= 500 ? 1013 : 4003);
  };

  const hookCaller = (m: Member) => ({
    user: m.caller.user ?? undefined,
    master: m.caller.master,
    ...(m.tenantId ? { tenantId: m.tenantId } : {}),
  });

  /** `onStreamEvent`: observes after the fact; it never holds the socket and what it throws is only logged. */
  const notify = (
    event: "join" | "leave" | "publish",
    roomId: string,
    key: string,
    member: Member,
    extra: Record<string, unknown> = {},
  ) => {
    const request = {
      event,
      roomId,
      participantId: member.participantId,
      participants: live(rooms.get(key)).length,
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
    /** The room's name in the registry; a customer's, or with a media server, is another. */
    let key = roomId;
    let server: MediaServerRoom | undefined;
    let joining = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const leave = () => {
      if (!me) return;
      const room = rooms.get(key);
      // Only if this socket is still the member's: a replaced socket leaves nothing behind.
      const left = me;
      me = undefined;
      const wasHere = room?.local.get(left.participantId) === left;
      if (room && wasHere) {
        room.local.delete(left.participantId);
        exited(room, left.participantId, left.seq);
        forgetIfEmpty(key, room);
        notify("leave", roomId, key, left);
      }
      background("leaving a room", withdraw(left));
    };

    /** Takes the connection out of the registry and tells the other replicas. */
    const withdraw = async (m: Member) => {
      if (m.seat) background("taking a member out of the media server", m.seat.end());
      if (await registry.leave(key, m.conn)) {
        await registry.publish({
          k: "left",
          room: key,
          participantId: m.participantId,
          seq: m.seq,
        });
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
      const sessionToken = token || ctx.sessionToken;
      const session: Pick<Stay, "sessionToken" | "sessionRef"> = { sessionToken };
      try {
        session.sessionRef = await refOf(sessionToken) ?? undefined;
      } catch (e) {
        return refuseWith(guard, e);
      }
      let tenantId: string | undefined;
      const permissions: MediaPermissions = {
        publish: ["audio", "video"],
        moderate: false,
        e2ee: false,
      };
      const encrypts = msg.e2ee === true;
      if (transport?.enabled()) {
        if (msg.e2eeMode === "strict_sframe" && !encrypts) {
          return refuse(
            guard,
            ZenithErrorCode.MEDIA_UNAUTHORIZED,
            "This room encrypts end to end with a key of the app: give it to the SDK (0.11.0 or later) in e2ee.",
            4003,
          );
        }
        try {
          ({ room: server, tenantId } = await transport.room({
            roomId,
            tenantId: msg.tenantId ?? ctx.tenantId,
            caller,
            ...session,
          }));
        } catch (e) {
          return refuseWith(guard, e);
        }
        key = server.key;
        permissions.e2ee = server.requireE2ee;
      } else if (deps.tenants?.enabled()) {
        try {
          tenantId = await deps.tenants.check(msg.tenantId ?? ctx.tenantId, caller);
        } catch (e) {
          return refuseWith(guard, e);
        }
        // Neither a room id nor a media server's name has this shape.
        if (tenantId) key = `mesh:${tenantId}/${roomId}`;
      }
      const hook = {
        user: caller.user ?? undefined,
        master: caller.master,
        ...(tenantId ? { tenantId } : {}),
      };
      try {
        const request = { roomId, ...hook, ...(server ? { transport: "sfu" } : {}) };
        await runTrigger(
          "beforeWatch",
          "MediaStream",
          server ? withPermissions(request, permissions) : request,
        );
        if (server) checkPermissions(permissions);
      } catch (e) {
        return refuse(
          guard,
          ZenithErrorCode.MEDIA_UNAUTHORIZED,
          (e as Error)?.message ?? "Refused.",
          4003,
        );
      }
      if (permissions.e2ee && !encrypts) {
        return refuse(
          guard,
          ZenithErrorCode.MEDIA_UNAUTHORIZED,
          "This room needs end-to-end encryption: give the SDK the key in e2ee.",
          4003,
        );
      }
      if (socket.readyState !== WebSocket.OPEN) return;
      const participantId = caller.user?.objectId ?? `master-${crypto.randomUUID()}`;
      if (server) {
        if (permissions.publish.length) {
          await runTrigger("beforePublish", "MediaStream", {
            roomId,
            participantId,
            target: "*",
            type: "media",
            sdp: undefined,
            ...hook,
          }).catch(() => {
            permissions.publish = [];
          });
        }
        // Before entering: with the media server away nobody is told of somebody who cannot be heard.
        try {
          await server.open();
        } catch (e) {
          return refuseWith(guard, e);
        }
        if (socket.readyState !== WebSocket.OPEN) return;
      }
      let room = rooms.get(key);
      if (!room) {
        if (rooms.size >= limits.maxRooms) {
          return refuse(
            guard,
            ZenithErrorCode.STREAM_QUOTA_EXCEEDED,
            "Too many media rooms.",
            1013,
          );
        }
        room = {
          max: server?.max ?? limits.maxParticipantsPerRoom,
          local: new Map(),
          pending: new Map(),
          view: new Map(),
        };
        rooms.set(key, room);
      }
      const member: Member = {
        participantId,
        conn: crypto.randomUUID(),
        seq: 0,
        username: cleanName(msg.username),
        e2ee: msg.e2eeMode === "strict_sframe",
        guard,
        caller,
        ...session,
        tenantId,
        drop: leave,
      };
      const iceServers = await iceServersOf?.(participantId);
      const waiting: Record<string, unknown>[] = [];
      room.pending.set(member, waiting);
      let state: Awaited<ReturnType<typeof enter>>;
      try {
        state = await enter(key, member, room.max);
      } catch (e) {
        log("joining a room failed", e);
        room.pending.delete(member);
        forgetIfEmpty(key, room);
        return refuse(
          guard,
          ZenithErrorCode.INTERNAL_SERVER_ERROR,
          "The room is not available now. Try again.",
          1013,
        );
      }
      const mine = state?.members.find((e) => e.conn === member.conn);
      if (mine && server) {
        try {
          member.seat = await server.admit({
            ...permissions,
            e2ee: encrypts,
            participantId,
            conn: member.conn,
            username: member.username,
          });
        } catch (e) {
          room.pending.delete(member);
          forgetIfEmpty(key, room);
          await withdraw(member);
          return refuseWith(guard, e);
        }
      }
      room.pending.delete(member);
      if (!state || !mine) {
        forgetIfEmpty(key, room);
        return refuse(guard, ZenithErrorCode.STREAM_QUOTA_EXCEEDED, "The room is full.", 1013);
      }
      member.seq = mine.seq;
      for (const e of state.members) if (e !== mine) entered(room, e);
      const newer = (room.view.get(participantId)?.seq ?? 0) > mine.seq;
      if (newer || socket.readyState !== WebSocket.OPEN) {
        // Replaced, or gone, while the registry answered.
        forgetIfEmpty(key, room);
        if (newer) guard.close(4002, "Joined from another connection.");
        return await withdraw(member);
      }
      entered(room, mine);
      room.local.set(participantId, member);
      me = member;
      const others = live(room).filter((e) => e.participantId !== participantId);
      const show = (e: RoomEntry) => ({ participantId: e.participantId, username: e.username });
      guard.send({
        type: "joined",
        participantId,
        participants: others.filter((e) => e.seq < mine.seq).map(show),
        ...(iceServers && !member.seat ? { iceServers } : {}),
        ...(member.seat ? { transport: "sfu", sfu: seatOf(member.seat) } : {}),
      });
      for (const e of others) {
        if (e.seq > mine.seq) guard.send({ type: "peer_joined", ...show(e) });
      }
      for (const payload of waiting) guard.send(payload);
      notify("join", roomId, key, member);
      await registry.publish({ k: "joined", room: key, entry: mine });
      await announceGone(key, room, state.gone);
    };

    const unknownTarget = () =>
      guard.send({
        type: "error",
        code: ZenithErrorCode.OBJECT_NOT_FOUND,
        error: "Unknown target.",
      });
    /** The other member a signal is for, here or on another replica. */
    const targetOf = (msg: Record<string, unknown>): string | undefined => {
      const known = typeof msg.target === "string"
        ? rooms.get(key)?.view.get(msg.target)
        : undefined;
      return me && known && known.goneAt === undefined && known.participantId !== me.participantId
        ? known.participantId
        : undefined;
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
          target,
          type: msg.type,
          // What the trigger sets lands here: it works on a copy that keeps the accessors.
          get sdp() {
            return sdp;
          },
          set sdp(v: unknown) {
            sdp = v;
          },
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
        // The trigger ran asynchronously: the sender or the target may have left meanwhile.
        if (me !== sender) return;
        target = targetOf(msg);
        if (!target) return unknownTarget();
      }
      const payload = {
        type: me.e2ee ? "e2ee_signal" : "standard_signal",
        senderId: me.participantId,
        payload: {
          type: msg.type,
          ...(sdp !== undefined ? { sdp } : {}),
          ...(msg.candidate !== undefined ? { candidate: msg.candidate } : {}),
          ...(Number.isSafeInteger(msg.offer) ? { offer: msg.offer } : {}),
          ...(me.username ? { username: me.username } : {}),
        },
      };
      const sender = me;
      const room = rooms.get(key)!;
      if (room.local.has(target)) deliver(room, target, payload);
      else await registry.publish({ k: "signal", room: key, to: target, payload });
      if (publishes) notify("publish", roomId, key, sender, { target, type: msg.type });
    };

    /** What a member who may moderate asks. */
    const moderate = async (msg: Record<string, unknown>) => {
      const id = typeof msg.id === "string" || typeof msg.id === "number" ? { id: msg.id } : {};
      try {
        if (!me?.seat?.moderate || !server) {
          throw new ZenithError(
            ZenithErrorCode.MEDIA_UNAUTHORIZED,
            "You do not moderate this room.",
          );
        }
        // Answered first: closing the room also closes this socket.
        if (msg.type === "close") {
          guard.send({ type: "done", ...id });
          return void await server.close();
        }
        const result = msg.type === "remove"
          ? await server.remove(msg.target, msg.forSeconds as number | undefined)
          : msg.type === "record"
          ? await server.record(msg.on !== false)
          : await server.mute(msg.target, msg.kinds, msg.muted !== false);
        guard.send({ type: "done", ...id, ...result });
      } catch (e) {
        const known = e instanceof ZenithError;
        if (!known) log("moderating a room failed", e);
        guard.send({
          type: "error",
          ...id,
          code: known ? e.code : ZenithErrorCode.INTERNAL_SERVER_ERROR,
          error: known ? e.message : "It could not be done. Try again.",
        });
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
      if (typeof msg.type === "string") {
        if (SIGNALS.has(msg.type) && !server) return await relay(msg);
        if (MODERATION.has(msg.type) && server) return await moderate(msg);
        if (msg.type === "session") {
          const token = msg.sessionToken;
          if (
            typeof token === "string" &&
            await (me.seat ? me.seat.renew(token) : renewSession(me, token))
          ) return;
          return void guard.send({
            type: "error",
            code: ZenithErrorCode.INVALID_SESSION_TOKEN,
            error: "Invalid session token.",
          });
        }
      }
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

  const closeAll = () => {
    for (const r of rooms.values()) {
      for (const m of [...r.local.values(), ...r.pending.keys()]) m.guard.close(1001, "Shutdown.");
    }
  };

  const stop = async () => {
    clearInterval(renewing);
    clearInterval(rechecking);
    rechecking = undefined;
    closeAll();
    // A closed socket tells the registry when its close event runs; a moment is enough, and the lease covers the rest.
    const deadline = Date.now() + 2_000;
    while ((rooms.size > 0 || inFlight.size > 0) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    await registry.stop();
  };

  return {
    handleUpgrade,
    stats: () => ({
      rooms: rooms.size,
      participants: [...rooms.values()].reduce((n, r) => n + r.local.size, 0),
    }),
    closeAll,
    registryKind: () => registry.kind,
    useTransport: (next) => {
      transport = next;
    },
    whyOut: (m, tenants) => whyOut(m, { ...stay, tenants }),
    renew: renewSession,
    check,
    evict: async (key, conn, code, reason) => {
      if (expel(rooms.get(key), conn, code, reason)) return;
      await registry.publish({ k: "evict", room: key, conn, code, reason });
    },
    tell: async (key, to, payload) => {
      const room = rooms.get(key);
      if (room?.local.has(to)) deliver(room, to, payload);
      else await registry.publish({ k: "signal", room: key, to, payload });
    },
    useIceServers: (of) => {
      iceServersOf = of;
    },
    useRegistry: async (next) => {
      clearInterval(renewing);
      await registry.stop();
      registry = next;
      await registry.start(onRemote);
      if (!registry.renew) return;
      renewing = setInterval(() => {
        for (const [id, room] of rooms) background("renewing a room", renew(id, room));
      }, registry.renewEveryMs);
    },
    stop,
    startBackground: () => {
      if (rechecking !== undefined) return;
      rechecking = setInterval(() => void check(), limits.recheckMs);
      Deno.unrefTimer(rechecking as unknown as number);
    },
    stopBackground: stop,
  };
}
