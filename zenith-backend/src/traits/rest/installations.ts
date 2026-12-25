/**
 * @module @zenith/traits/rest/installations
 *
 * What a client (anything but the master key) may do with `_Installation`, the Parse device registry that `/push`
 * reads its targets from. A Parse SDK registers its own installation from the device, with or without a user
 * session, so the CRUD opens this one server class with these rules (pure functions here; crud.trait.ts applies
 * them):
 *
 * - **Create, read by id and update** only. Listing, counting and deleting stay master.
 * - **Owner.** An installation belongs to the device that holds its `installationId` (the `X-Parse-Installation-Id`
 *   header every Parse SDK sends) and, when it was created with a session, to that user too. Nobody else reads or
 *   changes it; to anybody else it does not exist (101).
 * - **Fields** on an allowlist: what the Parse SDKs send and what `/push` reads. `ACL` is the server's; `user` may
 *   only point to the caller itself. `installationId` and `deviceType` never change after creation.
 */
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import type { Caller, Doc } from "./crud.guard.ts";

export const INSTALLATION = "_Installation";

const fail = (code: ZenithErrorCode, msg: string, status = 400) =>
  new ZenithError(code, msg, status);

const INSTALLATION_ID = /^[A-Za-z0-9._:-]{1,128}$/;
/** Parse's Dart SDK says `Linux`, `MacOS` and `Windows`. */
const DEVICE_TYPE = /^[a-z]{1,32}$/i;
/** Parse channel names; "" is the broadcast channel. */
const CHANNEL = /^([A-Za-z][A-Za-z0-9_-]{0,127})?$/;
const MAX_CHANNELS = 100;

/** Plain string fields a client may set, with their maximum length. */
const STRINGS: Record<string, number> = {
  deviceToken: 4096,
  pushType: 32,
  GCMSenderId: 256,
  appVersion: 256,
  appName: 256,
  appIdentifier: 256,
  parseVersion: 64,
  timeZone: 128,
  localeIdentifier: 64,
};

/** Every field a client may send for its installation. */
export const INSTALLATION_FIELDS: readonly string[] = [
  "installationId",
  "deviceType",
  ...Object.keys(STRINGS),
  "channels",
  "badge",
  "user",
];

const isOp = (v: unknown, ...ops: string[]): v is Doc =>
  !!v && typeof v === "object" && !Array.isArray(v) && ops.includes((v as Doc).__op);

function checkChannels(list: unknown, field = "channels"): void {
  if (!Array.isArray(list) || list.length > MAX_CHANNELS) {
    throw fail(
      ZenithErrorCode.INCORRECT_TYPE,
      `${field} must be an array of at most ${MAX_CHANNELS} channel names.`,
    );
  }
  for (const c of list) {
    if (typeof c !== "string" || !CHANNEL.test(c)) {
      throw fail(
        ZenithErrorCode.INVALID_CHANNEL_NAME,
        `Invalid channel name: ${JSON.stringify(c)}.`,
      );
    }
  }
}

/**
 * The fields of a client's write to its installation, checked against the allowlist. `data` comes from
 * `clientFields` (names and nesting already valid). Throws on any field or value a client may not send.
 */
export function installationWrite(data: Doc, caller: Caller, creating: boolean): Doc {
  const out: Doc = {};
  for (const [k, v] of Object.entries(data)) {
    if (k === "ACL") {
      // Parse's mobile SDKs register again an installation deleted on the server with all it had, the server's ACL
      // too. The new one gets its own.
      if (creating) continue;
      throw fail(
        ZenithErrorCode.OPERATION_FORBIDDEN,
        "The ACL of an installation is set by the server.",
        403,
      );
    }
    if (!INSTALLATION_FIELDS.includes(k)) {
      throw fail(
        ZenithErrorCode.INVALID_KEY_NAME,
        `A client cannot set ${JSON.stringify(k)} on an installation.`,
      );
    }
    if (k === "installationId") {
      if (typeof v !== "string" || !INSTALLATION_ID.test(v)) {
        throw fail(ZenithErrorCode.INCORRECT_TYPE, "installationId must be an id string.");
      }
    } else if (k === "deviceType") {
      if (typeof v !== "string" || !DEVICE_TYPE.test(v)) {
        throw fail(
          ZenithErrorCode.INCORRECT_TYPE,
          "deviceType must be a name (ios, android…).",
        );
      }
    } else if (k in STRINGS) {
      if (isOp(v, "Delete") && !creating) {
        out[k] = { __op: "Delete" };
        continue;
      }
      if (typeof v !== "string" || v.length > STRINGS[k]) {
        throw fail(
          ZenithErrorCode.INCORRECT_TYPE,
          `${k} must be a string of at most ${STRINGS[k]} characters.`,
        );
      }
    } else if (k === "channels") {
      if (isOp(v, "AddUnique", "Remove", "Add")) checkChannels(v.objects, `${k}.objects`);
      else if (isOp(v, "Delete")) {
        if (creating) throw fail(ZenithErrorCode.INCORRECT_TYPE, "channels must be an array.");
      } else checkChannels(v);
    } else if (k === "badge") {
      if (isOp(v, "Increment")) {
        if (!Number.isInteger(v.amount)) {
          throw fail(ZenithErrorCode.INCORRECT_TYPE, "badge increments by an integer.");
        }
      } else if (!Number.isInteger(v) || (v as number) < 0) {
        throw fail(ZenithErrorCode.INCORRECT_TYPE, "badge must be a non-negative integer.");
      }
    } else if (k === "user") {
      if (isOp(v, "Delete") && !creating) {
        out.user = { __op: "Delete" };
        continue;
      }
      const own = caller.user &&
        v && typeof v === "object" && (v as Doc).__type === "Pointer" &&
        (v as Doc).className === "_User" && (v as Doc).objectId === caller.user.objectId;
      if (!own) {
        throw fail(
          ZenithErrorCode.OPERATION_FORBIDDEN,
          "An installation's user can only be the signed-in user itself.",
          403,
        );
      }
      out.user = { __type: "Pointer", className: "_User", objectId: caller.user!.objectId };
      continue;
    }
    out[k] = v;
  }
  return out;
}

/** The ACL a client's new installation gets: its user, or nobody (then only its device, by `installationId`). */
export function installationAcl(caller: Caller): Doc {
  return caller.user ? { [caller.user.objectId]: { r: true, w: true } } : {};
}

/**
 * Whether `caller` owns installation `row`: the master; the device that presents its `installationId`
 * (`X-Parse-Installation-Id`); or a user its ACL grants `perm`.
 */
export function installationAllows(
  row: Doc,
  perm: "r" | "w",
  caller: Caller,
  headerInstallationId: string | undefined,
): boolean {
  if (caller.master) return true;
  if (headerInstallationId && row.installationId === headerInstallationId) return true;
  const acl = row.ACL;
  return !!(caller.user && acl && typeof acl === "object" &&
    (acl as Doc)[caller.user.objectId]?.[perm] === true);
}
