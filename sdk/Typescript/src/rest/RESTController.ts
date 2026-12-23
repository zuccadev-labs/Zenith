import { Zenith } from "../core/Zenith.js";
import { errorFromAnswer, ZenithErrorCode } from "../core/ZenithError.js";

/** EN: Per-request options. `tenantId` overrides the customer set with `initialize` or `Zenith.setTenant()`. */
export interface RequestOptions {
  useMasterKey?: boolean;
  sessionToken?: string;
  tenantId?: string;
  /** EN: Send neither the session nor the device key (public routes such as the device flow's). */
  anonymous?: boolean;
}

/** The sign-in routes that answer with a cookie session when asked (`persist: "cookie"`). */
const COOKIE_SIGN_IN = new Set(["POST /users", "POST /login", "POST /login/mfa", "POST /login/passkey"]);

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

    // A device key stands in for the session: the server never treats it as the person, so no token goes with it.
    const deviceKey = options.anonymous || options.sessionToken || (options.useMasterKey && config.masterKey)
      ? undefined
      : Zenith.deviceKey;
    const token = options.anonymous ? undefined : options.sessionToken || (deviceKey ? undefined : context.sessionToken);
    if (deviceKey) {
      headers["Zen-Api-Key"] = deviceKey;
      headers["Authorization"] = `Bearer ${deviceKey}`;
    } else if (token) {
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
    options: RequestOptions = {},
    retried = false,
  ): Promise<any> {
    const config = Zenith.getConfig();
    const body = data;
    const route = path.startsWith("/") ? path : `/${path}`;
    const url = `${config.serverURL}${route}`;
    const usesStored = !options.anonymous && !options.sessionToken && !(options.useMasterKey && config.masterKey) &&
      !Zenith.deviceKey;
    const cookieSignIn = Zenith.usesCookieSession && COOKIE_SIGN_IN.has(`${method} ${route.split("?")[0]}`);
    // A cookie session renews its short access token first when it is missing or about to expire.
    if (Zenith.usesCookieSession && usesStored && !cookieSignIn) await Zenith.ensureSession();
    const headers = RESTController.headers(options);
    // The stored session went with this request (not one passed for this call, not the master key).
    const storedToken = usesStored ? Zenith.sessionToken : undefined;

    const fetchOptions: RequestInit = {
      method,
      headers,
    };

    if (data && (method === "POST" || method === "PUT")) {
      fetchOptions.body = JSON.stringify(data);
    }

    if (cookieSignIn) {
      // Ask for a cookie session: the browser key's public half goes with the sign-in, and the answer's cookie is kept.
      const cookie = await Zenith.cookieSession();
      const parts = await cookie.signInParts();
      Object.assign(headers, parts.header);
      fetchOptions.body = JSON.stringify({ ...(data ?? {}), sessionKey: parts.sessionKey });
      fetchOptions.credentials = "include";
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
      // 209: the server no longer knows this session (signed out elsewhere, revoked, expired). A cookie session renews
      // once and retries; otherwise drop it here and in every tab, unless another sign-in replaced it meanwhile.
      if (code === ZenithErrorCode.INVALID_SESSION_TOKEN && storedToken && Zenith.sessionToken === storedToken) {
        if (Zenith.usesCookieSession && !retried && await Zenith.refreshSession().catch(() => false)) {
          return await RESTController.request(method, path, body, options, true);
        }
        await Zenith.endSession("invalid");
      }
      throw errorFromAnswer(code, error, data);
    }

    if (cookieSignIn && result && typeof result === "object") {
      await (await Zenith.cookieSession()).granted(result, "signin");
    }
    return result;
  }
}
