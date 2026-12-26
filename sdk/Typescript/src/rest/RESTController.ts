import { Zenith } from "../core/Zenith.js";
import { errorFromAnswer, ZenithErrorCode } from "../core/ZenithError.js";

/** EN: Per-request options. `tenantId` overrides the customer set with `initialize` or `Zenith.setTenant()`. */
export interface RequestOptions {
  useMasterKey?: boolean;
  sessionToken?: string;
  tenantId?: string;
  /** EN: Send neither the session nor the device key (public routes such as the device flow's). */
  anonymous?: boolean;
  /** EN: An API key for this call (`sk_…`, a tenant's `tenant:admin` key…), sent instead of the session. */
  apiKey?: string;
  /**
   * EN: The CAPTCHA widget's answer, for a route or function the project protects (captcha piece). It works once: ask
   * the widget for a new one before trying again.
   */
  captchaToken?: string;
}

/** EN: What the sign-in calls take besides their data. */
export type CaptchaOptions = Pick<RequestOptions, "captchaToken">;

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
      : options.apiKey ?? Zenith.deviceKey;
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

    // This device's installation (ZenithInstallation.currentId()), as Parse sends it.
    if (context.installationId) {
      headers["Zen-Installation-Id"] = context.installationId;
      headers["X-Parse-Installation-Id"] = context.installationId;
    }

    // Customer: per call, then Zenith.setTenant() (null = none), then initialize({ tenantId }).
    const tenantId = options.tenantId ?? (context.tenantId === null ? undefined : context.tenantId ?? config.tenantId);
    if (tenantId) headers["Zen-Tenant-Id"] = tenantId;
    if (options.captchaToken) headers["Zen-Captcha-Token"] = options.captchaToken;
    return headers;
  }

  /**
   * EN: Executes an HTTP request to the Zenith backend, automatically handling
   * authentication headers and dual-header compatibility (Parse / Zenith). `data` goes in the query string of a GET
   * and as the JSON body of a POST or PUT. For other bodies (files, CSV, forms) or answers (text, a stream), use
   * {@link RESTController.send}.
   */
  public static async request(
    method: string,
    path: string,
    data?: any,
    options: RequestOptions = {},
  ): Promise<any> {
    return await RESTController.send(method, path, {
      ...options,
      ...(data && method === "GET" ? { query: data } : {}),
      ...(data && (method === "POST" || method === "PUT") ? { body: data } : {}),
    });
  }

  /**
   * EN: The one way the SDK calls the server: authentication headers, the cookie session's renewal first, the
   * server's refusal as a `ZenithError` (typed where the answer says so), and a 209 that ends the session (or, with
   * a cookie session, renews it once and retries). `as` says what to return: the parsed JSON (default), the text,
   * or the `Response` itself (a stream, or to read its headers).
   */
  public static async send(method: string, path: string, opts: SendOptions = {}, retried = false): Promise<any> {
    const config = Zenith.getConfig();
    const route = path.startsWith("/") ? path : `/${path}`;
    const usesStored = !opts.anonymous && !opts.sessionToken && !opts.apiKey &&
      !(opts.useMasterKey && config.masterKey) && !Zenith.deviceKey;
    const cookieSignIn = Zenith.usesCookieSession && COOKIE_SIGN_IN.has(`${method} ${route.split("?")[0]}`);
    // A cookie session renews its short access token first when it is missing or about to expire.
    if (Zenith.usesCookieSession && usesStored && !cookieSignIn) await Zenith.ensureSession();
    const headers = RESTController.headers(opts);
    // The stored session went with this request (not one passed for this call, not the master key).
    const storedToken = usesStored ? Zenith.sessionToken : undefined;

    const fetchOptions: RequestInit = { method, headers };
    if (opts.rawBody !== undefined) {
      // The body sets its own type (a FormData its boundary), unless the caller names one.
      delete headers["Content-Type"];
      if (opts.contentType) headers["Content-Type"] = opts.contentType;
      fetchOptions.body = opts.rawBody;
    } else if (opts.body !== undefined) {
      fetchOptions.body = JSON.stringify(opts.body);
    }
    if (opts.headers) Object.assign(headers, opts.headers);
    if (opts.signal) fetchOptions.signal = opts.signal;

    let signInKid: string | undefined;
    if (cookieSignIn) {
      // Ask for a cookie session: the browser key's public half goes with the sign-in, and the answer's cookie is kept.
      const cookie = await Zenith.cookieSession();
      const parts = await cookie.signInParts();
      signInKid = parts.kid;
      Object.assign(headers, parts.header);
      fetchOptions.body = JSON.stringify({ ...((opts.body as object) ?? {}), sessionKey: parts.sessionKey });
      fetchOptions.credentials = "include";
    }

    let finalUrl = `${config.serverURL}${route}`;
    const qs = queryString(opts.query);
    if (qs) finalUrl += `${finalUrl.includes("?") ? "&" : "?"}${qs}`;

    const response = await fetch(finalUrl, fetchOptions);

    if (!response.ok) {
      const result = await response.json().catch(() => null);
      const error = result?.error || result?.message || result?.errors?.[0]?.message || response.statusText;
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
          return await RESTController.send(method, path, opts, true);
        }
        await Zenith.endSession("invalid");
      }
      const failure = errorFromAnswer(code, typeof error === "string" ? error : String(error), data);
      failure.status = response.status;
      throw failure;
    }

    if (opts.as === "response") return response;
    if (opts.as === "text") return await response.text();
    const result = await response.json().catch(() => null);
    if (cookieSignIn && result && typeof result === "object") {
      await (await Zenith.cookieSession()).granted(result, "signin", signInKid);
    }
    return result;
  }
}

/** EN: `key=value` pairs of a query; `undefined` and `null` are left out, objects go as JSON. */
function queryString(query: Record<string, unknown> | undefined): string {
  if (!query) return "";
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    qs.append(key, typeof value === "object" ? JSON.stringify(value) : String(value));
  }
  return qs.toString();
}

/** EN: Options of {@link RESTController.send}. */
export interface SendOptions extends RequestOptions {
  /** Query string; `undefined` values are left out and objects are sent as JSON. */
  query?: Record<string, unknown>;
  /** JSON body. */
  body?: unknown;
  /** A body sent as is (a Blob, a FormData, CSV text); `contentType` names its type. */
  rawBody?: BodyInit;
  contentType?: string;
  /** Extra headers. */
  headers?: Record<string, string>;
  /** What to return: the parsed JSON (default), the text, or the `Response`. */
  as?: "json" | "text" | "response";
  signal?: AbortSignal;
}
