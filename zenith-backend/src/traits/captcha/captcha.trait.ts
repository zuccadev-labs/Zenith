/**
 * CAPTCHA on the routes the project chooses (`captcha` piece, off by default): sign-up, sign-in, password reset,
 * the verification e-mail and any Cloud Code function.
 *
 * It is a request gate (core/gates.ts): it runs after the route's own access check and the quotas, and it can only
 * refuse. The client sends the widget's answer in `Zen-Captcha-Token`; the piece asks the provider, and lets the
 * request through when all of this holds:
 *
 * - the provider accepts the answer;
 * - its `hostname` is one of `captcha.hostnames`;
 * - its `action` is the one of this route, with the providers that give it (Turnstile, reCAPTCHA v3), so an answer
 *   made for one form does not open another;
 * - its `score` reaches `minScore` (reCAPTCHA v3);
 * - it was not used before. The providers refuse a second use; the piece also claims each accepted answer in the
 *   database, shared by the replicas, so a provider's delay cannot let the same answer through twice.
 *
 * Protecting `login` also protects `POST /verifyPassword`. Protecting `login` or `password_reset` also protects `loginUser` or `requestPasswordReset`, the functions of the
 * `authFunctions` piece that do the same. Only master access skips the check. API keys and
 * MCP clients do not: a protected function stays protected on every way in. Without an answer from the provider, `onUnavailable` decides: `refuse` (default, 503) or `allow` (logged).
 */
import { type AnyTraitDescriptor, createTraitDescriptor } from "@zuccadev-labs/barrits";
import { ZenithError, ZenithErrorCode } from "../../core/errors.ts";
import type { GateContext, RequestGate } from "../../core/gates.ts";
import { sha256Hex } from "../../core/crypto.ts";
import { claimDelivery, type DeliveryDb } from "../../security/inbound-replay.ts";
import {
  builtInProvider,
  type CaptchaAnswer,
  type CaptchaProvider,
  type CaptchaProviderName,
  isBuiltIn,
  TEST_SECRETS,
} from "./providers.ts";

/** The header a client sends the widget's answer in. */
export const CAPTCHA_HEADER = "Zen-Captcha-Token";
/** The environment variable of the provider's secret, unless `captcha.secretEnv` names another. */
export const CAPTCHA_SECRET_ENV = "ZENITH_CAPTCHA_SECRET";
/** Longer answers are refused without asking the provider. */
const MAX_TOKEN = 8192;
/** How long a used answer is remembered: longer than any provider keeps one valid (5 minutes at most). */
const USED_TTL_SECONDS = 15 * 60;

/** The account routes a project can protect, by the action their answers carry. */
const ROUTES = {
  signup: "POST /users",
  login: "POST /login",
  password_reset: "POST /requestPasswordReset",
  email_verification: "POST /verificationEmailRequest",
} as const;

/** The functions of the `authFunctions` piece that do what a route does: protected with it. */
const SAME_AS: Readonly<Record<string, CaptchaRoute>> = {
  loginUser: "login",
  requestPasswordReset: "password_reset",
};

/** An account route that can ask for a CAPTCHA. It is also the `action` its widget must use. */
export type CaptchaRoute = keyof typeof ROUTES;

/** `captcha` in the configuration. The provider's secret is only read from the environment. */
export interface CaptchaConfig {
  /** The service, or one of your own. */
  readonly provider: CaptchaProviderName | CaptchaProvider;
  /** The sites whose widget is accepted (`www.example.com`), without scheme or port. */
  readonly hostnames: readonly string[];
  /** The account routes that ask for it. */
  readonly routes?: readonly CaptchaRoute[];
  /** The Cloud Code functions that ask for it, by exact name. */
  readonly functions?: readonly string[];
  /** The environment variable with the secret (default `ZENITH_CAPTCHA_SECRET`): one per app in a multi-app server. */
  readonly secretEnv?: string;
  /** Without an answer from the provider: `refuse` (default) answers 503; `allow` lets the request through. */
  readonly onUnavailable?: "refuse" | "allow";
  /** reCAPTCHA v3: the lowest score accepted, from 0 to 1 (default 0.5). */
  readonly minScore?: number;
  /** How long to wait for the provider, in milliseconds (default 5000). */
  readonly timeoutMs?: number;
  /** Whether the client's address goes to the provider, which uses it to judge the answer (default true). */
  readonly sendClientIp?: boolean;
}

interface Settings {
  provider: CaptchaProvider;
  secret: string;
  hostnames: ReadonlySet<string>;
  routes: ReadonlyMap<string, CaptchaRoute>;
  functions: ReadonlySet<string>;
  allowUnavailable: boolean;
  minScore: number;
  timeoutMs: number;
  sendClientIp: boolean;
}

