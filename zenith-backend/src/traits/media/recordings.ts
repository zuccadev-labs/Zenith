/**
 * @module @zenith/traits/media/recordings
 *
 * Recordings of the rooms of a media server (`sfu.recording`, off by default). The media server's recorder (LiveKit
 * Egress) writes an MP4 in the bucket the project already has for its files (`files.s3`); when it is over it becomes
 * a `_File`, and from then on reading, sharing and deleting it are those of any file, with its ACL.
 *
 * `_MediaRecording` has one row per recording until a day after it ends. The row goes before the recorder: its id is
 * the room and a number, so of two that start at once, on any replica, only one makes it. What the row says is
 * brought up to date by a check that any replica can do, after a webhook or every `recheckSeconds`: it asks the media
 * server how the recording goes, stops it when it was asked to or nobody is left in the room, and keeps the file.
 */
import { randomHex, sha256Hex } from "../../core/crypto.ts";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import type { S3Upload } from "../../adapters/storage/s3-content.ts";
import { SfuError, type SfuProvider } from "./sfu-providers.ts";

export const MEDIA_RECORDING_CLASS = "_MediaRecording";

/** A recording of a room. */
export interface MediaRecording {
  recordingId: string;
  /** `saving`: over, and its file is not ready yet. */
  status: "starting" | "recording" | "saving" | "ready" | "failed";
  /** The name of its file, which exists once it is `ready`. */
  file: string;
  /** Who may read and delete the file, besides the master key. */
  owner?: string;
  startedAt: string;
  endedAt?: string;
  size?: number;
  seconds?: number;
  error?: string;
}

interface Row {
  objectId: string;
  /** The room in the media server, and its number among the recordings of that room. */
  room: string;
  n: number;
  roomId: string;
  tenantId?: string;
  /** `SfuProvider.id`. */
  server: string;
  status: MediaRecording["status"];
  /** It is being recorded: another cannot start. */
  active: boolean;
  /** Something is left to do. */
  open: boolean;
  stop?: boolean;
  /** Its content is not to be kept. */
  discard?: boolean;
  storageKey: string;
  file: string;
  owner?: string;
  /** The recorder's id for it, once known. */
  egress?: string;
  startedAt: number;
  endedAt?: number;
  /** When to look at it again, and until when a replica has it. */
  checkAt: number;
  busyUntil: number;
  size?: number;
  seconds?: number;
  error?: string;
}

/** What this module needs of the piece and of the file storage. */
export interface RecordingDeps {
  // deno-lint-ignore no-explicit-any
  db: any;
  clock: () => number;
  recheckMs: () => number;
  /** The project's media server: a customer's own is not recorded. */
  provider: () => SfuProvider | null;
  storage: () => RecordingStorage | undefined;
  /** Those inside a room now, and whether they encrypt end to end. */
  inside: (room: string) => Promise<{ e2ee?: boolean }[]>;
  warn: (kind: string, e: unknown) => void;
}

/** The file storage, for a content that another service writes (storage.trait.ts). */
export interface RecordingStorage {
  externalUpload(extension: string): Promise<{ key: string; to: S3Upload } | null>;
  adopt(key: string, file: Record<string, unknown>): Promise<{ size: number } | null>;
  dropExternal(key: string): Promise<void>;
}

export interface RecordedRoom {
  room: string;
  roomId: string;
  tenantId?: string;
}

/** How long a recorder that was asked to start may take to be known by the media server. */
const START_MS = 60_000;
/** How long a recording is waited for when there is no media server to ask. */
const LOST_MS = 24 * 3600_000;
const KEEP_MS = 24 * 3600_000;
/** How long a replica may take with one: the triggers of its file read it whole. */
const LEASE_MS = 10 * 60_000;

const refuse = (code: ZenithErrorCode, message: string, status: number) =>
  new ZenithError(code, message, status);
const iso = (ms: number) => new Date(ms).toISOString();
const shown = (r: Row): MediaRecording => ({
  recordingId: r.objectId,
  status: r.status,
  file: r.file,
  ...(r.owner ? { owner: r.owner } : {}),
  startedAt: iso(r.startedAt),
  ...(r.endedAt ? { endedAt: iso(r.endedAt) } : {}),
  ...(r.size !== undefined ? { size: r.size } : {}),
  ...(r.seconds !== undefined ? { seconds: r.seconds } : {}),
  ...(r.error ? { error: r.error } : {}),
});

