import { RESTController } from "../rest/RESTController.js";

/**
 * The app's feature flags for whoever is calling (`GET /flags`): the user of the session or, without one, this
 * installation. The server decides and answers on or off, never the rules; only flags marked `clientVisible` come.
 */
export class ZenithFlags {
  /** Every flag this client may see, by name. */
  public static async all(): Promise<Record<string, boolean>> {
    const res = await RESTController.request("GET", "/flags");
    return res?.flags && typeof res.flags === "object" ? res.flags : {};
  }

  /** Whether one flag is on. One the server does not answer is off. For several, call `all()` once. */
  public static async isEnabled(name: string): Promise<boolean> {
    const flags = await ZenithFlags.all();
    return Object.hasOwn(flags, name) && flags[name] === true;
  }
}