/** The action a function's widget must use: its name, with `_` for what the providers do not take, up to 32. */
export function captchaActionOf(functionName: string): string {
  return functionName.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 32);
}

/** Reads the configuration; throws, so the app does not boot with one that would protect nothing. */
export function captchaSettings(
  config: CaptchaConfig | undefined,
  opts: { production: boolean; env?: (name: string) => string | undefined },
): Settings {
  const bad = (why: string) => new Error(`captcha: ${why}`);
  if (!config) {
    throw bad("the piece is on (features.captcha) but there is no `captcha` configuration.");
  }
  const provider = isBuiltIn(config.provider) ? builtInProvider(config.provider) : config.provider;
  if (typeof provider !== "object" || typeof provider?.verify !== "function") {
    throw bad(
      "provider must be turnstile, hcaptcha, recaptcha, recaptcha-v3 or an object with verify().",
    );
  }
  const hostnames = (config.hostnames ?? []).map((h) => String(h).trim().toLowerCase());
  if (!hostnames.length || hostnames.some((h) => !/^[a-z0-9.-]+$/.test(h))) {
    throw bad(
      "hostnames must list the sites of the widget, without scheme or port (www.example.com).",
    );
  }
  const routes = new Map<string, CaptchaRoute>();
  for (const r of config.routes ?? []) {
    if (!Object.hasOwn(ROUTES, r)) {
      throw bad(`unknown route ${JSON.stringify(r)} (${Object.keys(ROUTES).join(", ")}).`);
    }
    routes.set(ROUTES[r], r);
  }
  const functions = new Set(config.functions ?? []);
  if (!routes.size && !functions.size) throw bad("name at least one of `routes` or `functions`.");
  const onUnavailable = config.onUnavailable ?? "refuse";
  if (onUnavailable !== "refuse" && onUnavailable !== "allow") {
    throw bad("onUnavailable must be refuse or allow.");
  }
  const minScore = config.minScore ?? 0.5;
  if (!(minScore >= 0 && minScore <= 1)) throw bad("minScore must be from 0 to 1.");
  const timeoutMs = config.timeoutMs ?? 5_000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000) {
    throw bad("timeoutMs must be from 100 to 30000.");
  }
  const secretEnv = config.secretEnv ?? CAPTCHA_SECRET_ENV;
  const secret = (opts.env ?? ((n) => Deno.env.get(n)))(secretEnv)?.trim();
  if (!secret) throw bad(`the provider's secret is missing: set ${secretEnv} in the environment.`);
  if (opts.production && TEST_SECRETS.has(secret)) {
    throw bad(`${secretEnv} is one of the provider's public test secrets, which accept anything.`);
  }
  return {
    provider,
    secret,
    hostnames: new Set(hostnames),
    routes,
    functions,
    allowUnavailable: onUnavailable === "allow",
    minScore,
    timeoutMs,
    sendClientIp: config.sendClientIp !== false,
  };
}

const refuse = (reason: string, message: string, status = 400) =>
  new ZenithError(ZenithErrorCode.CAPTCHA_FAILED, message, status, { reason }).toResponse();

/**
 * @barrits-trait ZenithCaptcha
 * @barrits-summary ZenithCaptcha
 * @barrits-provides captcha, captcha-gate
 * @barrits-consumes db
 * @barrits-tags uses:runtime-features, uses:auth-functions
 * @barrits-state captchaSettings
 * @barrits-stability experimental
 * @barrits-runtime deno
 */
