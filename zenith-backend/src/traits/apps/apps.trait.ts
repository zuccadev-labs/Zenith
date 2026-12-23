/**
 * @module @zenith/traits/apps
 *
 * The catalogue of the ecosystem's apps and their releases, as Cloud Code functions: the index of syncbin's market
 * (`syncbin search`, `info`, `dev publish`) and where the `devices` piece takes the release it hands a computer.
 *
 * - **Apps** (`_App`): `appId` of one to three segments (`engine-hub`, `engines/engine-auth`, `ns/engine/feature`),
 *   `name`, `kind`, `description`, `repository`, `channels`, `tags`, `active`.
 * - **Releases** (`_AppRelease`): `(appId, version, platform, channel)` is unique; `artifactUrl` is `https://…` or an
 *   OCI reference (never `http://`), `sha256` is required. A release is a draft until published; it can roll out
 *   to a percentage of computers, set a minimum version, and be yanked.
 * - **Who.** Reading needs a session; creating, publishing and yanking need the permission `apps:publish` (RBAC:
 *   `superadmin`, `admin`, `developer` by default). `getLatestRelease` also accepts a computer's `deviceToken`.
 * - **Channels.** `stable` sees stable releases; `beta` sees stable and beta, and the newest wins. Only holders of
 *   `apps.betaRole` (default `beta-tester`, inherited roles included) get `beta`: anyone else asking for it is
 *   served `stable`, in `getLatestRelease` and in the releases update orders deliver.
 * - **Rollout.** Each computer falls in a stable bucket 0–99 per release (sha256 of release and computer) and gets it
 *   when the bucket is below `rolloutPercent`. Without a computer, only releases at 100 % count.
 * - **Audit.** Every change (create and update an app; create, publish, change and yank a release) appends one
 *   `_AppEvent` row: action, app, release, who (`by`: user id, or `master`) and the fields it set. Releases also keep
 *   `publishedBy` and `yankedBy`. `listAppEvents` reads the trail; nothing updates or deletes it.
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { can, registerPermissions } from "../../security/permissions.ts";
import { permissionsFor } from "../rbac/rbac.trait.ts";

registerPermissions([
  { name: "apps:read", description: "Ver el catálogo de apps y releases" },
  { name: "apps:publish", description: "Crear apps y publicar, cambiar o retirar releases" },
]);

export const APP_CLASS = "_App";
export const RELEASE_CLASS = "_AppRelease";
export const EVENT_CLASS = "_AppEvent";
export const APP_ID = /^[a-z0-9._-]+(\/[a-z0-9._-]+){0,2}$/;
export const KINDS = [
  "product",
  "desktop",
  "engine",
  "feature",
  "service",
  "mobile",
  "other",
  "cli",
  "plugin",
  "app-plugin",
] as const;
export const CHANNELS = ["stable", "beta"] as const;
const PLATFORM = /^(any|[a-z0-9]+-[a-z0-9_]+)$/;
const VERSION = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
const SHA256 = /^[0-9a-f]{64}$/;
const OCI_REF = /^[a-z0-9.-]+(:\d+)?\/[a-z0-9._/-]+(:[A-Za-z0-9._-]+|@sha256:[0-9a-f]{64})$/;
const TAG = /^[a-z0-9-]{1,32}$/;

type Doc = Record<string, any>;

export const bad = (msg: string) => new ZenithError(ZenithErrorCode.VALIDATION_ERROR, msg, 400);
export const forbidden = (msg: string) =>
  new ZenithError(ZenithErrorCode.OPERATION_FORBIDDEN, msg, 403);
export const notFound = (msg: string) =>
  new ZenithError(ZenithErrorCode.OBJECT_NOT_FOUND, msg, 404);
export const str = (v: unknown, max = 255) =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined;

/** Semver order (pre-releases before their release; build metadata ignored). */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [core, pre] = v.split("+")[0].split(/-(.*)/s);
    return { nums: core.split(".").map(Number), pre: pre ?? "" };
  };
  const x = split(a), y = split(b);
  for (let i = 0; i < 3; i++) {
    if (x.nums[i] !== y.nums[i]) return (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
  }
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1;
  if (!y.pre) return -1;
  return x.pre < y.pre ? -1 : 1;
}

