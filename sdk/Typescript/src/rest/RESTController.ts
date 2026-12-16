import { Zenith } from "../core/Zenith.js";
import { ZenithError } from "../core/ZenithError.js";

/** EN: Per-request options. `tenantId` overrides the customer set with `initialize` or `Zenith.setTenant()`. */
export interface RequestOptions {
  useMasterKey?: boolean;
  sessionToken?: string;
  tenantId?: string;
}

export class RESTController {
  
  /**
   * EN: Authentication headers for a request (app id, key, session token), in both Parse and Zenith
   * spellings. Shared by request() and by the clients that need raw fetch (SSE, CSV, uploads).
   */
  public static headers(options: RequestOptions = {}): Record<string, string> {
    const config = Zenith.getConfig();
    const context = Zenith.getContext();

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "Zen-Application-Id": config.appId,
      "X-Parse-Application-Id": config.appId, // Parity
    };

    if (options.useMasterKey && config.masterKey) {
      headers["Zen-Master-Key"] = config.masterKey;
      headers["X-Parse-Master-Key"] = config.masterKey;
    } else if (config.javascriptKey) {
      headers["Zen-JavaScript-Key"] = config.javascriptKey;
      headers["X-Parse-JavaScript-Key"] = config.javascriptKey;
    } else if (config.clientKey) {
      headers["Zen-Client-Key"] = config.clientKey;
      headers["X-Parse-Client-Key"] = config.clientKey;
    } else if (config.restApiKey) {
      headers["Zen-Api-Key"] = config.restApiKey;
      headers["X-Parse-REST-API-Key"] = config.restApiKey;
    }

    const token = options.sessionToken || context.sessionToken;
    if (token) {
      headers["Zen-Session-Token"] = token;
      headers["X-Parse-Session-Token"] = token;
      // Modern standard:
      headers["Authorization"] = `Bearer ${token}`;
    }

    // Customer: per call, then Zenith.setTenant() (null = none), then initialize({ tenantId }).
    const tenantId = options.tenantId ?? (context.tenantId === null ? undefined : context.tenantId ?? config.tenantId);
    if (tenantId) headers["Zen-Tenant-Id"] = tenantId;
    return headers;
  }

  /**
   * EN: Executes an HTTP request to the Zenith backend, automatically handling
   * authentication headers and dual-header compatibility (Parse / Zenith).
   */
  public static async request(
    method: string,
    path: string,
    data?: any,
    options: RequestOptions = {}
  ): Promise<any> {
    const config = Zenith.getConfig();
    const url = `${config.serverURL}${path.startsWith("/") ? path : `/${path}`}`;
    const headers = RESTController.headers(options);
    // The stored session went with this request (not one passed for this call, not the master key).
    const storedToken = !options.sessionToken && !(options.useMasterKey && config.masterKey)
      ? Zenith.sessionToken
      : undefined;

    const fetchOptions: RequestInit = {
      method,
      headers,
    };

    if (data && (method === "POST" || method === "PUT")) {
      fetchOptions.body = JSON.stringify(data);
    }

    // For GET queries
    let finalUrl = url;
    if (data && method === "GET") {
      const qs = new URLSearchParams();
      for (const key in data) {
        if (typeof data[key] === "object") {
          qs.append(key, JSON.stringify(data[key]));
        } else {
          qs.append(key, String(data[key]));
        }
      }
      finalUrl += `?${qs.toString()}`;
    }

    const response = await fetch(finalUrl, fetchOptions);
    const result = await response.json().catch(() => null);

    if (!response.ok) {
      const error = result?.error || result?.message || response.statusText;
      const code = result?.code || response.status;
      // Extra fields of the answer (a 210's `mfaToken` or `mfaSetupRequired`) travel on the error's `data`.
      let data: Record<string, any> | undefined;
      if (result && typeof result === "object" && !Array.isArray(result)) {
        const { code: _c, error: _e, message: _m, ...rest } = result;
        data = rest;
      }
      // 209: the server no longer knows this session (signed out elsewhere, revoked, expired). Drop it here and in
      // every tab, unless another sign-in replaced it while the request was in flight.
      if (code === 209 && storedToken && Zenith.sessionToken === storedToken) {
        await Zenith.endSession("invalid");
      }
      throw new ZenithError(code, error, data);
    }

    return result;
  }
}
