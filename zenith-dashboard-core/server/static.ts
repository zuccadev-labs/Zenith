/** The built front end, the operator's icons and the headers of every page. */
import { extname, join, normalize, SEPARATOR } from "@std/path";

const TYPES: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".ico": "image/x-icon",
  ".jpg": "image/jpeg",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

/**
 * No inline script or style, nothing from another origin, never inside a frame. `media` are the hosts whose images,
 * video and audio the operator allows (`mediaHosts`), and `actions` the ones a panel's button may call (`actionHosts`):
 * always over HTTPS, except on this machine.
 */
export const policy = (media: readonly string[] = [], actions: readonly string[] = []): string => {
  const sources = (hosts: readonly string[]) =>
    [...new Set(hosts)].map((h) => ` ${/^(localhost|127\.0\.0\.1)(:|$)/.test(h) ? "http" : "https"}://${h}`).join("");
  const more = sources(media);
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    `img-src 'self' data: blob:${more}`,
    `media-src 'self' blob:${more}`,
    "font-src 'self'",
    `connect-src 'self'${sources(actions)}`,
    "frame-src 'self'",
    "form-action 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
};
export const CSP = policy();

/** The page of the JavaScript console: it may evaluate what is typed, from an origin of its own and with no network. */
export const CONSOLE_PAGE = "/js-console.html";
const CONSOLE_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'self' 'unsafe-eval'; frame-ancestors 'self'";

/** The console and its script. Its sandbox makes it another origin, so its script has to say others may load it. */
export async function consoleFile(root: string, path: string): Promise<Response | null> {
  if (path !== CONSOLE_PAGE && path !== "/js-console.js") return null;
  const res = await fileResponse(root, path, "no-cache");
  if (path === CONSOLE_PAGE) {
    res?.headers.set("content-security-policy", CONSOLE_CSP);
    res?.headers.set("x-frame-options", "SAMEORIGIN");
  } else res?.headers.set("cross-origin-resource-policy", "cross-origin");
  return res;
}

export function securityHeaders(headers: Headers, https: boolean): void {
  if (!headers.has("content-security-policy")) headers.set("content-security-policy", CSP);
  headers.set("x-content-type-options", "nosniff");
  if (!headers.has("x-frame-options")) headers.set("x-frame-options", "DENY");
  if (!headers.has("referrer-policy")) headers.set("referrer-policy", "no-referrer");
  headers.set("cross-origin-opener-policy", "same-origin");
  if (!headers.has("cross-origin-resource-policy")) headers.set("cross-origin-resource-policy", "same-origin");
  headers.set("permissions-policy", "camera=(), geolocation=(), microphone=(), payment=(), usb=()");
  if (https) headers.set("strict-transport-security", "max-age=31536000");
}

/** A file under `root`, or null: outside it, missing, a folder or of a type we do not serve. */
export async function fileResponse(root: string, path: string, cache: string): Promise<Response | null> {
  let name: string;
  try {
    name = decodeURIComponent(path);
  } catch {
    return null;
  }
  const type = TYPES[extname(name).toLowerCase()];
  if (!type || name.includes("\0") || name.includes("\\")) return null;
  const base = await Deno.realPath(root).catch(() => null);
  if (!base) return null;
  const real = await Deno.realPath(join(base, normalize(`/${name}`))).catch(() => null);
  if (!real?.startsWith(base + SEPARATOR)) return null;
  const file = await Deno.open(real).catch(() => null);
  if (!file) return null;
  if (!(await file.stat()).isFile) {
    file.close();
    return null;
  }
  return new Response(file.readable, { headers: { "content-type": type, "cache-control": cache } });
}

/** index.html with the mount path as its base, so its assets and routes resolve anywhere. */
export async function indexPage(root: string, mountPath: string): Promise<Response> {
  const html = await Deno.readTextFile(join(root, "index.html")).catch(() => null);
  if (html === null) {
    return new Response("The dashboard is not built: run npm run build.", { status: 503 });
  }
  return new Response(html.replace("<head>", `<head>\n    <base href="${mountPath}/" />`), {
    headers: { "content-type": TYPES[".html"], "cache-control": "no-cache" },
  });
}
