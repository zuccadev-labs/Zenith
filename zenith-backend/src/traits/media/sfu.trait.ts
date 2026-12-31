/**
 * Large calls (`features.mediaSfu`, off by default): the rooms of `GET /media/:roomId` go through a media server (SFU)
 * that the customer runs or hires, which receives each person's media once and forwards it. Without the piece, rooms
 * stay a mesh (media-room.ts).
 *
 * Zenith keeps deciding who enters, with the room's own rules (session, `beforeWatch`, customer, limit), and the
 * media server obeys:
 *
 * - **A token per connection.** Once inside, a member gets a token for that room, that name and what they may send,
 *   which opens the door for one minute. The key that signs it never leaves this process.
 * - **`_MediaSession`** has one row per connection. The media server's own copy of the token outlives ours (LiveKit
 *   renews it for those inside, and self-hosted it cannot revoke one), so the row is what counts: whoever appears in
 *   the media server without a live row is taken out, by the webhook at once and by a sweep every `recheckSeconds`.
 * - **Leaving Zenith is leaving the media server:** a closed socket, an ended session, a membership that ended, a
 *   suspended customer, a removal or a closed room end the row and take the member out. When the media server does not
 *   answer, the row stays open and any replica tries again.
 * - **`_MediaRule`** keeps who was removed and until when, and who is muted, so entering again does not undo it.
 * - **End-to-end encryption** happens in the clients, with a key that never comes here. This side keeps apart those who
 *   say that they encrypt and those who do not, and can require it (`sfu.requireE2ee`, `permissions.e2ee`).
 * - **Rooms of different customers never meet:** the room's name in the media server is an HMAC of app, customer and
 *   room under a secret of this database, and a token names exactly one room. Two Zeniths can share a media server.
 * - **Recordings** (`sfu.recording`, recordings.ts) are made by the media server's recorder in the project's bucket,
 *   only when somebody who moderates the room or the master key asks, and never of a room encrypted end to end.
 * - **Each customer may bring their own server** (`_MediaServer`, `/t/:tenantId/media-server`), its secret sealed
 *   with `ZENITH_SFU_SECRETS_KEY`. A customer with one never falls back to the project's.
 *
 * Webhooks (`POST /sfu/webhook`, or under `/t/:tenantId`) are checked against the key of the server they are
 * for, taken once each, and count the seconds each person was connected (metering piece, `media:seconds`).
 */
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import {
  hmacSha256Hex,
  previousKey,
  randomHex,
  seal,
  sha256Hex,
  unsealEither,
} from "../../core/crypto.ts";
import { ZenithError, ZenithErrorCode, ZenithErrors } from "../../core/errors.ts";
import { ensureIndexes } from "../../core/gates.ts";
import {
  createRecordings,
  MEDIA_RECORDING_CLASS,
  type MediaRecording,
  type RecordingStorage,
} from "./recordings.ts";
import { describeAnswers, describeBodies, object, results } from "../../core/openapi-body.ts";
import { errRes, jsonObject, jsonRes } from "../../core/trait-utils.ts";
import { claimDelivery, type DeliveryDb, onceDelivery } from "../../security/inbound-replay.ts";
import { hasScope } from "../../security/api-keys/scopes.ts";
import { checkOutboundUrl, type OutboundPolicy } from "../../security/outbound-http.ts";
import { RECHECK_SECONDS, REFUSED, type Stay, tenantDoor } from "./tenant-door.ts";
import { TENANT_ID_PATTERN } from "../../security/tenant-acl.ts";
import {
  type MediaRoomServer,
  type MediaServerRoom,
  type MediaServerSeat,
  type MediaServerTransport,
  ROOM_ID,
} from "./media-room.ts";
import {
  checkLiveKit,
  liveKit,
  type LiveKitEndpoint,
  SfuError,
  type SfuEvent,
  type SfuKind,
  type SfuProvider,
} from "./sfu-providers.ts";

export const MEDIA_SESSION_CLASS = "_MediaSession";
export const MEDIA_RULE_CLASS = "_MediaRule";
export const MEDIA_SERVER_CLASS = "_MediaServer";
/** Seals the secrets of the customers' own media servers. */
export const SFU_SECRETS_KEY_ENV = "ZENITH_SFU_SECRETS_KEY";
/** The secret of the project's media server, unless `sfu.server.secretEnv` names another. */
export const SFU_SECRET_ENV = "ZENITH_SFU_SECRET";

/** `sfu` in the configuration. */
export interface SfuConfig {
  /**
   * The project's media server: LiveKit, or an object of your own that implements `SfuProvider`. Without it, only the
   * customers that bring theirs have rooms.
   */
  readonly server?:
    | LiveKitEndpoint & {
      /** The environment variable with the API secret (default `ZENITH_SFU_SECRET`). */
      readonly secretEnv?: string;
    }
    | SfuProvider;
  /** People in one room: 100 by default, 1000 at most. */
  readonly maxParticipants?: number;
  /** How often members are checked again (session, membership) and strangers looked for: 10 s, from 5 to 60. */
  readonly recheckSeconds?: number;
  /** Only those who encrypt end to end enter, in every room. `beforeWatch` decides room by room (`permissions.e2ee`). */
  readonly requireE2ee?: boolean;
  /**
   * Lets who moderates a room, and the master key, record it: off by default. It needs LiveKit's Egress service and the
   * project's files in a bucket (`files.s3`), whose credentials that LiveKit is given for each recording.
   */
  readonly recording?: boolean;
}

/** A room, for `Zen.Media`. */
export interface MediaRoomRef {
  roomId: string;
  /** The customer the room belongs to, in a project with customers. */
  tenantId?: string;
}

/** Someone in a room. */
export interface MediaParticipant {
  participantId: string;
  username?: string;
  /** What they may send now. */
  publish: SfuKind[];
  muted: SfuKind[];
  moderator: boolean;
  /** Whether the media server says they are connected. It needs its webhooks. */
  connected: boolean;
  since: string;
}

/** `Zen.Media`: the rooms of the media server, from Cloud Code. */
export interface MediaApi {
  participants(room: MediaRoomRef): Promise<MediaParticipant[]>;
  /** Takes a person out and keeps them out for `forSeconds` (10 minutes by default; 0 lets them back at once). */
  remove(
    room: MediaRoomRef & { participantId: string; forSeconds?: number },
  ): Promise<{ removed: number }>;
  /** Stops what a person sends, until it is allowed again. By default, their microphone. */
  mute(
    room: MediaRoomRef & { participantId: string; kinds?: SfuKind[]; muted?: boolean },
  ): Promise<{ publish: SfuKind[] }>;
  /** Ends the room for everybody inside. It can be opened again. */
  close(room: MediaRoomRef): Promise<{ removed: number }>;
  /**
   * Starts recording the room (`sfu.recording`), or answers with the recording it already has. `owner` is the user who may
   * read and delete the file; without it, only the master key.
   */
  startRecording(room: MediaRoomRef & { owner?: string }): Promise<MediaRecording>;
  /** Stops recording it; null when nobody was. */
  stopRecording(room: MediaRoomRef): Promise<MediaRecording | null>;
  /** Its recordings, the latest first. */
  recordings(room: MediaRoomRef): Promise<MediaRecording[]>;
}

