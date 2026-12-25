/**
 * @module @zenith/traits/captcha/providers
 *
 * What a CAPTCHA provider answers about one token: Cloudflare Turnstile, hCaptcha and Google reCAPTCHA (v2 and v3).
 * The three take the same form (`secret`, `response`, `remoteip`) and answer JSON with `success`, so one function
 * reads them all. A provider of your own is an object with `name` and `verify`.
 */

/** What the provider said about a token. */
export type CaptchaAnswer =
  /** The provider accepted it. `hostname`, `action` and `score` only when the provider gives them. */
  | { result: "passed"; hostname?: string; action?: string; score?: number }
  /** Wrong, expired or already used. */
  | { result: "refused"; codes: string[] }
  /** No usable answer: network, timeout, a 5xx. */
  | { result: "unavailable"; detail: string }
  /** The provider refuses this server's secret: never a pass, whatever `onUnavailable` says. */
  | { result: "misconfigured"; detail: string };

/** One token to check. */
export interface CaptchaCheck {
  token: string;
  secret: string;
  /** The client's address, when the server knows it. */
  remoteIp?: string;
  timeoutMs: number;
}

/** A CAPTCHA service. */
export interface CaptchaProvider {
  readonly name: string;
  /** Whether its answers carry the action the token was made for; the piece then requires it to match. */
  readonly actions?: boolean;
  verify(check: CaptchaCheck): Promise<CaptchaAnswer>;
}

/** The providers that come with the piece. */
export type CaptchaProviderName = "turnstile" | "hcaptcha" | "recaptcha" | "recaptcha-v3";

const ENDPOINTS: Record<CaptchaProviderName, { url: string; actions?: boolean }> = {
  turnstile: { url: "https://challenges.cloudflare.com/turnstile/v0/siteverify", actions: true },
  hcaptcha: { url: "https://api.hcaptcha.com/siteverify" },
  recaptcha: { url: "https://www.google.com/recaptcha/api/siteverify" },
  "recaptcha-v3": { url: "https://www.google.com/recaptcha/api/siteverify", actions: true },
};

/**
 * The secrets the providers publish for tests. They accept anything, so production refuses them.
 * https://developers.cloudflare.com/turnstile/troubleshooting/testing/,
 * https://docs.hcaptcha.com/#integration-testing-test-keys, https://developers.google.com/recaptcha/docs/faq
 */
export const TEST_SECRETS: ReadonlySet<string> = new Set([
  "1x0000000000000000000000000000000AA",
  "2x0000000000000000000000000000000AA",
  "3x0000000000000000000000000000000AA",
  "0x0000000000000000000000000000000000000000",
  "6LeIxAcTAAAAAGG-vFI1TnRWxMZNFuojJ4WifJWe",
]);

const text = (v: unknown) => typeof v === "string" && v ? v : undefined;

/** Reads a `siteverify` answer. */
export function readAnswer(status: number, body: unknown): CaptchaAnswer {
  const b = body && typeof body === "object" ? body as Record<string, unknown> : {};
  if (typeof b.success !== "boolean") {
    // A 4xx is about this token (too long, malformed): a client must not turn it into "unavailable".
    return status >= 400 && status < 500 && status !== 408 && status !== 429
      ? { result: "refused", codes: [`http-${status}`] }
      : { result: "unavailable", detail: `HTTP ${status}` };
  }
  if (b.success) {
    return {
      result: "passed",
      hostname: text(b.hostname),
      action: text(b.action),
      score: typeof b.score === "number" ? b.score : undefined,
    };
  }
  const codes = Array.isArray(b["error-codes"])
    ? b["error-codes"].filter((c): c is string => typeof c === "string").slice(0, 8)
    : [];
  if (codes.some((c) => c === "invalid-input-secret" || c === "missing-input-secret")) {
    return { result: "misconfigured", detail: codes.join(", ") };
  }
  if (codes.includes("internal-error")) return { result: "unavailable", detail: "internal-error" };
  return { result: "refused", codes };
}

/** One of the providers that come with the piece. `fetcher` is for tests. */
export function builtInProvider(
  name: CaptchaProviderName,
  fetcher: typeof fetch = fetch,
): CaptchaProvider {
  const endpoint = ENDPOINTS[name];
  return {
    name,
    actions: endpoint.actions,
    async verify({ token, secret, remoteIp, timeoutMs }) {
      const form = new URLSearchParams({ secret, response: token });
      if (remoteIp) form.set("remoteip", remoteIp);
      try {
        const res = await fetcher(endpoint.url, {
          method: "POST",
          body: form,
          redirect: "manual",
          signal: AbortSignal.timeout(timeoutMs),
        });
        return readAnswer(res.status, await res.json().catch(() => null));
      } catch (e) {
        return { result: "unavailable", detail: (e as Error)?.name ?? "error" };
      }
    },
  };
}

/** Whether `name` is one of the providers that come with the piece. */
export function isBuiltIn(name: unknown): name is CaptchaProviderName {
  return typeof name === "string" && Object.hasOwn(ENDPOINTS, name);
}
