/**
 * The CAPTCHA of a sign-in with a Zenith account, when the app asks for one (`captcha` piece, `routes: ["login"]`).
 *
 * The provider's script never runs in the dashboard's page: it goes in a small page of its own, in a frame, and only
 * that page's policy opens to the provider. It has no build, so every dashboard serves the same one. A dashboard
 * answers {@link captchaPage} from its route, sends the answer it gets with {@link captchaHeader}, and tells the
 * browser about Zenith's refusals with {@link captchaRefusal}; `src/ui/captcha.tsx` does the rest.
 */
import { ConfigError } from "./config.ts";

/** `apps[].captcha`: the widget's provider, the one Zenith checks with, and its site key, which is public. */
export interface Captcha {
  provider: keyof typeof PROVIDERS;
  siteKey: string;
}

/** Where each provider's widget comes from, as its documentation says for a page with a policy. */
const PROVIDERS = {
  turnstile: {
    script: "https://challenges.cloudflare.com/turnstile/v0/api.js",
    hosts: "https://challenges.cloudflare.com",
  },
  hcaptcha: { script: "https://js.hcaptcha.com/1/api.js", hosts: "https://hcaptcha.com https://*.hcaptcha.com" },
  recaptcha: {
    script: "https://www.google.com/recaptcha/api.js",
    hosts:
      "https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/ https://recaptcha.google.com/recaptcha/",
  },
  "recaptcha-v3": {
    script: "https://www.google.com/recaptcha/api.js",
    hosts:
      "https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/ https://recaptcha.google.com/recaptcha/",
  },
};
/** Zenith's `CAPTCHA_FAILED`. */
const CAPTCHA_FAILED = 450;
/** The longest answer Zenith takes. */
const MAX_ANSWER = 8192;

/** Reads `captcha` of an app. */
export function captchaOf(raw: Record<string, unknown> | undefined, where: string): Captcha | undefined {
  if (!raw) return undefined;
  const { provider, siteKey } = raw;
  if (typeof provider !== "string" || !Object.hasOwn(PROVIDERS, provider)) {
    throw new ConfigError(`${where}.captcha.provider must be one of ${Object.keys(PROVIDERS).join(", ")}.`);
  }
  if (typeof siteKey !== "string" || !/^[\w-]{10,100}$/.test(siteKey)) {
    throw new ConfigError(`${where}.captcha.siteKey must be the provider's site key: the public one, not the secret.`);
  }
  return { provider: provider as Captcha["provider"], siteKey };
}

/** The header with the person's answer, if it is one. */
export const captchaHeader = (answer: unknown): Record<string, string> =>
  typeof answer === "string" && answer.length <= MAX_ANSWER && /^[\x21-\x7e]+$/.test(answer)
    ? { "Zen-Captcha-Token": answer }
    : {};

/** What to tell the browser when Zenith refused for the CAPTCHA, or null when it was for something else. */
export function captchaRefusal(data: unknown, captcha: Captcha | undefined): Response | null {
  const { code, reason, error } = (data ?? {}) as Record<string, unknown>;
  if (code !== CAPTCHA_FAILED) return null;
  return Response.json({
    error: typeof error === "string" ? error : "Zenith asks for a CAPTCHA.",
    code,
    reason: "captcha",
    captcha: captcha ? String(reason) : "not_configured",
  }, { status: 400 });
}

/** Runs in the frame: draws the widget and tells the page around it the answer, its end, a failure and its size. */
const SCRIPT =
  `const { provider, script, siteKey, theme, lang } = JSON.parse(document.getElementById("widget").dataset.with);
const tell = (message) => parent.postMessage({ captcha: message }, location.origin);
const answered = (answer) => tell({ answer });
const expired = () => tell({ answer: null });
const failed = () => { tell({ failed: true }); return true; };
const load = (query, ready) => {
  const tag = document.createElement("script");
  tag.src = script + "?" + new URLSearchParams(query);
  tag.onerror = failed;
  window.widgetReady = () => { try { ready(); } catch { failed(); } };
  document.head.append(tag);
};
const common = { sitekey: siteKey, theme, callback: answered, "expired-callback": expired, "error-callback": failed };
if (provider === "recaptcha-v3") {
  load({ render: siteKey, onload: "widgetReady", hl: lang }, () => grecaptcha.ready(() => {
    const ask = () => grecaptcha.execute(siteKey, { action: "login" }).then(answered, failed);
    ask();
    // An answer lasts two minutes.
    setInterval(ask, 110000);
  }));
} else {
  load({ render: "explicit", onload: "widgetReady", hl: lang }, () => {
    if (provider === "turnstile") turnstile.render("#widget", { ...common, action: "login", language: lang });
    else if (provider === "hcaptcha") hcaptcha.render("widget", common);
    else grecaptcha.render("widget", common);
  });
}
// A challenge opens over the page, outside its flow: the frame has to grow for it.
let last = "";
setInterval(() => {
  let width = 0, height = 0;
  for (const e of document.querySelectorAll("#widget, iframe")) {
    const box = e.getBoundingClientRect();
    if (box.bottom <= 0 || box.right <= 0 || !e.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    width = Math.max(width, e.id === "widget" ? 0 : box.width);
    height = Math.max(height, box.height);
  }
  const size = Math.ceil(width) + "x" + Math.ceil(height);
  if (size !== last) tell({ width: Math.ceil(width), height: Math.ceil(height) });
  last = size;
}, 200);
`;

/** The page of the frame. `query` says the theme and the language of the page around it. */
export function captchaPage({ provider, siteKey }: Captcha, query: URLSearchParams): Response {
  const { script, hosts } = PROVIDERS[provider];
  const nonce = crypto.randomUUID();
  const lang = /^[a-z]{2}$/.exec(query.get("lang") ?? "")?.[0] ?? "en";
  const theme = query.get("theme") === "dark" ? "dark" : "light";
  // Nothing in it comes from the request but those two, and the site key has no quotes (captchaOf).
  const given = JSON.stringify({ provider, script, siteKey, theme, lang }).replaceAll('"', "&quot;");
  return new Response(
    `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width" />
<title>CAPTCHA</title>
<style nonce="${nonce}">html { color-scheme: ${theme}; } body { margin: 0; background: transparent; }</style>
</head>
<body>
<div id="widget" data-with="${given}"></div>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>
`,
    {
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        // Not even this server: the provider's script has nothing to ask it.
        "content-security-policy": [
          "default-src 'none'",
          `script-src 'nonce-${nonce}' ${hosts}`,
          `style-src 'unsafe-inline' ${hosts}`,
          `frame-src ${hosts}`,
          `connect-src ${hosts}`,
          `img-src data: ${hosts}`,
          `font-src ${hosts}`,
          "form-action 'none'",
          "base-uri 'none'",
          "frame-ancestors 'self'",
        ].join("; "),
        "x-frame-options": "SAMEORIGIN",
        // The provider checks which site it is on: the origin, and no path.
        "referrer-policy": "strict-origin",
      },
    },
  );
}
