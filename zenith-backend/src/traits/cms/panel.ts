/**
 * @module @zenith/traits/cms/panel
 *
 * The editing panel (`cms.panel: true`): one page the piece serves itself, with nothing from outside. It has no
 * power of its own: it signs in through `/login` and calls the same `/zen/cms` routes as any other client, so what
 * an editor can do in it is what their permissions say.
 *
 * Its policy lets only this script and these styles run (by their hash), lets it talk to its own origin only, and
 * forbids writing HTML from text (Trusted Types with no policy): content is always shown as text.
 */
import { toBase64 } from "../../core/crypto.ts";
import { PANEL_CLIENT } from "./panel-client.ts";
import { PANEL_STYLE } from "./panel-style.ts";

const hash = async (text: string) =>
  `'sha256-${
    toBase64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))))
  }'`;

const attribute = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

let headers: Promise<Record<string, string>> | undefined;
const pageHeaders = () =>
  headers ??= (async () => ({
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-cache",
    "referrer-policy": "no-referrer",
    "x-robots-tag": "noindex, nofollow",
    "cross-origin-opener-policy": "same-origin",
    "content-security-policy": [
      "default-src 'none'",
      `script-src ${await hash(PANEL_CLIENT)}`,
      `style-src ${await hash(PANEL_STYLE)}`,
      // Files may be on a CDN or on S3.
      "img-src 'self' https: blob:",
      "connect-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
      "require-trusted-types-for 'script'",
      "trusted-types 'none'",
    ].join("; "),
  }))();

/** The page, for the app `appId`; `passkeys`, when the app lets people sign in with one. */
export async function panelPage(appId: string, passkeys = false): Promise<Response> {
  return new Response(
    `<!DOCTYPE html>
<html lang="es" data-app="${attribute(appId)}"${passkeys ? ' data-passkeys="on"' : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>Zenith CMS</title>
<style>${PANEL_STYLE}</style>
</head>
<body>
<div id="app"></div>
<div id="say" class="hidden-text" role="status" aria-live="polite"></div>
<noscript>This page needs JavaScript.</noscript>
<script>${PANEL_CLIENT}</script>
</body>
</html>`,
    { headers: await pageHeaders() },
  );
}