export function createRecordings(d: RecordingDeps) {
  const { db, clock } = d;
  const read = (id: string): Promise<Row | null> => db.read(MEDIA_RECORDING_CLASS, id);
  const update = (id: string, change: Partial<Row>, where: Record<string, unknown> = {}) =>
    db.updateIf(MEDIA_RECORDING_CLASS, id, where, change) as Promise<Row | null>;
  const latest = async (room: string): Promise<Row | undefined> =>
    (await db.find(MEDIA_RECORDING_CLASS, { room }, { order: "-n", limit: 1 }))[0];

  /** What cannot be recorded; also asked again once the row exists, for who enters meanwhile. */
  const checkRoom = async (room: string) => {
    const people = await d.inside(room);
    if (!people.length) {
      throw refuse(ZenithErrorCode.OBJECT_NOT_FOUND, "Nobody is in the room.", 404);
    }
    if (people.some((p) => p.e2ee)) {
      throw refuse(
        ZenithErrorCode.OPERATION_FORBIDDEN,
        "This room is encrypted end to end: a recording of it would only have noise.",
        403,
      );
    }
  };

  /** What is left to do with a recording, and what its row says after it. */
  const step = async (row: Row): Promise<Partial<Row>> => {
    const t = clock();
    const provider = d.provider();
    const recorder = provider?.id === row.server ? provider.recorder : undefined;
    const now = (await recorder?.list(row.room))?.find((r) => r.path.endsWith(row.storageKey));
    const known = now ? { egress: now.id } : {};
    if (now && now.state !== "done" && now.state !== "failed") {
      if (now.state === "saving") return { ...known, active: false, status: "saving" };
      if (row.stop || !(await d.inside(row.room)).length) {
        await recorder!.stop(now.id);
        return { ...known, active: false, status: "saving" };
      }
      return { ...known, status: now.state };
    }
    if (!now && t - row.startedAt < (recorder ? START_MS : LOST_MS)) return {};

    const over = (status: "ready" | "failed", change: Partial<Row>) => ({
      ...known,
      ...change,
      status,
      active: false,
      open: false,
      endedAt: row.endedAt ?? t,
      expiresAt: { __type: "Date", iso: iso(t + KEEP_MS) },
    });
    const storage = d.storage();
    if (!storage) throw new Error("the file storage is not there");
    if (row.discard || now?.state === "failed") {
      await storage.dropExternal(row.storageKey);
      return over("failed", { error: row.error ?? now?.error ?? "The recording was discarded." });
    }
    let saved: { size: number } | null;
    try {
      saved = await storage.adopt(row.storageKey, {
        name: row.file,
        contentType: "video/mp4",
        // Its owner only. Who else, they say, or the app, as with any other file.
        ACL: row.owner ? { [row.owner]: { r: true, w: true } } : {},
        ...(row.tenantId ? { tenantId: row.tenantId } : {}),
        metadata: {
          owner: row.owner ?? null,
          originalName: "call.mp4",
          mediaRoom: row.room,
          roomId: row.roomId,
          recordingId: row.objectId,
          startedAt: iso(row.startedAt),
          ...(now?.seconds !== undefined ? { seconds: now.seconds } : {}),
        },
      });
    } catch (e) {
      // A beforeSaveFile of the app refused it, and its content is gone. Anything else is tried again.
      if (!(e instanceof ZenithError) || e.httpStatus >= 500) throw e;
      return over("failed", { error: e.message });
    }
    return saved
      ? over("ready", {
        size: saved.size,
        ...(now?.seconds !== undefined ? { seconds: now.seconds } : {}),
      })
      : over("failed", { error: "The recorder left no file." });
  };

  /** Brings a recording up to date. One replica at a time. */
  const check = async (id: string) => {
    const t = clock();
    if (!await update(id, { busyUntil: t + LEASE_MS }, { open: true, busyUntil: { $lte: t } })) {
      return;
    }
    let change: Partial<Row> = {};
    try {
      const row = await read(id);
      if (row) change = await step(row);
    } finally {
      await update(id, { ...change, busyUntil: 0, checkAt: clock() + d.recheckMs() });
    }
  };

  return {
    check,
    /** What a check is due for. */
    due: async (limit: number): Promise<string[]> =>
      (await db.find(
        MEDIA_RECORDING_CLASS,
        { open: true, checkAt: { $lte: clock() } },
        { limit },
      )).map((r: Row) => r.objectId),
    /** The media server told something about the recordings of a room. */
    told: async (room: string) => {
      for (const r of await db.find(MEDIA_RECORDING_CLASS, { room, open: true })) {
        await check(r.objectId);
      }
    },
    active: async (room: string): Promise<boolean> => !!(await latest(room))?.active,

    async start(at: RecordedRoom, server: SfuProvider, owner?: string): Promise<MediaRecording> {
      const recorder = server.recorder;
      if (!recorder) {
        throw refuse(ZenithErrorCode.NOT_INITIALIZED, "This media server does not record.", 503);
      }
      const upload = await d.storage()?.externalUpload(".mp4");
      if (!upload) {
        throw refuse(
          ZenithErrorCode.NOT_INITIALIZED,
          "Recording needs the project's files in a bucket (files.s3).",
          503,
        );
      }
      await checkRoom(at.room);
      const t = clock();
      let row: Row | undefined;
      while (!row) {
        const last = await latest(at.room);
        if (last?.active) {
          if (!last.stop) return shown(last);
          throw refuse(
            ZenithErrorCode.DUPLICATE_REQUEST,
            "The last recording is still stopping. Try again in a moment.",
            409,
          );
        }
        const n = (last?.n ?? 0) + 1;
        const made: Row = {
          objectId: (await sha256Hex(`media-recording\0${at.room}\0${n}`)).slice(0, 32),
          ...at,
          n,
          server: server.id,
          status: "starting",
          active: true,
          open: true,
          storageKey: upload.key,
          file: `${randomHex(16)}_call.mp4`,
          ...(owner ? { owner } : {}),
          startedAt: t,
          checkAt: t + START_MS,
          busyUntil: 0,
        };
        try {
          await db.create(MEDIA_RECORDING_CLASS, made);
          row = made;
        } catch (e) {
          // Another was first: it is the latest now.
          if (!await read(made.objectId)) throw e;
        }
      }
      const { objectId } = row;
      try {
        await checkRoom(at.room);
        const { id } = await recorder.start(at.room, upload.to);
        await update(objectId, { egress: id, checkAt: clock() + d.recheckMs() });
        return shown({ ...row, egress: id });
      } catch (e) {
        // It may have started all the same (an answer that did not arrive): the checks look for it and stop it.
        await update(objectId, {
          status: "failed",
          active: false,
          stop: true,
          discard: true,
          error: e instanceof SfuError || e instanceof ZenithError
            ? e.message
            : "It did not start.",
        });
        throw e;
      }
    },

    /** Stops the recording of a room; null when there is none. */
    async stop(room: string, server: SfuProvider): Promise<MediaRecording | null> {
      const row = await latest(room);
      if (!row?.active) return null;
      // Written first: if the media server does not answer, the checks go on trying.
      await update(row.objectId, { stop: true, checkAt: 0 });
      const egress = (await read(row.objectId))?.egress;
      if (egress && server.id === row.server) {
        await server.recorder?.stop(egress);
        await update(row.objectId, { active: false, status: "saving" }, { active: true });
      }
      const now = await read(row.objectId);
      return now && shown(now);
    },

    /** The recordings of a room, the latest first: those that are files, and those of the last day that are not. */
    async list(room: string): Promise<MediaRecording[]> {
      const rows: Row[] = await db.find(MEDIA_RECORDING_CLASS, { room }, { limit: 100 });
      const files = await db.find("_File", { "metadata.mediaRoom": room }, {
        order: "-createdAt",
        limit: 100,
      });
      return [
        ...rows.filter((r) => r.status !== "ready").map(shown),
        // deno-lint-ignore no-explicit-any
        ...files.map((f: any): MediaRecording => ({
          recordingId: f.metadata.recordingId,
          status: "ready",
          file: f.name,
          ...(f.metadata.owner ? { owner: f.metadata.owner } : {}),
          startedAt: f.metadata.startedAt,
          endedAt: f.createdAt instanceof Date ? f.createdAt.toISOString() : f.createdAt,
          size: f.size,
          ...(f.metadata.seconds !== undefined ? { seconds: f.metadata.seconds } : {}),
        })),
      ].sort((a, b) => a.startedAt < b.startedAt ? 1 : -1).slice(0, 100);
    },

    /** A customer goes: what is being recorded stops, and with `erase` it is not kept. */
    async endTenant(tenantId: string, erase: boolean) {
      for (const r of await db.find(MEDIA_RECORDING_CLASS, { tenantId, open: true }) as Row[]) {
        await update(r.objectId, { stop: true, checkAt: 0, ...(erase ? { discard: true } : {}) });
        await check(r.objectId).catch((e) =>
          d.warn("a recording could not be stopped; trying again", e)
        );
      }
    },
  };
}
