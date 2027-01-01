/**
 * @module @zenith/traits/apps/devices
 *
 * Each user's computers and remote update orders, as Cloud Code functions (engine-hub's device registry):
 *
 * - **Computers** (`_Device`): `registerDevice` (with the user's session) creates or updates one per `deviceId` and
 *   returns a `dvt_…` token **once**; only its sha256 is kept, and registering again rotates it. At most 50 active
 *   computers per user. The token is valid only for `deviceHeartbeat`, `pullUpdateCommands`, `reportUpdateCommand`
 *   and `getLatestRelease`; a revoked or unknown token is 209,
 *   and the one a revocation ended carries `reason: "device_revoked"`.
 * - **Orders** (`_UpdateCommand`): `requestAppUpdate` creates one per targeted computer with a `batchId` and cancels
 *   that computer's unstarted order for the same app. Targets: `deviceObjectIds`, `allDevices`, `userId`, or an
 *   audience (`roles` and/or `segments`: the computers of their users; managers only). The heartbeat delivers them with the release resolved from
 *   the `apps` catalogue; the computer reports `running`, `succeeded`, `failed` or `rolled_back`.
 *
 * ```
 * pending ──> delivered ──> running ──> succeeded | failed | rolled_back
 *    └────────────┴──> cancelled (owner, revocation, replacement, 7 days without starting)
 * ```
 *
 * Users see and act on their own computers; holders of `devices:manage` (and `devices:read` for listing) on
 * everyone's (RBAC: `superadmin`, `admin`, `support` by default).
 */
import { createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import { ensureIndexes } from "../../core/gates.ts";
import { findPage } from "../../core/trait-utils.ts";
import { can, registerPermissions } from "../../security/permissions.ts";
import { permissionsFor } from "../rbac/rbac.trait.ts";

registerPermissions([
  {
    name: "devices:read",
    description: "Ver los equipos y las órdenes de actualización de todos los usuarios",
  },
  {
    name: "devices:manage",
    description: "Pedir, cancelar y revocar en los equipos de todos los usuarios",
  },
]);
import { encodeBase64Url } from "@std/encoding/base64url";
import { APP_ID, bad, CHANNELS, forbidden, notFound, publicRelease, str } from "./apps.trait.ts";
import { resolveAudience } from "../users/audience.ts";

export const DEVICE_CLASS = "_Device";
export const COMMAND_CLASS = "_UpdateCommand";
export const MAX_DEVICES_PER_USER = 50;
const MAX_DELIVERIES = 5;
const EXPIRE_MS = 7 * 24 * 3600 * 1000;
const ONLINE_MS = 15 * 60 * 1000;
const OPEN = ["pending", "delivered"];
const FINAL = ["succeeded", "failed", "rolled_back", "cancelled"];
const REPORTABLE = ["running", "succeeded", "failed", "rolled_back"];
const DEVICE_ID = /^[A-Za-z0-9._:-]{4,96}$/;
const OS = /^[a-z0-9]{2,16}$/;
const ARCH = /^[a-z0-9_]{2,16}$/;
const VERSION = /^\d+(\.\d+){0,3}(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

type Doc = Record<string, any>;

const sha256Hex = async (s: string) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s))),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
/** The mark is in the text too: engine-auth passes on only `code` and `error`. */
const deviceDenied = (revoked: boolean) =>
  new ZenithError(
    ZenithErrorCode.INVALID_SESSION_TOKEN,
    `${revoked ? "device_revoked: " : ""}Invalid device token.`,
    400,
    revoked ? { reason: "device_revoked" } : undefined,
  );
const now = () => new Date().toISOString();