/** The stable bucket 0–99 of a computer for a release. */
export async function bucketOf(releaseId: string, deviceKey: string): Promise<number> {
  const d = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${releaseId}:${deviceKey}`)),
  );
  return ((d[0] << 8) | d[1]) % 100;
}

export const publicApp = (a: Doc) => ({
  objectId: a.objectId,
  appId: a.appId,
  name: a.name,
  kind: a.kind,
  description: a.description ?? "",
  repository: a.repository ?? "",
  channels: a.channels ?? ["stable"],
  active: a.active !== false,
  tags: a.tags ?? [],
  createdBy: a.createdBy ?? null,
  createdAt: a.createdAt,
  updatedAt: a.updatedAt,
});

export const publicRelease = (r: Doc) => ({
  releaseId: r.objectId,
  appId: r.appId,
  version: r.version,
  platform: r.platform,
  channel: r.channel,
  artifactUrl: r.artifactUrl,
  artifactKind: r.artifactKind,
  sha256: r.sha256,
  size: r.size ?? null,
  signature: r.signature ?? null,
  signingKeyId: r.signingKeyId ?? null,
  notes: r.notes ?? null,
  status: r.status,
  yanked: r.yanked === true,
  rolloutPercent: r.rolloutPercent ?? 100,
  minVersion: r.minVersion ?? null,
  publishedAt: r.publishedAt ?? null,
  publishedBy: r.publishedBy ?? null,
  yankedBy: r.yankedBy ?? null,
  createdBy: r.createdBy ?? null,
  createdAt: r.createdAt,
});

export const publicEvent = (e: Doc) => ({
  eventId: e.objectId,
  action: e.action,
  appId: e.appId,
  releaseId: e.releaseId ?? null,
  version: e.version ?? null,
  platform: e.platform ?? null,
  channel: e.channel ?? null,
  by: e.by ?? null,
  changes: e.changes ?? {},
  createdAt: e.createdAt,
});

const page = (p: Doc, max: number) => {
  const pageSize = Math.min(Math.max(Number(p.pageSize) || 50, 1), max);
  const pageNo = Math.max(Number(p.page) || 1, 1);
  return { pageSize, skip: (pageNo - 1) * pageSize };
};

export interface AppsConfig {
  /** Extra `_Role` names that may publish, besides holders of `apps:publish` (RBAC). Default none. */
  readonly publishers?: string[];
  /** The `_Role` whose holders see the `beta` channel. Default {@link DEFAULT_BETA_ROLE}. */
  readonly betaRole?: string;
}

/** The `_Role` that sees the `beta` channel when `apps.betaRole` is not set. */
export const DEFAULT_BETA_ROLE = "beta-tester";
const ROLE_NAME = /^[A-Za-z0-9_-]{1,128}$/;

export const AppsTrait = createTraitDescriptor({
  name: "ZenithApps",
  provides: ["apps-catalog"],
  consumes: ["db", "cloud", "authentication"],
  summary: "Catálogo de apps y releases (market de syncbin y actualizaciones de equipos)",
  create: (deps: Record<string, any>) => {
    const caps = (deps.traits ?? deps) as Record<string, any>;
    const db = caps["db"];
    let publishers: string[] = [];
    let betaRole = DEFAULT_BETA_ROLE;

    const rolesOf = async (req: Doc): Promise<string[]> => {
      if (Array.isArray(req?.user?.roles)) return req.user.roles.map(String);
      const id = req?.user?.objectId;
      return id ? (await caps["authentication"]?.resolveUserRoles?.(id).catch(() => [])) ?? [] : [];
    };
    /** The roles of a user by id (a computer's owner); none when they cannot be read (fewer roles, less access). */
    const rolesOfUser = async (userId: unknown): Promise<string[]> =>
      typeof userId === "string" && userId
        ? (await caps["authentication"]?.resolveUserRoles?.(userId).catch(() => [])) ?? []
        : [];
    /**
     * The channel a user is served: `beta` only when asked for and the user holds `apps.betaRole`; `stable`
     * otherwise. `roles`, when given, are the user's already resolved.
     */
    const channelFor = async (
      userId: string | undefined,
      channel: string,
      roles?: string[],
    ): Promise<string> => {
      if (channel !== "beta") return "stable";
      const held = roles ?? await rolesOfUser(userId);
      return held.map((r) => String(r).replace(/^role:/, "")).includes(betaRole)
        ? "beta"
        : "stable";
    };
    /** Publishing needs `apps:publish` (RBAC), or one of `apps.publishers` if that list is set. */
    const mustPublish = async (req: Doc) => {
      if (req?.master) return;
      const roles = await rolesOf(req);
      if (roles.some((r) => publishers.includes(r))) return;
      if (!can(await permissionsFor(caps, roles), "apps:publish")) {
        throw forbidden("Publishing needs the permission apps:publish.");
      }
    };
    const appOf = async (appId: unknown) => {
      if (typeof appId !== "string" || !APP_ID.test(appId)) {
        throw bad("appId: 1-3 segments of [a-z0-9._-].");
      }
      const a = await db.findOne(APP_CLASS, { appId });
      if (!a) throw notFound(`App ${appId} not found.`);
      return a;
    };
    /** Who acted: the user's id, `master` for the master key, otherwise null. */
    const actor = (req: Doc): string | null =>
      req?.user?.objectId ?? (req?.master ? "master" : null);
    /** Appends one audit row; the trail is never updated or deleted. */
    const audit = (req: Doc, action: string, at: Doc, changes: Doc = {}) =>
      db.create(EVENT_CLASS, {
        action,
        appId: at.appId,
        ...(at.objectId && at.version
          ? {
            releaseId: at.objectId,
            version: at.version,
            platform: at.platform,
            channel: at.channel,
          }
          : {}),
        by: actor(req),
        changes,
      });
    const releaseOf = async (id: unknown) => {
      const r = typeof id === "string" && id ? await db.read(RELEASE_CLASS, id) : null;
      if (!r) throw notFound("Release not found.");
      return r;
    };

    /**
     * The newest published, not yanked release of `appId` for `channel` and `platform` (`any` matches every
     * platform). With `deviceKey`, the rollout bucket decides; without it, only releases at 100 % count. With
     * `ignoreRollout`, an explicit update order takes any published release.
     */
    const latest = async (
      appId: string,
      channel: string,
      platform: string | undefined,
      deviceKey?: string,
      ignoreRollout = false,
    ): Promise<Doc | null> => {
      const channels = channel === "beta" ? ["stable", "beta"] : ["stable"];
      const rows: Doc[] = await db.find(RELEASE_CLASS, { appId, status: "published" }, {
        limit: 5000,
      });
      let best: Doc | null = null;
      for (const r of rows) {
        if (r.yanked || !channels.includes(r.channel)) continue;
        if (platform && r.platform !== "any" && r.platform !== platform) continue;
        const pct = r.rolloutPercent ?? 100;
        if (!ignoreRollout && pct < 100) {
          if (!deviceKey || (await bucketOf(r.objectId, deviceKey)) >= pct) continue;
        }
        if (!best || compareVersions(r.version, best.version) > 0) best = r;
      }
      return best;
    };

    const api = {
      configure: (c: AppsConfig = {}) => {
        if (c.publishers) publishers = c.publishers.map(String);
        if (c.betaRole !== undefined) {
          if (typeof c.betaRole !== "string" || !ROLE_NAME.test(c.betaRole)) {
            throw new Error("apps.betaRole must be a _Role name ([A-Za-z0-9_-], up to 128).");
          }
          betaRole = c.betaRole;
        }
      },
      /** The `_Role` that sees `beta` (`apps.betaRole`). */
      betaRole: () => betaRole,
      channelFor,
      latest,
      release: (id: string) => db.read(RELEASE_CLASS, id),
      /** A published release of `appId` with this version for the platform (or `any`), if any. */
      byVersion: async (appId: string, version: string, channel: string, platform?: string) => {
        const rows: Doc[] = await db.find(RELEASE_CLASS, { appId, version, status: "published" }, {
          limit: 50,
        });
        return rows.find((r) =>
          !r.yanked && (r.channel === channel || r.channel === "stable") &&
          (!platform || r.platform === "any" || r.platform === platform)
        ) ?? null;
      },
      startBackground: () =>
        ensureIndexes(db, "apps", [
          [APP_CLASS, { appId: 1 }, { unique: true }],
          [RELEASE_CLASS, { appId: 1, version: 1, platform: 1, channel: 1 }, { unique: true }],
        ]),
    };

    const cloud = caps["cloud"];
    const user = { requireUser: true };

    cloud.define("listApps", async (req: Doc) => {
      const p = req.params ?? {};
      if (p.kind !== undefined && !(KINDS as readonly string[]).includes(p.kind)) {
        throw bad("kind: unknown kind.");
      }
      const q = str(p.q, 100)?.toLowerCase();
      let rows: Doc[] = await db.find(APP_CLASS, p.kind ? { kind: p.kind } : {}, { limit: 5000 });
      if (q) {
        rows = rows.filter((a) =>
          [a.appId, a.name, a.description, ...(a.tags ?? [])].some((v) =>
            typeof v === "string" && v.toLowerCase().includes(q)
          )
        );
      }
      rows.sort((a, b) => String(a.appId).localeCompare(String(b.appId)));
      const { pageSize, skip } = page(p, 100);
      return { results: rows.slice(skip, skip + pageSize).map(publicApp), total: rows.length };
    }, user);

    cloud.define("getApp", async (req: Doc) => {
      const a = await appOf(req.params?.appId);
      const rows: Doc[] = await db.find(RELEASE_CLASS, { appId: a.appId, status: "published" }, {
        limit: 5000,
      });
      const latestBy: Record<string, Doc> = {};
      for (const r of rows) {
        if (r.yanked || (r.rolloutPercent ?? 100) < 100) continue;
        const k = `${r.channel}:${r.platform}`;
        if (!latestBy[k] || compareVersions(r.version, latestBy[k].version) > 0) latestBy[k] = r;
      }
      return {
        app: publicApp(a),
        latest: Object.fromEntries(Object.entries(latestBy).map(([k, r]) => [k, publicRelease(r)])),
      };
    }, user);

    cloud.define("listAppReleases", async (req: Doc) => {
      const a = await appOf(req.params?.appId);
      const rows: Doc[] = await db.find(RELEASE_CLASS, { appId: a.appId }, { limit: 5000 });
      rows.sort((x, y) =>
        compareVersions(y.version, x.version) || String(y.createdAt).localeCompare(x.createdAt)
      );
      const { pageSize, skip } = page(req.params ?? {}, 100);
      return { results: rows.slice(skip, skip + pageSize).map(publicRelease), total: rows.length };
    }, user);

    const appFields = (p: Doc, creating: boolean) => {
      const out: Doc = {};
      const name = str(p.name, 120);
      if (creating && !name) throw bad("name is required.");
      if (name) out.name = name;
      if (p.kind !== undefined || creating) {
        if (!(KINDS as readonly string[]).includes(p.kind)) {
          throw bad(`kind: one of ${KINDS.join(", ")}.`);
        }
        out.kind = p.kind;
      }
      if (p.description !== undefined) out.description = String(p.description).slice(0, 2000);
      if (p.repository !== undefined) {
        const r = String(p.repository);
        if (r && !/^https:\/\//.test(r)) throw bad("repository: an https:// URL.");
        out.repository = r;
      }
      if (p.channels !== undefined) {
        if (
          !Array.isArray(p.channels) ||
          p.channels.some((c: unknown) => !(CHANNELS as readonly unknown[]).includes(c))
        ) {
          throw bad("channels: stable and/or beta.");
        }
        out.channels = [...new Set(p.channels)];
      }
      if (p.tags !== undefined) {
        if (
          !Array.isArray(p.tags) || p.tags.length > 16 ||
          p.tags.some((t: unknown) => typeof t !== "string" || !TAG.test(t))
        ) {
          throw bad("tags: up to 16, lowercase letters, digits and dashes.");
        }
        out.tags = p.tags;
      }
      if (!creating && p.active !== undefined) out.active = p.active === true;
      return out;
    };

    cloud.define("createApp", async (req: Doc) => {
      await mustPublish(req);
      const p = req.params ?? {};
      if (typeof p.appId !== "string" || !APP_ID.test(p.appId)) {
        throw bad("appId: 1-3 segments of [a-z0-9._-].");
      }
      if (await db.findOne(APP_CLASS, { appId: p.appId })) {
        throw new ZenithError(
          ZenithErrorCode.DUPLICATE_VALUE,
          `App ${p.appId} already exists.`,
          400,
        );
      }
      const created = await db.create(APP_CLASS, {
        appId: p.appId,
        channels: ["stable"],
        tags: [],
        active: true,
        ...appFields(p, true),
        createdBy: actor(req),
      });
      await audit(req, "app.create", created, appFields(p, true));
      return { app: publicApp(created) };
    }, user);

    cloud.define("updateApp", async (req: Doc) => {
      await mustPublish(req);
      const a = await appOf(req.params?.appId);
      const changes = appFields(req.params ?? {}, false);
      await db.update(APP_CLASS, a.objectId, changes);
      await audit(req, "app.update", a, changes);
      return { app: publicApp(await db.read(APP_CLASS, a.objectId)) };
    }, user);

    cloud.define("createAppRelease", async (req: Doc) => {
      await mustPublish(req);
      const p = req.params ?? {};
      const a = await appOf(p.appId);
      if (typeof p.version !== "string" || !VERSION.test(p.version)) {
        throw bad("version: semver (1.2.3).");
      }
      if (typeof p.platform !== "string" || !PLATFORM.test(p.platform)) {
        throw bad("platform: <os>-<arch> or any.");
      }
      const channel = p.channel ?? "stable";
      if (!(CHANNELS as readonly string[]).includes(channel)) throw bad("channel: stable or beta.");
      const url = typeof p.artifactUrl === "string" ? p.artifactUrl.trim() : "";
      const kind = url.startsWith("https://")
        ? "https"
        : OCI_REF.test(url) || url.startsWith("oci-layout://")
        ? "oci"
        : null;
      if (!kind) {
        throw bad("artifactUrl: https://… or an OCI reference (registry/repo:tag or @sha256:…).");
      }
      const sha = typeof p.sha256 === "string"
        ? p.sha256.replace(/^sha256:/, "").toLowerCase()
        : "";
      if (!SHA256.test(sha)) throw bad("sha256: 64 hex characters.");
      const rollout = p.rolloutPercent === undefined ? 100 : Number(p.rolloutPercent);
      if (!Number.isInteger(rollout) || rollout < 0 || rollout > 100) {
        throw bad("rolloutPercent: 0-100.");
      }
      if (
        p.minVersion !== undefined &&
        (typeof p.minVersion !== "string" || !VERSION.test(p.minVersion))
      ) {
        throw bad("minVersion: semver.");
      }
      const key = { appId: a.appId, version: p.version, platform: p.platform, channel };
      if (await db.findOne(RELEASE_CLASS, key)) {
        throw new ZenithError(ZenithErrorCode.DUPLICATE_VALUE, "That release already exists.", 400);
      }
      const publish = p.publish === true;
      const created = await db.create(RELEASE_CLASS, {
        ...key,
        artifactUrl: url,
        artifactKind: kind,
        sha256: sha,
        ...(p.size !== undefined ? { size: Number(p.size) } : {}),
        ...(str(p.signature, 512) ? { signature: str(p.signature, 512) } : {}),
        ...(str(p.signingKeyId, 128) ? { signingKeyId: str(p.signingKeyId, 128) } : {}),
        ...(p.notes !== undefined ? { notes: String(p.notes).slice(0, 4000) } : {}),
        ...(p.minVersion ? { minVersion: p.minVersion } : {}),
        rolloutPercent: rollout,
        status: publish ? "published" : "draft",
        yanked: false,
        ...(publish ? { publishedAt: new Date().toISOString(), publishedBy: actor(req) } : {}),
        createdBy: actor(req),
      });
      await audit(req, publish ? "release.create+publish" : "release.create", created, {
        artifactUrl: url,
        sha256: sha,
        rolloutPercent: rollout,
      });
      return { success: true, release: publicRelease(created) };
    }, user);

    cloud.define("publishAppRelease", async (req: Doc) => {
      await mustPublish(req);
      const p = req.params ?? {};
      const r = await releaseOf(p.releaseId);
      if (r.yanked) throw bad("A yanked release cannot be published.");
      const patch: Doc = {};
      if (r.status !== "published") {
        Object.assign(patch, {
          status: "published",
          publishedAt: new Date().toISOString(),
          publishedBy: actor(req),
        });
      }
      if (p.rolloutPercent !== undefined) {
        const v = Number(p.rolloutPercent);
        if (!Number.isInteger(v) || v < 0 || v > 100) throw bad("rolloutPercent: 0-100.");
        patch.rolloutPercent = v;
      }
      if (p.minVersion !== undefined) {
        if (
          p.minVersion !== null && (typeof p.minVersion !== "string" || !VERSION.test(p.minVersion))
        ) {
          throw bad("minVersion: semver or null.");
        }
        patch.minVersion = p.minVersion;
      }
      if (p.notes !== undefined) {
        patch.notes = p.notes === null ? null : String(p.notes).slice(0, 4000);
      }
      await db.update(RELEASE_CLASS, r.objectId, patch);
      const { publishedBy: _by, ...changes } = patch;
      await audit(req, r.status !== "published" ? "release.publish" : "release.update", r, changes);
      return { release: publicRelease(await db.read(RELEASE_CLASS, r.objectId)) };
    }, user);

    cloud.define("yankAppRelease", async (req: Doc) => {
      await mustPublish(req);
      const r = await releaseOf(req.params?.releaseId);
      const reason = str(req.params?.reason, 500);
      await db.update(RELEASE_CLASS, r.objectId, {
        yanked: true,
        yankedAt: new Date().toISOString(),
        yankedBy: actor(req),
        ...(reason ? { yankReason: reason } : {}),
      });
      await audit(req, "release.yank", r, reason ? { reason } : {});
      return { release: publicRelease(await db.read(RELEASE_CLASS, r.objectId)) };
    }, user);

    // The audit trail of the catalogue, newest first. Publishers only: it names who did what.
    cloud.define("listAppEvents", async (req: Doc) => {
      await mustPublish(req);
      const p = req.params ?? {};
      const where: Doc = {};
      if (p.appId !== undefined) where.appId = (await appOf(p.appId)).appId;
      if (p.releaseId !== undefined) where.releaseId = (await releaseOf(p.releaseId)).objectId;
      const { pageSize, skip } = page(p, 200);
      const rows: Doc[] = await db.find(EVENT_CLASS, where, {
        order: "-createdAt",
        limit: pageSize,
        skip,
      });
      return { events: rows.map(publicEvent) };
    }, user);

    // A user with a session, or a computer with its device token (devices piece): the computer's platform and
    // rollout bucket decide.
    cloud.define("getLatestRelease", async (req: Doc) => {
      const p = req.params ?? {};
      let platform = str(p.platform, 40);
      let deviceKey: string | undefined;
      /** Whose roles decide the channel when a computer asks: its owner. */
      let owner: string | undefined;
      let channel = p.channel ?? "stable";
      if (typeof p.deviceToken === "string" && p.deviceToken) {
        const device = await caps["devices"]?.deviceFromToken?.(p.deviceToken);
        if (!device) {
          throw new ZenithError(
            ZenithErrorCode.INVALID_SESSION_TOKEN,
            "Invalid device token.",
            400,
          );
        }
        platform = `${device.platform}-${device.arch}`;
        deviceKey = device.objectId;
        owner = typeof device.owner === "string" ? device.owner : undefined;
        if (p.channel === undefined) {
          channel = (device.apps ?? []).find((x: Doc) => x.appId === p.appId)?.channel ?? "stable";
        }
      } else if (!req.user?.objectId && !req.master) {
        throw new ZenithError(
          ZenithErrorCode.INVALID_SESSION_TOKEN,
          "Sign in or send a device token.",
          400,
        );
      }
      if (!(CHANNELS as readonly string[]).includes(channel)) throw bad("channel: stable or beta.");
      const a = await appOf(p.appId);
      // `beta` only for holders of apps.betaRole: the computer's owner, or the signed-in user. The master key is the
      // server and gets what it asks for.
      const served = req.master && !owner
        ? channel
        : await channelFor(owner, channel, owner ? undefined : await rolesOf(req));
      const r = await latest(a.appId, served, platform, deviceKey);
      const current = typeof p.currentVersion === "string" && VERSION.test(p.currentVersion)
        ? p.currentVersion
        : null;
      return {
        release: r ? publicRelease(r) : null,
        channel: served,
        updateAvailable: !!r && (!current || compareVersions(r.version, current) > 0),
        mandatory: !!r?.minVersion && !!current && compareVersions(current, r.minVersion) < 0,
      };
    }, { public: true });

    return { "apps-catalog": api };
  },
});
