import { Zenith } from "../core/Zenith.js";
import { ZenithStorage } from "../core/StorageController.js";
import { uuid } from "../core/uuid.js";
import { RESTController } from "../rest/RESTController.js";

/** The fields a client may write on its `_Installation` (Parse's device registry). */
export interface ZenithInstallationFields {
  /** Lowercase platform name, `ios`, `android`, `web`…; needed when the installation is new. */
  deviceType?: string;
  /** The push token. */
  deviceToken?: string;
  pushType?: string;
  GCMSenderId?: string;
  appVersion?: string;
  appName?: string;
  appIdentifier?: string;
  parseVersion?: string;
  timeZone?: string;
  localeIdentifier?: string;
  /** Up to 100 Parse channel names, or an `AddUnique`/`Remove`/`Add` op. */
  channels?: string[] | { __op: "AddUnique" | "Remove" | "Add"; objects: string[] };
  badge?: number | { __op: "Increment"; amount: number };
  /** Only a Pointer to the signed-in user. */
  user?: { __type: "Pointer"; className: "_User"; objectId: string };
}

/** The installation as the server keeps it. */
export interface ZenithInstallationObject extends ZenithInstallationFields {
  objectId: string;
  installationId: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * This device's `_Installation`: its id (`installationId`, kept in the SDK's storage and sent as
 * `Zen-Installation-Id`), and saving or reading its row. A device only reaches its own; listing and deleting need the
 * master key.
 */
export class ZenithInstallation {
  private static key(): string {
    return `Zenith/${Zenith.getConfig().appId}/installationId`;
  }

  /** This device's installation id: the stored one, or a new random one (stored from then on). Not a secret. */
  public static async currentId(): Promise<string> {
    const ctx = Zenith.getContext();
    if (ctx.installationId) return ctx.installationId;
    let id = await ZenithStorage.getItem(ZenithInstallation.key()).catch(() => null);
    if (!id || !/^[A-Za-z0-9._:-]{1,128}$/.test(id)) {
      id = uuid();
      await ZenithStorage.setItem(ZenithInstallation.key(), id).catch(() => {});
    }
    ctx.installationId = id;
    return id;
  }

  /**
   * Creates or updates this device's installation (`POST /classes/_Installation`, an upsert by `installationId`).
   * `deviceType` is needed the first time. An `installationId` owned by someone else is code 137; `ACL` is refused.
   */
  public static async save(fields: ZenithInstallationFields): Promise<ZenithInstallationObject> {
    const installationId = await ZenithInstallation.currentId();
    return await RESTController.request("POST", "/classes/_Installation", { ...fields, installationId });
  }

  /** Reads this device's installation by its `objectId`. Anyone else's is code 101. */
  public static async get(objectId: string): Promise<ZenithInstallationObject> {
    await ZenithInstallation.currentId();
    return await RESTController.request("GET", `/classes/_Installation/${encodeURIComponent(objectId)}`);
  }

  /** Updates it; `installationId` and `deviceType` cannot change. */
  public static async update(objectId: string, fields: Omit<ZenithInstallationFields, "deviceType">): Promise<ZenithInstallationObject> {
    await ZenithInstallation.currentId();
    return await RESTController.request("PUT", `/classes/_Installation/${encodeURIComponent(objectId)}`, fields);
  }
}