/** Installed apps as sent by a computer: `[{appId, version, channel?}]`, at most 100. */
function installed(v: unknown): Doc[] {
  if (!Array.isArray(v) || v.length > 100) {
    throw bad("apps: a list of at most 100 {appId, version, channel?}.");
  }
  return v.map((a: Doc) => {
    if (!a || typeof a.appId !== "string" || !APP_ID.test(a.appId)) {
      throw bad("apps[].appId: 1-3 segments.");
    }
    if (typeof a.version !== "string" || a.version.length > 64 || !VERSION.test(a.version)) {
      throw bad("apps[].version: a version.");
    }
    if (a.channel !== undefined && !(CHANNELS as readonly string[]).includes(a.channel)) {
      throw bad("apps[].channel: stable or beta.");
    }
    return { appId: a.appId, version: a.version, ...(a.channel ? { channel: a.channel } : {}) };
  });
}

export const publicDevice = (d: Doc) => ({
  objectId: d.objectId,
  deviceId: d.deviceId,
  name: d.name,
  platform: d.platform,
  arch: d.arch,
  osVersion: d.osVersion ?? null,
  hostname: d.hostname ?? null,
  agent: d.agent ?? null,
  surface: d.surface ?? "desktop",
  apps: d.apps ?? [],
  status: d.revoked ? "revoked" : d.state ?? "idle",
  statusMessage: d.statusMessage ?? null,
  online: !d.revoked && !!d.lastSeenAt && Date.now() - Date.parse(d.lastSeenAt) < ONLINE_MS,
  lastSeenAt: d.lastSeenAt ?? null,
  revoked: d.revoked === true,
  createdAt: d.createdAt,
});

export const commandRow = (c: Doc, deviceName?: string | null) => ({
  objectId: c.objectId,
  batchId: c.batchId ?? null,
  deviceObjectId: c.deviceObjectId ?? null,
  deviceName: deviceName ?? c.deviceName ?? null,
  appId: c.appId,
  channel: c.channel,
  status: c.status,
  progress: c.progress ?? 0,
  message: c.message ?? null,
  error: c.error ?? null,
  note: c.note ?? null,
  targetVersion: c.targetVersion ?? null,
  installedVersion: c.installedVersion ?? null,
  deliveredRelease: c.deliveredRelease ?? null,
  attempts: c.deliveries ?? 0,
  createdAt: c.createdAt,
  deliveredAt: c.deliveredAt ?? null,
  finishedAt: c.finishedAt ?? null,
});

export interface DevicesConfig {
  /** Extra `_Role` names that act on every user's computers, besides holders of `devices:manage`. Default none. */
  readonly managers?: string[];
}

