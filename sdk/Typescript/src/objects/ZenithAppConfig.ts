import { RESTController } from "../rest/RESTController.js";

/**
 * The app's parameters (Parse Config, `GET /config`): what Parse's `Parse.Config.get()` reads. Parameters marked
 * master-only never reach a client. Changing them (`PUT /config`) needs the master key and is not in this SDK.
 */
export class ZenithAppConfig {
  /** The parameters, `{}` when there are none. */
  public static async get(): Promise<Record<string, unknown>> {
    const res = await RESTController.request("GET", "/config");
    return res?.params && typeof res.params === "object" ? res.params : {};
  }
}