export const CaptchaTrait: AnyTraitDescriptor = createTraitDescriptor({
  name: "ZenithCaptcha",
  provides: ["captcha", "captcha-gate"],
  consumes: ["db"],
  tags: ["uses:runtime-features", "uses:auth-functions"],
  state: ["captchaSettings"],
  runtimes: ["deno"],
  summary:
    "CAPTCHA (Turnstile, hCaptcha, reCAPTCHA) on the sign-in routes and Cloud Code functions the project chooses.",
  // deno-lint-ignore no-explicit-any
  create: (deps: Record<string, any>) => {
    const db = deps.traits["db"] as DeliveryDb;
    let settings: Settings | null = null;
    const warnedAt = new Map<string, number>();

    /** At most one line a minute of each kind: a provider that is down must not fill the log. */
    const warn = (kind: string, message: string) => {
      if (Date.now() - (warnedAt.get(kind) ?? 0) < 60_000) return;
      warnedAt.set(kind, Date.now());
      console.warn(`[captcha] ${message}`);
    };

    /** The action this request's answer must carry, or undefined when the project does not protect it. */
    const actionOf = (s: Settings, g: GateContext): string | undefined => {
      const name = g.functionName;
      if (name === undefined) {
        const route = `${g.route.method} ${g.route.path}`;
        // It tells whether a password is right, as a sign-in does.
        return s.routes.get(route === "POST /verifyPassword" ? ROUTES.login : route);
      }
      if (s.functions.has(name)) return captchaActionOf(name);
      const same = Object.hasOwn(SAME_AS, name) ? SAME_AS[name] : undefined;
      return same && deps.traits["auth-functions"] && s.routes.has(ROUTES[same]) ? same : undefined;
    };

    /** Why an accepted answer is not for this request, or null. */
    const mismatch = (
      s: Settings,
      a: Extract<CaptchaAnswer, { result: "passed" }>,
      action: string,
    ): string | null => {
      if (!a.hostname || !s.hostnames.has(a.hostname.toLowerCase())) {
        return `hostname ${JSON.stringify(a.hostname ?? "")} is not in captcha.hostnames`;
      }
      if (s.provider.actions && a.action !== action) {
        return `action ${JSON.stringify(a.action ?? "")} is not ${JSON.stringify(action)}`;
      }
      if (a.score !== undefined && a.score < s.minScore) return `score ${a.score}`;
      return null;
    };

    const check = async (g: GateContext): Promise<Response | undefined> => {
      const s = settings;
      if (!s || g.ctx?.master === true || g.ctx?.masterKey === true) return;
      const features = deps.traits["runtime-features"];
      if (features?.isEnabled && !features.isEnabled("captcha")) return;
      const action = actionOf(s, g);
      if (!action) return;

      const token = g.req.headers.get(CAPTCHA_HEADER)?.trim();
      if (!token) {
        return refuse("missing", `This request needs a CAPTCHA answer in ${CAPTCHA_HEADER}.`);
      }
      const rejected = () => refuse("rejected", "The CAPTCHA answer is not valid; solve it again.");
      if (token.length > MAX_TOKEN) return rejected();

      const source = g.ctx?.clientIpSource;
      const remoteIp = s.sendClientIp && (source === "socket" || source === "forwarded")
        ? g.ctx.clientIp
        : undefined;
      const answer = await s.provider.verify({
        token,
        secret: s.secret,
        timeoutMs: s.timeoutMs,
        ...(remoteIp ? { remoteIp } : {}),
      }).catch((e): CaptchaAnswer => ({ result: "unavailable", detail: (e as Error)?.name }));

      const unavailable = () =>
        refuse("unavailable", "The CAPTCHA could not be checked; try again in a moment.", 503);
      if (answer.result === "refused") return rejected();
      if (answer.result === "misconfigured") {
        warn(
          "secret",
          `${s.provider.name} refuses this server's secret (${answer.detail}): every request is refused.`,
        );
        return unavailable();
      }
      if (answer.result === "unavailable") {
        warn(
          "down",
          `${s.provider.name} did not answer (${answer.detail}): requests are ${
            s.allowUnavailable ? "let through (onUnavailable: allow)" : "refused"
          }.`,
        );
        return s.allowUnavailable ? undefined : unavailable();
      }
      const why = mismatch(s, answer, action);
      if (why) {
        warn("mismatch", `an answer ${s.provider.name} accepted was refused: ${why}.`);
        return rejected();
      }
      try {
        const claim = await claimDelivery(
          db,
          `captcha:${g.ctx?.appId ?? ""}`,
          await sha256Hex(token),
          { ttlSeconds: USED_TTL_SECONDS },
        );
        if (!claim) return rejected();
      } catch (e) {
        warn("record", `the used answer could not be recorded: ${(e as Error)?.message}`);
        return unavailable();
      }
    };

    // After the tenant, licence (100) and quota (200) gates: what they refuse does not spend the answer.
    const gate: RequestGate = { order: 300, before: check };
    return {
      captcha: {
        /** Reads `captcha` from the configuration (createZenithApp, at boot); throws if it is invalid. */
        configure: (config: CaptchaConfig | undefined, opts: { production: boolean }) => {
          settings = captchaSettings(config, opts);
        },
        /** Says which `captcha.functions` are not in `known`: a misspelled name protects nothing. */
        warnUnknownFunctions: (known: readonly string[]) => {
          const missing = [...settings?.functions ?? []].filter((n) => !known.includes(n));
          if (missing.length) {
            console.warn(
              `[captcha] no function is called ${
                missing.map((n) => JSON.stringify(n)).join(", ")
              }: check the names in captcha.functions, they protect nothing as they are.`,
            );
          }
        },
        /** The refusal of a request, if any. MCP asks it for each tool call, which has no route of its own. */
        check,
      },
      "captcha-gate": gate,
    };
  },
});