const TOKEN_SECONDS = 60;
const DEFAULT_BAN_SECONDS = 600;
const RULE_SECONDS = 24 * 3600;
const KEEP_SECONDS = 24 * 3600;
/** How long after someone left the media server's own word on it is waited for. */
const SETTLE_MS = 120_000;
const BATCH = 100;
const KINDS: readonly SfuKind[] = ["audio", "video"];
/** The names Zenith gives. Others (a recorder, an agent) were let in by the owner of the key, not by us. */
const OURS = /#([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** What an objectId looks like: it becomes a key of an ACL. */
const OWNER = /^[A-Za-z0-9_-]{1,128}$/;

/** Close codes of the room's socket, all final: the SDK does not come back by itself. */
const ROOM_CLOSED = 4006;

interface Row {
  objectId: string;
  /** The room in the media server, and the one in Zenith's registry. */
  room: string;
  key: string;
  roomId: string;
  tenantId?: string;
  /** `SfuProvider.id`, and whether it is the customer's own. */
  server: string;
  own: boolean;
  identity: string;
  participantId: string;
  userId?: string;
  username?: string;
  publish: SfuKind[];
  moderator: boolean;
  /** They said that they encrypt end to end. */
  e2ee: boolean;
  status: "live" | "ended";
  leaseUntil: number;
  startedAt: number;
  endedAt?: number;
  /** Ended, with something left to do: take them out, or count their time. */
  open?: boolean;
  out?: boolean;
  roomSid?: string;
  /** The stay the media server has open, and since when (Unix seconds). */
  sid?: string | null;
  sidAt?: number;
  leftAt?: number;
}

interface Rule {
  bannedUntil?: number;
  muted?: SfuKind[];
  validUntil?: number;
}

interface Server {
  provider: SfuProvider;
  own: boolean;
}

const refuse = (code: ZenithErrorCode, message: string, status: number) =>
  new ZenithError(code, message, status);
const unavailable = (e: unknown) =>
  refuse(
    ZenithErrorCode.CONNECTION_FAILED,
    e instanceof SfuError ? e.message : "The media server is not available. Try again in a moment.",
    503,
  );
const date = (ms: number) => ({ __type: "Date", iso: new Date(ms).toISOString() });
const kindsOf = (v: unknown, fallback: readonly SfuKind[]): SfuKind[] => {
  if (v === undefined) return [...fallback];
  if (!Array.isArray(v) || !v.length || v.some((k) => !KINDS.includes(k))) {
    throw ZenithErrors.validationFailed('kinds: "audio", "video" or both.');
  }
  return KINDS.filter((k) => v.includes(k));
};
const isProvider = (v: unknown): v is SfuProvider =>
  typeof (v as SfuProvider)?.token === "function";

interface SfuDeps {
  appId: string;
  production: boolean;
  policy?: OutboundPolicy;
  env?: (name: string) => string | undefined;
  now?: () => number;
}

