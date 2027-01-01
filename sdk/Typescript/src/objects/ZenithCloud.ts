import { RESTController } from "../rest/RESTController.js";
import type { RequestOptions } from "../rest/RESTController.js";

export class ZenithCloud {
  /**
   * EN: Runs a Cloud Code function. With a `FormData` it can take files (Zenith 0.19.0 or later).
   * ES: Ejecuta una función de Cloud Code. Con un `FormData` puede recibir archivos (Zenith 0.19.0 o posterior).
   */
  public static async run(
    functionName: string,
    params?: Record<string, any> | FormData,
    options?: RequestOptions
  ): Promise<any> {
    const path = `/functions/${functionName}`;
    const res = params instanceof FormData
      ? await RESTController.send("POST", path, { ...options, rawBody: params })
      : await RESTController.request("POST", path, params, options);
    return res.result;
  }
}