export const DevicesTrait = createTraitDescriptor({
  name: "ZenithDevices",
  provides: ["devices"],
  consumes: ["db", "cloud", "apps-catalog", "authentication"],
  // Optional: update orders to the users of a segment.
  tags: ["uses:segmentation"],
  summary:
    "Equipos de cada usuario y órdenes de actualización remota (registro de dispositivos de engine-hub)",
  create: (deps: Record<string, any>) => {
    const caps = (deps.traits ?? deps) as Record<string, any>;
    const db = caps["db"];
    const catalog = () => caps["apps-catalog"];
    let managers: string[] = [];

    const userId = (req: Doc): string => {
      const id = req?.user?.objectId;
      if (!id) throw new ZenithError(ZenithErrorCode.INVALID_SESSION_TOKEN, "Sign in.", 400);
      return id;
    };
    /** Whether the caller acts on every user's computers: `devices:manage` (or `devices:read` for reading). */
    const mayAll = async (req: Doc, wanted = "devices:manage") => {
      if (req?.master) return true;
      const roles: string[] = Array.isArray(req?.user?.roles)
        ? req.user.roles.map(String)
        : (await caps["authentication"]?.resolveUserRoles?.(req?.user?.objectId).catch(() => [])) ??
          [];
      if (roles.some((r) => managers.includes(r))) return true;
      return can(await permissionsFor(caps, roles), wanted);
    };
    const isManager = (req: Doc) => mayAll(req);
    const ownDevice = async (req: Doc, id: unknown) => {
      const d = typeof id === "string" && id ? await db.read(DEVICE_CLASS, id) : null;
      if (!d || (d.owner !== userId(req) && !(await isManager(req)))) {
        throw notFound("Device not found.");
      }
      return d;
    };
    const fromToken = async (token: unknown): Promise<Doc | null> => {
      if (typeof token !== "string" || !token.startsWith("dvt_")) return null;
      const d = await db.findOne(DEVICE_CLASS, { tokenHash: await sha256Hex(token) });
      return d && !d.revoked ? d : null;
    };
    /** The computer of a token; 209 without one, with `reason: "device_revoked"` only for the token a revocation ended. */
    const deviceOfToken = async (token: unknown): Promise<Doc> => {
      const d = await fromToken(token);
      if (d) return d;
      throw deviceDenied(
        typeof token === "string" && token.startsWith("dvt_") &&
          !!(await db.findOne(DEVICE_CLASS, { revokedTokenHash: await sha256Hex(token) })),
      );
    };
    const deviceOf = (req: Doc) => deviceOfToken(req?.params?.deviceToken);
    const finish = (status: string) => (FINAL.includes(status) ? { finishedAt: now() } : {});
    /**
     * The ids of the users holding any of `roles` (inherited roles included) or in any of `segments` (segmentation
     * piece). Each list has 1 to 50 names (users/audience.ts); segments without the piece are a 400.
     */
    const audienceOf = (roles: unknown, segments: unknown) =>
      resolveAudience(db, caps["segmentation"], roles, segments);

    /** The open orders that match, the oldest first. */
    const openOrders = (where: Doc): Promise<Doc[]> =>
      db.find(COMMAND_CLASS, { ...where, status: { $in: OPEN } }, {
        order: "createdAt",
        limit: 500,
      });

    /** Resolves and hands over this computer's open orders: `delivered`, with their release, or failed/expired. */
    const deliver = async (d: Doc): Promise<Doc[]> => {
      const out: Doc[] = [];
      for (const c of await openOrders({ deviceObjectId: d.objectId })) {
        if (c.status === "pending" && Date.now() - Date.parse(c.createdAt) > EXPIRE_MS) {
          await db.update(COMMAND_CLASS, c.objectId, {
            status: "cancelled",
            message: "expired",
            finishedAt: now(),
          });
          continue;
        }
        if ((c.deliveries ?? 0) >= MAX_DELIVERIES) {
          await db.update(COMMAND_CLASS, c.objectId, {
            status: "failed",
            error: "Not started after 5 deliveries.",
            finishedAt: now(),
          });
          continue;
        }
        const platform = `${d.platform}-${d.arch}`;
        // `beta` only while the computer's owner holds apps.betaRole (checked at each delivery, so a role taken
        // away stops it); otherwise the order resolves on stable. An order the master key asked for gets its channel.
        const ownerChannel = async (wanted: string) =>
          c.byMaster ? wanted : (await catalog()?.channelFor?.(d.owner, wanted)) ?? wanted;
        const channel = await ownerChannel(c.channel);
        let release: Doc | null = null;
        if (c.releaseId) {
          release = await catalog()?.release(c.releaseId);
          // An explicit beta release follows the same rule: never to a computer whose owner is not a beta tester.
          if (release?.channel === "beta" && (await ownerChannel("beta")) !== "beta") {
            await db.update(COMMAND_CLASS, c.objectId, {
              status: "failed",
              error:
                "The release is on the beta channel and the computer's owner is not a beta tester.",
              finishedAt: now(),
            });
            continue;
          }
        } else if (c.targetVersion) {
          release = await catalog()?.byVersion(c.appId, c.targetVersion, channel, platform);
        } else release = await catalog()?.latest(c.appId, channel, platform, d.objectId, true);
        if (!release || release.yanked || release.status !== "published") {
          await db.update(COMMAND_CLASS, c.objectId, {
            status: "failed",
            error: release?.yanked ? "The release was yanked." : "No release for this computer.",
            finishedAt: now(),
          });
          continue;
        }
        const r = publicRelease(release);
        const delivered = {
          releaseId: r.releaseId,
          version: r.version,
          platform: r.platform,
          artifactUrl: r.artifactUrl,
          artifactKind: r.artifactKind,
          sha256: r.sha256,
          signature: r.signature,
          notes: r.notes,
        };
        await db.update(COMMAND_CLASS, c.objectId, {
          status: "delivered",
          deliveredRelease: delivered,
          deliveredAt: now(),
          deliveries: (c.deliveries ?? 0) + 1,
        });
        out.push({
          commandId: c.objectId,
          appId: c.appId,
          channel: c.channel,
          status: "delivered",
          note: c.note ?? null,
          release: delivered,
        });
      }
      return out;
    };

    const api = {
      configure: (c: DevicesConfig = {}) => {
        if (c.managers) managers = c.managers.map(String);
      },
      /** The active computer of a `dvt_` token, for `getLatestRelease` (apps piece). */
      deviceFromToken: deviceOfToken,
      /**
       * Every user's computers, for the admin piece (which checks `devices:read`): optionally only those of `owners`,
       * with `appId` installed, or revoked too; the most recent contact first. With `appId`, each row carries that
       * app's `installedVersion` and `channel`.
       */
      list: async (f: {
        owners?: string[];
        appId?: string;
        includeRevoked?: boolean;
        skip?: number;
        limit?: number;
      } = {}) => {
        const where: Record<string, unknown> = {
          ...(f.owners ? { owner: { $in: f.owners } } : {}),
          ...(f.includeRevoked ? {} : { revoked: { $ne: true } }),
          ...(f.appId ? { "apps.appId": f.appId } : {}),
        };
        const { results: rows, total } = await findPage(db, DEVICE_CLASS, where, "-lastSeenAt", {
          skip: Math.max(f.skip ?? 0, 0),
          limit: Math.min(Math.max(f.limit ?? 50, 1), 200),
        });
        const names = new Map<string, Doc | null>();
        const results = [];
        for (const d of rows) {
          if (!names.has(d.owner)) {
            names.set(d.owner, await db.read("_User", d.owner).catch(() => null));
          }
          const u = names.get(d.owner);
          const app = f.appId ? (d.apps ?? []).find((a: Doc) => a.appId === f.appId) : undefined;
          results.push({
            ...publicDevice(d),
            owner: { userId: d.owner, username: u?.username ?? null, email: u?.email ?? null },
            ...(app ? { installedVersion: app.version, channel: app.channel ?? "stable" } : {}),
          });
        }
        return { results, total };
      },
      startBackground: () =>
        ensureIndexes(db, "devices", [
          [DEVICE_CLASS, { owner: 1, deviceId: 1 }, { unique: true }],
          [DEVICE_CLASS, { tokenHash: 1 }],
          [DEVICE_CLASS, { revokedTokenHash: 1 }],
          [COMMAND_CLASS, { deviceObjectId: 1, status: 1 }],
          [COMMAND_CLASS, { owner: 1, createdAt: -1 }],
        ]),
    };

    const cloud = caps["cloud"];
    const user = { requireUser: true };
    const device = { public: true };

    cloud.define("registerDevice", async (req: Doc) => {
      const owner = userId(req);
      const p = req.params ?? {};
      if (typeof p.deviceId !== "string" || !DEVICE_ID.test(p.deviceId.trim())) {
        throw bad("deviceId: 4-96 characters [A-Za-z0-9._:-].");
      }
      const name = str(p.name, 80);
      if (!name) throw bad("name is required.");
      const platform = String(p.platform ?? "").trim().toLowerCase();
      const arch = String(p.arch ?? "").trim().toLowerCase();
      if (!OS.test(platform)) throw bad("platform: linux, darwin, windows…");
      if (!ARCH.test(arch)) throw bad("arch: x86_64, aarch64…");
      const deviceId = p.deviceId.trim();
      const existing = await db.findOne(DEVICE_CLASS, { owner, deviceId });
      const another = !existing || existing.revoked;
      const active = () => db.count(DEVICE_CLASS, { owner, revoked: { $ne: true } });
      const tooMany = () => forbidden(`At most ${MAX_DEVICES_PER_USER} active computers per user.`);
      if (another && await active() >= MAX_DEVICES_PER_USER) throw tooMany();
      const token = `dvt_${encodeBase64Url(crypto.getRandomValues(new Uint8Array(32)))}`;
      const fields = {
        name,
        platform,
        arch,
        ...(str(p.osVersion, 120) ? { osVersion: str(p.osVersion, 120) } : {}),
        ...(str(p.hostname, 255) ? { hostname: str(p.hostname, 255) } : {}),
        ...(str(p.agent, 60) ? { agent: str(p.agent, 60) } : {}),
        ...(p.apps !== undefined ? { apps: installed(p.apps) } : {}),
        ...(str(p.app, 120) ? { appId: str(p.app, 120) } : {}),
        surface: ["desktop", "mobile", "server", "web"].includes(p.surface) ? p.surface : "desktop",
        tokenHash: await sha256Hex(token),
        revokedTokenHash: null,
        revoked: false,
        revokedAt: null,
      };
      const saved = existing
        ? (await db.update(DEVICE_CLASS, existing.objectId, fields),
          await db.read(DEVICE_CLASS, existing.objectId))
        : await db.create(DEVICE_CLASS, {
          owner,
          deviceId,
          apps: [],
          state: "idle",
          ACL: {},
          ...fields,
        });
      // Asked again after writing, and put back: several at once cannot all pass.
      if (another && await active() > MAX_DEVICES_PER_USER) {
        if (existing) {
          const { tokenHash = null, revokedTokenHash = null, revokedAt = null } = existing;
          await db.update(DEVICE_CLASS, existing.objectId, {
            revoked: true,
            tokenHash,
            revokedTokenHash,
            revokedAt,
          });
        } else await db.delete(DEVICE_CLASS, saved.objectId);
        throw tooMany();
      }
      return { deviceToken: token, device: publicDevice(saved) };
    }, user);

    cloud.define("revokeDevice", async (req: Doc) => {
      const d = await ownDevice(req, req.params?.deviceObjectId);
      await db.update(DEVICE_CLASS, d.objectId, {
        revoked: true,
        tokenHash: null,
        revokedTokenHash: d.tokenHash ?? d.revokedTokenHash ?? null,
        revokedAt: now(),
        ...(str(req.params?.reason, 300) ? { revokeReason: str(req.params?.reason, 300) } : {}),
      });
      for (const c of await openOrders({ deviceObjectId: d.objectId })) {
        await db.update(COMMAND_CLASS, c.objectId, {
          status: "cancelled",
          message: "device revoked",
          finishedAt: now(),
        });
      }
      return { device: publicDevice(await db.read(DEVICE_CLASS, d.objectId)) };
    }, user);

    cloud.define("listMyDevices", async (req: Doc) => {
      const { results, total } = await findPage(
        db,
        DEVICE_CLASS,
        {
          owner: userId(req),
          ...(req.params?.includeRevoked === true ? {} : { revoked: { $ne: true } }),
        },
        "-lastSeenAt",
        {
          limit: Math.min(Math.max(Number(req.params?.pageSize) || 100, 1), 100),
          skip: 0,
        },
      );
      return { results: results.map(publicDevice), total };
    }, user);

    const heartbeat = async (req: Doc, update: boolean) => {
      const d = await deviceOf(req);
      if (update) {
        const p = req.params ?? {};
        const patch: Doc = { lastSeenAt: now() };
        if (p.apps !== undefined) patch.apps = installed(p.apps);
        if (["idle", "updating", "error"].includes(p.status)) patch.state = p.status;
        if (p.statusMessage !== undefined) {
          patch.statusMessage = p.statusMessage === null
            ? null
            : String(p.statusMessage).slice(0, 500);
        }
        if (str(p.osVersion, 120)) patch.osVersion = str(p.osVersion, 120);
        if (str(p.hostname, 255)) patch.hostname = str(p.hostname, 255);
        const os = String(p.platform ?? "").trim().toLowerCase();
        const arch = String(p.arch ?? "").trim().toLowerCase();
        if (OS.test(os)) patch.platform = os;
        if (ARCH.test(arch)) patch.arch = arch;
        await db.update(DEVICE_CLASS, d.objectId, patch);
      }
      const fresh = await db.read(DEVICE_CLASS, d.objectId);
      return { device: publicDevice(fresh), commands: await deliver(fresh), serverTime: now() };
    };
    cloud.define("deviceHeartbeat", (req: Doc) => heartbeat(req, true), device);
    cloud.define(
      "pullUpdateCommands",
      async (req: Doc) => ({ commands: (await heartbeat(req, false)).commands }),
      device,
    );

    cloud.define("reportUpdateCommand", async (req: Doc) => {
      const d = await deviceOf(req);
      const p = req.params ?? {};
      const c = typeof p.commandId === "string" ? await db.read(COMMAND_CLASS, p.commandId) : null;
      if (!c || c.deviceObjectId !== d.objectId) throw notFound("Command not found.");
      if (!REPORTABLE.includes(p.status)) {
        throw bad("status: running, succeeded, failed or rolled_back.");
      }
      if (FINAL.includes(c.status)) throw bad(`The command is already ${c.status}.`);
      const patch: Doc = { status: p.status, ...finish(p.status) };
      if (p.progress !== undefined) {
        patch.progress = Math.min(Math.max(Number(p.progress) || 0, 0), 100);
      }
      if (p.status === "succeeded") patch.progress = 100;
      if (p.message !== undefined) {
        patch.message = p.message === null ? null : String(p.message).slice(0, 1000);
      }
      if (p.error !== undefined) {
        patch.error = p.error === null ? null : String(p.error).slice(0, 2000);
      }
      if (typeof p.installedVersion === "string" && VERSION.test(p.installedVersion)) {
        patch.installedVersion = p.installedVersion;
      }
      await db.update(COMMAND_CLASS, c.objectId, patch);
      if (p.status === "succeeded" && patch.installedVersion) {
        const apps: Doc[] = (d.apps ?? []).filter((a: Doc) => a.appId !== c.appId);
        apps.push({ appId: c.appId, version: patch.installedVersion, channel: c.channel });
        await db.update(DEVICE_CLASS, d.objectId, { apps });
      }
      return { command: commandRow(await db.read(COMMAND_CLASS, c.objectId), d.name) };
    }, device);

    cloud.define("listUpdateCommands", async (req: Doc) => {
      const p = req.params ?? {};
      const all = await mayAll(req, "devices:read");
      const where: Doc = all ? {} : { owner: userId(req) };
      for (const k of ["deviceObjectId", "appId", "batchId"]) {
        if (typeof p[k] === "string" && p[k]) where[k] = p[k];
      }
      if (Array.isArray(p.status) && p.status.length) {
        where.status = { $in: p.status.filter((s: unknown) => typeof s === "string") };
      }
      const { results: rows, total } = await findPage(db, COMMAND_CLASS, where, "-createdAt", {
        limit: Math.min(Math.max(Number(p.pageSize) || 50, 1), 200),
        skip: 0,
      });
      const names = new Map<string, string>();
      const out = [];
      for (const c of rows) {
        if (c.deviceObjectId && !names.has(c.deviceObjectId)) {
          names.set(
            c.deviceObjectId,
            (await db.read(DEVICE_CLASS, c.deviceObjectId))?.name ?? null,
          );
        }
        out.push(commandRow(c, names.get(c.deviceObjectId)));
      }
      return { results: out, total };
    }, user);

    cloud.define("requestAppUpdate", async (req: Doc) => {
      const me = userId(req);
      const manager = await isManager(req);
      const p = req.params ?? {};
      if (typeof p.appId !== "string" || !APP_ID.test(p.appId)) throw bad("appId: 1-3 segments.");
      const channel = p.channel ?? "stable";
      if (!(CHANNELS as readonly string[]).includes(channel)) throw bad("channel: stable or beta.");
      if (p.version !== undefined && (typeof p.version !== "string" || !VERSION.test(p.version))) {
        throw bad("version: a version.");
      }
      if (p.releaseId !== undefined) {
        const r = await catalog()?.release(p.releaseId);
        if (!r || r.appId !== p.appId || r.yanked) {
          throw notFound("Release not found for that app.");
        }
      }
      let targets: Doc[];
      const withApp = { revoked: { $ne: true }, "apps.appId": p.appId };
      if (Array.isArray(p.deviceObjectIds) && p.deviceObjectIds.length) {
        if (p.deviceObjectIds.length > 500) throw bad("deviceObjectIds: at most 500.");
        targets = [];
        for (const id of p.deviceObjectIds) targets.push(await ownDevice(req, id));
      } else if (p.allDevices === true) {
        if (!manager) throw forbidden("Updating every computer needs a manager role.");
        targets = await db.find(DEVICE_CLASS, withApp, { limit: 5000 });
      } else if (p.roles !== undefined || p.segments !== undefined) {
        // An audience: the computers of the users holding any of `roles` or in any of `segments`.
        if (!manager) throw forbidden("Updating an audience's computers needs a manager role.");
        const owners = new Set(await audienceOf(p.roles, p.segments));
        targets = owners.size
          ? await db.find(DEVICE_CLASS, { ...withApp, owner: { $in: [...owners] } }, {
            limit: 5000,
          })
          : [];
      } else {
        const owner = typeof p.userId === "string" && p.userId ? p.userId : me;
        if (owner !== me && !manager) {
          throw forbidden("Updating another user's computers needs a manager role.");
        }
        targets = await db.find(DEVICE_CLASS, { ...withApp, owner }, { limit: 1000 });
      }
      targets = targets.filter((d) => !d.revoked);
      const batchId = `b_${encodeBase64Url(crypto.getRandomValues(new Uint8Array(9)))}`;
      let superseded = 0;
      const commands = [];
      for (const d of targets) {
        for (const c of await openOrders({ deviceObjectId: d.objectId, appId: p.appId })) {
          await db.update(COMMAND_CLASS, c.objectId, {
            status: "cancelled",
            message: "superseded",
            finishedAt: now(),
          });
          superseded++;
        }
        const created = await db.create(COMMAND_CLASS, {
          batchId,
          owner: d.owner,
          requestedBy: me,
          // The master key bypasses apps.betaRole at delivery, as it does in getLatestRelease.
          ...(req.master ? { byMaster: true } : {}),
          deviceObjectId: d.objectId,
          appId: p.appId,
          channel,
          status: "pending",
          progress: 0,
          deliveries: 0,
          ...(p.version ? { targetVersion: p.version } : {}),
          ...(p.releaseId ? { releaseId: p.releaseId } : {}),
          ...(str(p.note, 500) ? { note: str(p.note, 500) } : {}),
          ACL: {},
        });
        commands.push(commandRow(created, d.name));
      }
      return {
        batchId: targets.length ? batchId : null,
        targeted: targets.length,
        superseded,
        commands,
      };
    }, user);

    cloud.define("cancelUpdateCommand", async (req: Doc) => {
      const c = typeof req.params?.commandId === "string"
        ? await db.read(COMMAND_CLASS, req.params.commandId)
        : null;
      if (!c || (c.owner !== userId(req) && !(await isManager(req)))) {
        throw notFound("Command not found.");
      }
      if (FINAL.includes(c.status)) throw bad(`The command is already ${c.status}.`);
      await db.update(COMMAND_CLASS, c.objectId, {
        status: "cancelled",
        message: "cancelled by the owner",
        finishedAt: now(),
      });
      return { command: commandRow(await db.read(COMMAND_CLASS, c.objectId)) };
    }, user);

    return { devices: api };
  },
});