/**
 * @barrits-trait ZenithMediaSfu
 * @barrits-summary ZenithMediaSfu
 * @barrits-provides media-sfu, media-sfu-routes
 * @barrits-consumes db, mediaRooms
 * @barrits-tags uses:runtime-features, uses:tenantManager, uses:metering, uses:storage
 * @barrits-state seats
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const MediaSfuTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithMediaSfu",
  provides: ["media-sfu", "media-sfu-routes"],
  consumes: ["db", "mediaRooms"],
  tags: [
    "uses:runtime-features",
    "uses:tenantManager",
    "uses:metering",
    "uses:storage",
  ],
  state: ["seats"],
  runtimes: ["deno"],
  summary: "Calls beyond the mesh's 16 people, through a media server (LiveKit) of the customer's.",
  // deno-lint-ignore no-explicit-any
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"];
    const rooms = deps.traits["mediaRooms"] as MediaRoomServer;
    const tenants = () => deps.traits["tenantManager"];
    let cfg:
      | SfuDeps & {
        project: SfuProvider | null;
        max: number;
        recheckMs: number;
        requireE2ee: boolean;
        recording: boolean;
      }
      | null = null;
    let namespace: Promise<string> | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    let ticking: Promise<void> | undefined;
    const clock = () => cfg?.now?.() ?? Date.now();

    /** Members connected to this replica. */
    interface Seat extends Stay {
      row: Row;
      provider: SfuProvider;
    }
    const seats = new Map<string, Seat>();

    const settings = () => {
      if (!cfg) throw refuse(ZenithErrorCode.NOT_INITIALIZED, "The media server is not set.", 503);
      return cfg;
    };
    const warnedAt = new Map<string, number>();
    /** At most one line a minute of each kind. */
    const warn = (kind: string, e: unknown) => {
      if (Date.now() - (warnedAt.get(kind) ?? 0) < 60_000) return;
      warnedAt.set(kind, Date.now());
      console.warn(`[media-sfu] ${kind}: ${(e as Error)?.message ?? e}`);
    };

    // ── Names ────────────────────────────────────────────────────────────────
    /** A secret of this database: rooms are named with it, so nobody guesses one and two Zeniths do not collide. */
    const namespaceOf = () =>
      namespace ??= (async () => {
        const read = async () =>
          (await db.read(MEDIA_SERVER_CLASS, "namespace"))?.value as string | undefined;
        const known = await read();
        if (known) return known;
        try {
          await db.create(MEDIA_SERVER_CLASS, { objectId: "namespace", value: randomHex(32) });
        } catch { /* another replica was first: its value is the one */ }
        const made = await read();
        if (!made) throw new Error("media-sfu: the rooms' namespace could not be stored.");
        return made;
      })().catch((e) => {
        namespace = undefined;
        throw e;
      });
    const roomPrefix = async () =>
      `zen_${(await hmacSha256Hex(await namespaceOf(), "prefix")).slice(0, 8)}_`;
    const roomName = async (tenantId: string | undefined, roomId: string) =>
      await roomPrefix() +
      (await hmacSha256Hex(
        await namespaceOf(),
        JSON.stringify([settings().appId, tenantId ?? null, roomId]),
      )).slice(0, 40);

    // ── Servers ──────────────────────────────────────────────────────────────
    const readEnv = (n: string) => (settings().env ?? ((x: string) => Deno.env.get(x)))(n);
    const secretsKey = () => {
      const key = readEnv(SFU_SECRETS_KEY_ENV)?.trim();
      if (!key || key.length < 32) {
        throw refuse(
          ZenithErrorCode.NOT_INITIALIZED,
          `${SFU_SECRETS_KEY_ENV} (32 characters or more) is needed to keep a customer's media server.`,
          503,
        );
      }
      return key;
    };
    const serverId = async (tenantId: string) =>
      (await sha256Hex(`media-server\0${tenantId}`)).slice(0, 32);
    const build = (c: LiveKitEndpoint, secret: string) =>
      liveKit(c, secret, {
        policy: settings().policy,
        allowInsecure: !settings().production,
        now: settings().now,
      });
    const openServer = (s: { tenantId: string; secret: string }) =>
      unsealEither(
        secretsKey(),
        previousKey(SFU_SECRETS_KEY_ENV, readEnv),
        s.secret,
        `media-server:${s.tenantId}`,
      );
    /** Seals with the key of now what the key before sealed, so that one can be taken away. */
    const renewServers = async () => {
      if (!previousKey(SFU_SECRETS_KEY_ENV, readEnv)) return;
      let renewed = 0;
      for (const s of await db.find(MEDIA_SERVER_CLASS, {}, { limit: 100_000 })) {
        if (!s.secret) continue; // the namespace
        const { text, old } = await openServer(s);
        if (!old) continue;
        const secret = await seal(secretsKey(), text, `media-server:${s.tenantId}`);
        // Only over what was read: a server saved meanwhile stays.
        if (await db.updateIf(MEDIA_SERVER_CLASS, s.objectId, { secret: s.secret }, { secret })) {
          renewed++;
        }
      }
      console.log(
        `[media-sfu] ${SFU_SECRETS_KEY_ENV}: ${renewed} server(s) sealed with the new key.`,
      );
    };
    const ownServer = async (tenantId: string): Promise<SfuProvider | null> => {
      const id = await serverId(tenantId);
      const s = await db.read(MEDIA_SERVER_CLASS, id);
      if (!s) return null;
      const secret = (await openServer({ tenantId, secret: s.secret })).text;
      return await build({
        type: "livekit",
        url: s.url,
        ...(s.apiUrl ? { apiUrl: s.apiUrl } : {}),
        apiKey: s.apiKey,
      }, secret);
    };
    /** The customer's own server, or the project's. Never one instead of the other when it fails. */
    const serverFor = async (tenantId: string | undefined): Promise<Server> => {
      const own = tenantId ? await ownServer(tenantId) : null;
      if (own) return { provider: own, own: true };
      const provider = settings().project;
      if (!provider) {
        throw refuse(
          ZenithErrorCode.NOT_INITIALIZED,
          "There is no media server for this room.",
          503,
        );
      }
      return { provider, own: false };
    };
    /** The server of a row, if it is still the one configured. */
    const serverOf = async (row: Row): Promise<SfuProvider | null> => {
      const seat = seats.get(row.objectId);
      if (seat) return seat.provider;
      const p = row.own ? await ownServer(row.tenantId!) : settings().project;
      return p?.id === row.server ? p : null;
    };

    // ── Rules that outlive a connection ──────────────────────────────────────
    const ruleId = async (room: string, participantId: string) =>
      (await sha256Hex(`media-rule\0${room}\0${participantId}`)).slice(0, 32);
    const mutedBy = (r: Rule | null | undefined): SfuKind[] =>
      (r?.validUntil ?? 0) > clock() ? r?.muted ?? [] : [];
    const ruleOf = async (
      room: string,
      participantId: string,
    ): Promise<{ banned: boolean; muted: SfuKind[] }> => {
      const r = await db.read(MEDIA_RULE_CLASS, await ruleId(room, participantId)) as Rule | null;
      return {
        banned: (r?.bannedUntil ?? 0) > clock(),
        muted: mutedBy(r),
      };
    };
    const setRule = async (room: string, participantId: string, change: Rule) => {
      const id = await ruleId(room, participantId);
      const until = Math.max(clock() + RULE_SECONDS * 1000, change.bannedUntil ?? 0);
      const data = { ...change, room, participantId, validUntil: until, expiresAt: date(until) };
      if (await db.updateIf(MEDIA_RULE_CLASS, id, {}, data)) return;
      try {
        await db.create(MEDIA_RULE_CLASS, { objectId: id, ...data });
      } catch (e) {
        // Another replica made it first.
        if (!await db.updateIf(MEDIA_RULE_CLASS, id, {}, data)) throw e;
      }
    };
    const without = (publish: readonly SfuKind[], muted: readonly SfuKind[]) =>
      publish.filter((k) => !muted.includes(k));

    // ── Time ─────────────────────────────────────────────────────────────────
    /** Counts one stay, once among all the replicas and however many times it is told. */
    const count = async (row: Row, sid: string, seconds: number) => {
      const metering = deps.traits["metering"];
      if (!metering?.recordUnits || !row.userId) return;
      const claim = await claimDelivery(db as DeliveryDb, `media-sfu:stay:${row.server}`, sid);
      if (!claim) return;
      metering.recordUnits({
        appId: settings().appId,
        tenantId: row.tenantId,
        subject: `user:${row.userId}`,
        operation: "media:seconds",
        units: Math.max(0, Math.round(seconds)),
      });
    };

    // ── Rows ─────────────────────────────────────────────────────────────────
    const live = (where: Record<string, unknown>): Promise<Row[]> =>
      db.find(MEDIA_SESSION_CLASS, { ...where, status: "live" });

    /** What is left of an ended row: out of the media server, and its time counted. */
    const settle = async (row: Row) => {
      const provider = row.out ? null : await serverOf(row);
      if (provider) {
        await provider.remove(row.room, row.identity);
        await db.updateIf(MEDIA_SESSION_CLASS, row.objectId, {}, { out: true });
      } else if (!row.out && clock() - (row.endedAt ?? 0) < SETTLE_MS) {
        // The server was changed since: only the replica of that connection, if any, can still ask it.
        return;
      }
      const now = await db.read(MEDIA_SESSION_CLASS, row.objectId) as Row | null;
      if (!now) return;
      if (now.sid) {
        if (clock() - (now.endedAt ?? 0) < SETTLE_MS) return;
        await count(now, now.sid, (now.endedAt ?? 0) / 1000 - (now.sidAt ?? 0));
      }
      await db.updateIf(MEDIA_SESSION_CLASS, row.objectId, {}, { open: false, sid: null });
    };
    /** Ends a connection: from here on it is a stranger to the media server, and out of it. */
    const end = async (row: Row) => {
      const t = clock();
      const ended = await db.updateIf(MEDIA_SESSION_CLASS, row.objectId, { status: "live" }, {
        status: "ended",
        endedAt: t,
        open: true,
        expiresAt: date(t + KEEP_SECONDS * 1000),
      }) as Row | null;
      if (!ended) return;
      await settle(ended).catch((e) => warn("a member could not be taken out; trying again", e));
    };
    const evict = async (row: Row, code: number, reason: string) => {
      // The row first: a connection that comes back meanwhile is already a stranger.
      const ending = end(row);
      await rooms.evict(row.key, row.objectId, code, reason);
      await ending;
    };

    const recordings = createRecordings({
      db,
      clock,
      warn,
      recheckMs: () => settings().recheckMs,
      provider: () => settings().project,
      storage: () => deps.traits["storage"] as RecordingStorage | undefined,
      inside: async (room) => (await live({ room })).filter((r) => r.leaseUntil > clock()),
    });

    // ── A room ───────────────────────────────────────────────────────────────
    const roomOf = async (
      roomId: string,
      tenantId: string | undefined,
      server: Server,
      who?: Omit<Stay, "tenantId">,
    ): Promise<MediaServerRoom> => {
      const { provider, own } = server;
      const name = await roomName(tenantId, roomId);
      const key = `sfu:${provider.id}:${tenantId ?? ""}/${roomId}`;
      const max = settings().max;

      const admit: MediaServerRoom["admit"] = async (m): Promise<MediaServerSeat> => {
        const row: Row = {
          objectId: m.conn,
          room: name,
          key,
          roomId,
          ...(tenantId ? { tenantId } : {}),
          server: provider.id,
          own,
          identity: `${m.participantId}#${m.conn}`,
          participantId: m.participantId,
          ...(who?.caller.user ? { userId: who.caller.user.objectId } : {}),
          ...(m.username ? { username: m.username } : {}),
          publish: [...m.publish],
          moderator: m.moderate,
          e2ee: m.e2ee,
          status: "live",
          startedAt: clock(),
          leaseUntil: clock() + 4 * settings().recheckMs,
        };
        const before = await live({ room: name, participantId: m.participantId });
        await db.create(MEDIA_SESSION_CLASS, { ...row, expiresAt: date(clock() + 7 * 86_400_000) });
        // Read after the row exists: a removal that arrives now finds it.
        const rule = await ruleOf(name, m.participantId);
        if (rule.banned) {
          await end(row);
          throw refuse(ZenithErrorCode.MEDIA_UNAUTHORIZED, "You were removed from this room.", 403);
        }
        // Also read after the row exists: of two who enter at once, encrypted and clear, never both stay.
        const other = (await live({ room: name })).find((r) =>
          r.participantId !== m.participantId && r.leaseUntil > clock() && !!r.e2ee !== m.e2ee
        );
        if (other) {
          await end(row);
          throw refuse(
            ZenithErrorCode.MEDIA_UNAUTHORIZED,
            other.e2ee
              ? "The people in this room use end-to-end encryption: give the SDK the key in e2ee."
              : "The people in this room do not use end-to-end encryption.",
            403,
          );
        }
        if (m.e2ee && await recordings.active(name)) {
          await end(row);
          throw refuse(
            ZenithErrorCode.MEDIA_UNAUTHORIZED,
            "This room is being recorded: end-to-end encryption would leave only noise.",
            403,
          );
        }
        for (const old of before) await end(old);
        const publish = without(row.publish, rule.muted);
        const token = await provider.token({
          room: name,
          identity: row.identity,
          ...(m.username ? { name: m.username } : {}),
          publish,
          ttlSeconds: TOKEN_SECONDS,
        });
        seats.set(m.conn, {
          row,
          provider,
          caller: who?.caller ?? { master: true, user: null },
          sessionToken: who?.sessionToken,
          sessionRef: who?.sessionRef,
          ...(tenantId ? { tenantId } : {}),
        });
        return {
          provider: provider.name,
          url: provider.url,
          token,
          publish,
          moderate: m.moderate,
          e2ee: m.e2ee,
          renew: async (token) => {
            const s = seats.get(m.conn);
            return !!s && await rooms.renew(s, token);
          },
          end: async () => {
            await end(row);
            const left = await db.read(MEDIA_SESSION_CLASS, m.conn) as Row | null;
            if (left && !left.out) await settle(left);
            seats.delete(m.conn);
          },
        };
      };

      const target = (participantId: unknown): string => {
        if (typeof participantId !== "string" || !participantId || participantId.length > 128) {
          throw ZenithErrors.validationFailed("participantId: who.");
        }
        return participantId;
      };

      return {
        key,
        max,
        requireE2ee: settings().requireE2ee,
        open: () =>
          provider.open(name, max).catch((e) => {
            throw unavailable(e);
          }),
        admit,
        async participants() {
          const out: MediaParticipant[] = [];
          const rules = new Map<string, Rule>(
            (await db.find(MEDIA_RULE_CLASS, { room: name })).map((
              r: Rule & { participantId: string },
            ) => [r.participantId, r]),
          );
          for (const r of await live({ room: name })) {
            const muted = mutedBy(rules.get(r.participantId));
            out.push({
              participantId: r.participantId,
              ...(r.username ? { username: r.username } : {}),
              publish: without(r.publish, muted),
              muted,
              moderator: r.moderator,
              connected: !!r.sid,
              since: new Date(r.startedAt).toISOString(),
            });
          }
          return out;
        },
        async remove(participantId, forSeconds = DEFAULT_BAN_SECONDS) {
          const id = target(participantId);
          if (!Number.isInteger(forSeconds) || forSeconds < 0 || forSeconds > 30 * 86_400) {
            throw ZenithErrors.validationFailed("forSeconds: from 0 to 2592000.");
          }
          if (forSeconds) await setRule(name, id, { bannedUntil: clock() + forSeconds * 1000 });
          const rows = await live({ room: name, participantId: id });
          for (const r of rows) await evict(r, REFUSED, "You were removed from this room.");
          return { removed: rows.length };
        },
        async mute(participantId, kinds, muted = true) {
          const id = target(participantId);
          const which = kindsOf(kinds, ["audio"]);
          const rows = await live({ room: name, participantId: id });
          if (!rows.length) {
            throw refuse(ZenithErrorCode.OBJECT_NOT_FOUND, "That person is not in the room.", 404);
          }
          const before = (await ruleOf(name, id)).muted;
          const next = muted
            ? KINDS.filter((k) => before.includes(k) || which.includes(k))
            : before.filter((k) => !which.includes(k));
          await setRule(name, id, { muted: next });
          let publish: SfuKind[] = [];
          for (const r of rows) {
            publish = without(r.publish, next);
            try {
              const p = await serverOf(r);
              if (!p) throw new SfuError("The media server of this room is no longer the one set.");
              await p.allow(name, r.identity, publish);
            } catch (e) {
              throw unavailable(e);
            }
            await rooms.tell(r.key, id, { type: "permissions", publish });
          }
          return { publish };
        },
        async record(on) {
          if (!settings().recording) {
            throw refuse(ZenithErrorCode.NOT_INITIALIZED, "Recording is off (sfu.recording).", 503);
          }
          if (own) {
            // The recorder is given the bucket's credentials, and that server is not the project's.
            throw refuse(
              ZenithErrorCode.OPERATION_FORBIDDEN,
              "A room of a customer's own media server cannot be recorded.",
              403,
            );
          }
          const at = { room: name, roomId, ...(tenantId ? { tenantId } : {}) };
          try {
            return {
              recording: on
                ? await recordings.start(at, provider, who?.caller.user?.objectId)
                : await recordings.stop(name, provider),
            };
          } catch (e) {
            throw e instanceof ZenithError ? e : unavailable(e);
          }
        },
        recordings: () => recordings.list(name),
        async close() {
          if (settings().recording && !own) {
            await recordings.stop(name, provider).catch((e) =>
              warn("a recording could not be stopped; trying again", e)
            );
          }
          const rows = await live({ room: name });
          await Promise.all(rows.map((r) => evict(r, ROOM_CLOSED, "The room was closed.")));
          await provider.close(name).catch((e) => {
            throw unavailable(e);
          });
          return { removed: rows.length };
        },
      };
    };

    /** The room of a server-side call. */
    const roomFor = async (ref: MediaRoomRef, owner?: string) => {
      if (!enabled()) throw new Error("Zen.Media: the mediaSfu piece is off.");
      if (typeof ref?.roomId !== "string" || !ROOM_ID.test(ref.roomId)) {
        throw ZenithErrors.validationFailed("roomId: letters, digits, _ and -, up to 128.");
      }
      const t = ref.tenantId;
      if (t !== undefined && (typeof t !== "string" || !TENANT_ID_PATTERN.test(t))) {
        throw ZenithErrors.validationFailed("tenantId must be a tenant id.");
      }
      return await roomOf(
        ref.roomId,
        t,
        await serverFor(t),
        owner === undefined
          ? undefined
          : { caller: { master: true, user: { objectId: owner, roles: [] } } },
      );
    };

    const enabled = () => {
      const f = deps.traits["runtime-features"];
      return !!cfg && (!f?.isEnabled || f.isEnabled("mediaSfu"));
    };

    const door = tenantDoor(tenants);

    const transport: MediaServerTransport = {
      enabled,
      async room(ask) {
        const { caller, roomId } = ask;
        // What keeps a member inside is their session, checked again and again: it has to be one we can check.
        if (!caller.master && !ask.sessionToken) throw ZenithErrors.invalidSession();
        const tenantId = await door.check(ask.tenantId, caller);
        return {
          tenantId,
          room: await roomOf(roomId, tenantId, await serverFor(tenantId), {
            caller,
            sessionToken: ask.sessionToken,
            sessionRef: ask.sessionRef,
          }),
        };
      },
    };
    rooms.useTransport(transport);

    // ── What changes while they talk ─────────────────────────────────────────
    const recheck = async (s: Seat) => {
      const kept = await db.updateIf(MEDIA_SESSION_CLASS, s.row.objectId, { status: "live" }, {
        leaseUntil: clock() + 4 * settings().recheckMs,
      });
      if (kept) {
        const no = await rooms.whyOut(s, door);
        return no ? await evict(s.row, ...no) : undefined;
      }
      // Ended by another replica whose message did not arrive.
      await rooms.evict(s.row.key, s.row.objectId, REFUSED, "You were taken out of this room.");
      // They left while the media server did not answer: once they are out of it, nothing here is about them.
      const row = await db.read(MEDIA_SESSION_CLASS, s.row.objectId) as Row | null;
      if (!row || row.out) seats.delete(s.row.objectId);
    };
    /** Takes out whoever is in the media server without a live row. */
    const sweep = async (provider: SfuProvider, room: string) => {
      const inside = (await provider.identities(room)).filter((i) => OURS.test(i));
      if (!inside.length) return;
      const known = new Set((await live({ room })).map((r) => r.identity));
      for (const i of inside) if (!known.has(i)) await provider.remove(room, i);
    };
    const each = async <T>(what: string, list: Iterable<T>, run: (t: T) => Promise<unknown>) => {
      const all = [...list];
      for (let i = 0; i < all.length; i += 10) {
        await Promise.all(all.slice(i, i + 10).map((t) => run(t).catch((e) => warn(what, e))));
      }
    };
    const tick = async () => {
      if (!cfg) return;
      await each("a member could not be checked", seats.values(), recheck);
      const here = new Map([...seats.values()].map((s) => [s.row.room, s]));
      await each(
        "a room could not be checked",
        here.values(),
        (s) => sweep(s.provider, s.row.room),
      );
      const t = clock();
      const find = (where: Record<string, unknown>) =>
        db.find(MEDIA_SESSION_CLASS, where, { limit: BATCH }) as Promise<Row[]>;
      // Those of a replica that died, and what an unreachable media server left to do.
      await each(
        "a member could not be ended",
        await find({ status: "live", leaseUntil: { $lte: t } }),
        end,
      );
      await each(
        "a member could not be taken out",
        await find({ status: "ended", open: true }),
        settle,
      );
      await each(
        "a recording could not be checked; trying again",
        await recordings.due(BATCH),
        recordings.check,
      );
    };

    // ── Webhooks ─────────────────────────────────────────────────────────────
    const onEvent = async (ev: SfuEvent, s: Server, tenantId: string | undefined) => {
      if (!ev.room.startsWith(await roomPrefix())) return;
      if (ev.type === "recording") return s.own ? undefined : await recordings.told(ev.room);
      /** A server speaks of its own rooms only, and a customer's server of that customer's. */
      const its = (r: Row) =>
        r.server === s.provider.id && r.room === ev.room && (!s.own || r.tenantId === tenantId);
      if (ev.type === "closed") {
        const rows = (await live({ room: ev.room, roomSid: ev.roomSid })).filter((r) =>
          its(r) && !r.sid && r.leftAt
        );
        for (const r of rows) await evict(r, ROOM_CLOSED, "The room was closed.");
        return;
      }
      const conn = OURS.exec(ev.identity ?? "")?.[1];
      if (!conn || !ev.sid) return;
      const found = await db.read(MEDIA_SESSION_CLASS, conn) as Row | null;
      const row = found && its(found) && found.identity === ev.identity ? found : null;
      if (ev.type === "joined") {
        if (row?.status !== "live" || row.leaseUntil <= clock()) {
          return await s.provider.remove(ev.room, ev.identity!);
        }
        await db.updateIf(MEDIA_SESSION_CLASS, conn, { status: "live" }, {
          sid: ev.sid,
          sidAt: ev.joinedAt ?? ev.at,
          roomSid: ev.roomSid,
        });
        const { muted } = await ruleOf(ev.room, row.participantId);
        // Muted between their token and their arrival.
        if (muted.length) {
          await s.provider.allow(ev.room, row.identity, without(row.publish, muted));
        }
        return;
      }
      if (!row) return;
      await count(row, ev.sid, ev.at - (ev.joinedAt ?? row.sidAt ?? ev.at));
      await db.updateIf(MEDIA_SESSION_CLASS, conn, { sid: ev.sid }, { sid: null, leftAt: ev.at });
    };

    const webhook = async (req: Request, tenantId: string | undefined) => {
      try {
        if (!cfg) throw refuse(ZenithErrorCode.NOT_INITIALIZED, "No media server is set.", 503);
        const own = tenantId ? await ownServer(tenantId) : null;
        const provider = tenantId ? own : cfg.project;
        const ev = provider &&
          await provider.webhook(new Uint8Array(await req.arrayBuffer()), req.headers);
        // The same answer with a bad signature and without a server: it tells nothing.
        if (!ev) throw refuse(ZenithErrorCode.WEBHOOK_ERROR, "Invalid webhook signature.", 401);
        if (ev.type === "other") return jsonRes({ received: true });
        const { first } = await onceDelivery(
          db as DeliveryDb,
          `media-sfu:${cfg.appId}:${tenantId ?? ""}:${provider.id}`,
          ev.id,
          () => onEvent(ev, { provider, own: !!own }, tenantId),
        );
        return jsonRes({ received: true, ...(first ? {} : { duplicate: true }) });
      } catch (e) {
        // A 503 makes the media server try again.
        return errRes(e instanceof SfuError ? unavailable(e) : e);
      }
    };

    // ── Routes ───────────────────────────────────────────────────────────────
    // deno-lint-ignore no-explicit-any
    type Ctx = any;
    const isMaster = (ctx: Ctx) => ctx.master === true || ctx.masterKey === true;
    /** The customer's own admin key, or master access. */
    const admin = (ctx: Ctx): string => {
      const tenantId = ctx.params.tenantId as string;
      if (
        !isMaster(ctx) &&
        (ctx.apiKey?.tenantId !== tenantId || !hasScope(ctx.apiKey.scopes, "tenant:admin"))
      ) {
        throw ZenithErrors.forbidden("This needs a key of this tenant with scope tenant:admin.");
      }
      settings();
      return tenantId;
    };
    const route =
      (run: (req: Request, ctx: Ctx) => Promise<unknown>) => async (req: Request, ctx: Ctx) => {
        try {
          return jsonRes(await run(req, ctx));
        } catch (e) {
          return errRes(e);
        }
      };
    const shown = (s: Record<string, unknown> | null) =>
      s
        ? {
          type: "livekit",
          url: s.url,
          ...(s.apiUrl ? { apiUrl: s.apiUrl } : {}),
          apiKey: s.apiKey,
          updatedAt: s.updatedAt,
        }
        : null;

    const putServer = async (req: Request, ctx: Ctx) => {
      const tenantId = admin(ctx);
      const b = await jsonObject(req);
      const unknown = Object.keys(b).find((k) =>
        !["type", "url", "apiUrl", "apiKey", "apiSecret"].includes(k)
      );
      if (unknown) throw ZenithErrors.validationFailed(`Unknown field ${JSON.stringify(unknown)}.`);
      if (b.type !== undefined && b.type !== "livekit") {
        throw ZenithErrors.validationFailed('type: "livekit".');
      }
      const endpoint: LiveKitEndpoint = {
        type: "livekit",
        url: b.url,
        ...(b.apiUrl !== undefined ? { apiUrl: b.apiUrl } : {}),
        apiKey: b.apiKey,
      };
      const key = secretsKey();
      const tenant = await tenants()?.getTenant?.(tenantId);
      if (!tenant) throw refuse(ZenithErrorCode.OBJECT_NOT_FOUND, "Tenant not found.", 404);
      try {
        checkLiveKit(endpoint, b.apiSecret, !settings().production);
        await checkOutboundUrl(
          endpoint.apiUrl ?? endpoint.url.replace(/^ws/, "http"),
          settings().policy,
        );
      } catch (e) {
        throw ZenithErrors.validationFailed((e as Error).message);
      }
      try {
        // Asking who is in a room that does not exist proves the address and the key without leaving anything.
        await (await build(endpoint, b.apiSecret)).identities(`${await roomPrefix()}check`);
      } catch (e) {
        throw ZenithErrors.validationFailed((e as Error).message);
      }
      const id = await serverId(tenantId);
      const data = {
        tenantId,
        url: endpoint.url,
        apiUrl: endpoint.apiUrl ?? null,
        apiKey: endpoint.apiKey,
        secret: await seal(key, b.apiSecret, `media-server:${tenantId}`),
      };
      if (!await db.updateIf(MEDIA_SERVER_CLASS, id, {}, data)) {
        await db.create(MEDIA_SERVER_CLASS, { objectId: id, ...data });
      }
      return shown(await db.read(MEDIA_SERVER_CLASS, id));
    };
    const deleteServer = async (tenantId: string) => {
      await db.delete(MEDIA_SERVER_CLASS, await serverId(tenantId));
    };

    const ref = (ctx: Ctx, tenantId: unknown): MediaRoomRef => ({
      roomId: ctx.params.roomId,
      ...(tenantId !== undefined && tenantId !== null ? { tenantId: tenantId as string } : {}),
    });
    const api: MediaApi = {
      participants: async (r) => await (await roomFor(r)).participants(),
      remove: async (r) => await (await roomFor(r)).remove(r.participantId, r.forSeconds),
      mute: async (r) => await (await roomFor(r)).mute(r.participantId, r.kinds, r.muted),
      close: async (r) => await (await roomFor(r)).close(),
      startRecording: async (r) => {
        if (r?.owner !== undefined && (typeof r.owner !== "string" || !OWNER.test(r.owner))) {
          throw ZenithErrors.validationFailed("owner: the objectId of a user.");
        }
        return (await (await roomFor(r, r.owner)).record(true)).recording!;
      },
      stopRecording: async (r) => (await (await roomFor(r)).record(false)).recording,
      recordings: async (r) => await (await roomFor(r)).recordings(),
    };

    const tenantParam = {
      name: "tenantId",
      in: "path",
      required: true,
      schema: { type: "string" },
    };
    const roomParam = { name: "roomId", in: "path", required: true, schema: { type: "string" } };
    const tenantQuery = { name: "tenantId", in: "query", schema: { type: "string" } };
    const routes = [
      {
        method: "POST" as const,
        path: "/sfu/webhook",
        // The delivery is signed with the media server's key: checked before anything is read from it.
        access: "public" as const,
        _openapi: {
          tag: "Media",
          summary: "Avisos del servidor de medios del proyecto",
          description:
            "Lo llama el servidor de medios (LiveKit), no tu app. Comprueba la firma, atiende cada aviso una sola vez y saca a quien Zenith no dejó entrar. Con la firma mal, 401 (143).",
          parameters: [{ name: "appId", in: "query", schema: { type: "string" } }],
        },
        handler: (req: Request) => webhook(req, undefined),
      },
      {
        method: "POST" as const,
        path: "/t/:tenantId/sfu/webhook",
        access: "public" as const,
        _openapi: {
          tag: "Media",
          summary: "Avisos del servidor de medios propio de un cliente",
          description: "Como `/sfu/webhook`, con la clave del servidor de ese cliente.",
          parameters: [tenantParam, { name: "appId", in: "query", schema: { type: "string" } }],
        },
        handler: (req: Request, ctx: Ctx) => webhook(req, ctx.params.tenantId),
      },
      {
        method: "GET" as const,
        path: "/t/:tenantId/media-server",
        readOnly: true,
        access: "public" as const,
        _openapi: {
          tag: "Media",
          summary: "El servidor de medios propio de un cliente",
          description:
            "Con una key del cliente con scope tenant:admin. Nunca devuelve el secreto; `server` es null si usa el del proyecto.",
          parameters: [tenantParam],
        },
        handler: route(async (_req, ctx) => ({
          server: shown(await db.read(MEDIA_SERVER_CLASS, await serverId(admin(ctx)))),
        })),
      },
      {
        method: "PUT" as const,
        path: "/t/:tenantId/media-server",
        access: "public" as const,
        _openapi: {
          tag: "Media",
          summary: "Pone el servidor de medios propio de un cliente",
          description:
            "Con una key del cliente con scope tenant:admin. Antes de guardarlo comprueba que contesta y que acepta la clave. El secreto se guarda cifrado con ZENITH_SFU_SECRETS_KEY.",
          parameters: [tenantParam],
        },
        handler: route(async (req, ctx) => ({ server: await putServer(req, ctx) })),
      },
      {
        method: "DELETE" as const,
        path: "/t/:tenantId/media-server",
        access: "public" as const,
        _openapi: {
          tag: "Media",
          summary: "Quita el servidor de medios propio de un cliente",
          description: "Desde entonces sus salas nuevas usan el del proyecto, si lo hay.",
          parameters: [tenantParam],
        },
        handler: route(async (_req, ctx) => {
          await deleteServer(admin(ctx));
          return { ok: true };
        }),
      },
      {
        method: "GET" as const,
        path: "/zen/calls/:roomId/participants",
        readOnly: true,
        access: "master" as const,
        _openapi: {
          tag: "Media",
          summary: "Quién está en una sala del servidor de medios",
          parameters: [roomParam, tenantQuery],
        },
        handler: route(async (req, ctx) => ({
          results: await api.participants(
            ref(ctx, new URL(req.url).searchParams.get("tenantId")),
          ),
        })),
      },
      {
        method: "POST" as const,
        path: "/zen/calls/:roomId/remove",
        access: "master" as const,
        _openapi: {
          tag: "Media",
          summary: "Saca a una persona de la sala",
          description:
            "Sale también del servidor de medios. No puede volver en `forSeconds` (600 por defecto; 0, puede volver ya).",
          parameters: [roomParam],
        },
        handler: route(async (req, ctx) => {
          const b = await jsonObject(req);
          return await api.remove({
            ...ref(ctx, b.tenantId),
            participantId: b.participantId,
            forSeconds: b.forSeconds,
          });
        }),
      },
      {
        method: "POST" as const,
        path: "/zen/calls/:roomId/mute",
        access: "master" as const,
        _openapi: {
          tag: "Media",
          summary: "Silencia a una persona, o le devuelve la palabra",
          description:
            "Le quita en el servidor de medios el permiso de enviar `kinds` (el micrófono por defecto); no puede reactivarlo por su cuenta. Con `muted: false` se lo devuelve.",
          parameters: [roomParam],
        },
        handler: route(async (req, ctx) => {
          const b = await jsonObject(req);
          if (b.muted !== undefined && typeof b.muted !== "boolean") {
            throw ZenithErrors.validationFailed("muted: true or false.");
          }
          return await api.mute({
            ...ref(ctx, b.tenantId),
            participantId: b.participantId,
            kinds: b.kinds,
            muted: b.muted,
          });
        }),
      },
      {
        method: "DELETE" as const,
        path: "/zen/calls/:roomId",
        access: "master" as const,
        _openapi: {
          tag: "Media",
          summary: "Cierra una sala del servidor de medios",
          description: "Todos salen. La sala se puede volver a abrir.",
          parameters: [roomParam, tenantQuery],
        },
        handler: route((req, ctx) =>
          api.close(ref(ctx, new URL(req.url).searchParams.get("tenantId")))
        ),
      },
      {
        method: "GET" as const,
        path: "/zen/calls/:roomId/recordings",
        readOnly: true,
        access: "master" as const,
        _openapi: {
          tag: "Media",
          summary: "Las grabaciones de una sala",
          description:
            "La más reciente primero, 100 como máximo. Las que están listas son archivos: `file` es su nombre en `/files`. Las que fallaron se ven durante un día.",
          parameters: [roomParam, tenantQuery],
        },
        handler: route(async (req, ctx) => ({
          results: await api.recordings(ref(ctx, new URL(req.url).searchParams.get("tenantId"))),
        })),
      },
      {
        method: "POST" as const,
        path: "/zen/calls/:roomId/recording",
        access: "master" as const,
        _openapi: {
          tag: "Media",
          summary: "Empieza a grabar una sala",
          description:
            "Necesita `sfu.recording`, el servicio Egress de LiveKit y los archivos en un bucket (`files.s3`). Si ya se está grabando, devuelve esa grabación. `owner` es el usuario que podrá leer y borrar el archivo; sin él, solo la master key. Una sala cifrada de extremo a extremo se rechaza con 403 (119).",
          parameters: [roomParam],
        },
        handler: route(async (req, ctx) => {
          const b = await jsonObject(req);
          return {
            recording: await api.startRecording({
              ...ref(ctx, b.tenantId),
              ...(b.owner !== undefined ? { owner: b.owner } : {}),
            }),
          };
        }),
      },
      {
        method: "DELETE" as const,
        path: "/zen/calls/:roomId/recording",
        access: "master" as const,
        _openapi: {
          tag: "Media",
          summary: "Deja de grabar una sala",
          description:
            "`recording` es null si no se estaba grabando. El archivo tarda en estar listo lo que tarde en subirse.",
          parameters: [roomParam, tenantQuery],
        },
        handler: route(async (req, ctx) => ({
          recording: await api.stopRecording(
            ref(ctx, new URL(req.url).searchParams.get("tenantId")),
          ),
        })),
      },
    ];
    describeBodies(routes, {
      "POST /sfu/webhook": object({ id: "string!", event: "string!" }),
      "POST /t/:tenantId/sfu/webhook": object({ id: "string!", event: "string!" }),
      "PUT /t/:tenantId/media-server": object({
        type: "string",
        url: "string!",
        apiUrl: "string",
        apiKey: "string!",
        apiSecret: "string!",
      }),
      "POST /zen/calls/:roomId/remove": object({
        participantId: "string!",
        forSeconds: "integer",
        tenantId: "string",
      }),
      "POST /zen/calls/:roomId/mute": object({
        participantId: "string!",
        kinds: "string[]",
        muted: "boolean",
        tenantId: "string",
      }),
      "POST /zen/calls/:roomId/recording": object({ owner: "string", tenantId: "string" }),
    });
    const received = object({ received: "boolean!", duplicate: "boolean" });
    const server = object({
      server: {
        ...object({
          type: "string!",
          url: "string!",
          apiUrl: "string",
          apiKey: "string!",
          updatedAt: "string",
        }),
        nullable: true,
      },
    });
    const removed = object({ removed: "integer!" });
    const recording = object({
      recordingId: "string!",
      status: "string! starting, recording, saving, ready o failed",
      file: "string! El nombre del archivo, que existe cuando está ready",
      owner: "string",
      startedAt: "string!",
      endedAt: "string",
      size: "integer",
      seconds: "integer",
      error: "string",
    });
    describeAnswers(routes, {
      "POST /sfu/webhook": received,
      "POST /t/:tenantId/sfu/webhook": received,
      "GET /t/:tenantId/media-server": server,
      "PUT /t/:tenantId/media-server": server,
      "DELETE /t/:tenantId/media-server": object({ ok: "boolean!" }),
      "GET /zen/calls/:roomId/participants": results(object({
        participantId: "string!",
        username: "string",
        publish: "string[]!",
        muted: "string[]!",
        moderator: "boolean!",
        connected: "boolean!",
        since: "string!",
      })),
      "POST /zen/calls/:roomId/remove": removed,
      "POST /zen/calls/:roomId/mute": object({ publish: "string[]!" }),
      "DELETE /zen/calls/:roomId": removed,
      "GET /zen/calls/:roomId/recordings": results(recording),
      "POST /zen/calls/:roomId/recording": object({ recording }),
      "DELETE /zen/calls/:roomId/recording": object({
        recording: { ...recording, nullable: true },
      }),
    });

    const run = () =>
      ticking ??= tick().catch((e) => warn("the check of the rooms failed", e)).finally(() => {
        ticking = undefined;
      });
    return {
      "media-sfu": {
        ...api,
        /** Reads `sfu` from the configuration (createZenithApp, at boot); throws if it is invalid. */
        configure: async (config: SfuConfig | undefined, d: SfuDeps) => {
          const {
            maxParticipants = 100,
            recheckSeconds = RECHECK_SECONDS,
            requireE2ee = false,
            recording = false,
            server,
          } = config ?? {};
          if (typeof requireE2ee !== "boolean") {
            throw new Error("sfu.requireE2ee: true or false.");
          }
          if (typeof recording !== "boolean") throw new Error("sfu.recording: true or false.");
          if (!Number.isInteger(maxParticipants) || maxParticipants < 2 || maxParticipants > 1000) {
            throw new Error("sfu.maxParticipants: from 2 to 1000.");
          }
          if (!Number.isInteger(recheckSeconds) || recheckSeconds < 5 || recheckSeconds > 60) {
            throw new Error("sfu.recheckSeconds: from 5 to 60.");
          }
          let project: SfuProvider | null = null;
          if (isProvider(server)) project = server;
          else if (server) {
            if (server.type !== "livekit") {
              throw new Error("sfu.server: { type: livekit, … } or an object with token().");
            }
            const name = server.secretEnv ?? SFU_SECRET_ENV;
            const secret = (d.env ?? ((n: string) => Deno.env.get(n)))(name)?.trim();
            if (!secret) throw new Error(`sfu.server: set ${name} in the environment.`);
            project = await liveKit(server, secret, {
              policy: d.policy,
              allowInsecure: !d.production,
              now: d.now,
            }).catch((e) => {
              throw new Error(`sfu.server: ${(e as Error).message}`);
            });
          }
          cfg = {
            ...d,
            project,
            max: maxParticipants,
            recheckMs: recheckSeconds * 1000,
            requireE2ee,
            recording,
          };
        },
        /** One round of checks, as the timer does (tests). */
        check: run,
        /** The customer is being deleted: its rooms end and its server is forgotten. */
        eraseTenant: async (tenantId: string, eraseData: boolean) => {
          for (const r of await live({ tenantId })) await evict(r, REFUSED, "The room was closed.");
          if (cfg) await recordings.endTenant(tenantId, eraseData);
          await deleteServer(tenantId);
        },
        startBackground: async () => {
          if (!cfg) return;
          timer ??= setInterval(run, cfg.recheckMs);
          Deno.unrefTimer(timer as unknown as number);
          void renewServers().catch((e) =>
            console.warn(`[media-sfu] servers keep the key before: ${(e as Error).message}`)
          );
          await ensureIndexes(db, "media-sfu", [
            [MEDIA_SESSION_CLASS, { room: 1, status: 1 }],
            [MEDIA_SESSION_CLASS, { status: 1, leaseUntil: 1 }],
            [MEDIA_SESSION_CLASS, { status: 1, open: 1 }],
            [MEDIA_SESSION_CLASS, { expiresAt: 1 }, { expireAfterSeconds: 0 }],
            [MEDIA_RULE_CLASS, { expiresAt: 1 }, { expireAfterSeconds: 0 }],
            [MEDIA_RECORDING_CLASS, { room: 1, n: -1 }],
            [MEDIA_RECORDING_CLASS, { open: 1, checkAt: 1 }],
            [MEDIA_RECORDING_CLASS, { expiresAt: 1 }, { expireAfterSeconds: 0 }],
            ["_File", { "metadata.mediaRoom": 1 }],
          ]);
        },
        stopBackground: async () => {
          clearInterval(timer);
          timer = undefined;
          await ticking;
        },
      },
      "media-sfu-routes": routes,
    };
  },
});
