import type { AppInfo } from "@core/api/client";

/** Only web addresses: the text comes from data, and `javascript:` is an address too. */
export const isWeb = (url: unknown): url is string => typeof url === "string" && /^https?:\/\//i.test(url) && URL.canParse(url);

/** Whether an address is of a host of a list of the app's. This server's own never is: its routes act as the operator. */
export function isAllowed(url: string, hosts: readonly string[]): boolean {
  const at = new URL(url);
  if (at.origin === location.origin) return false;
  const local = /^(localhost|127\.0\.0\.1)$/.test(at.hostname);
  if (at.protocol !== "https:" && !local) return false;
  return hosts.some((h) => (h.startsWith("*.") ? at.host.endsWith(h.slice(1)) : at.host === h));
}

/** Whether an image, a video or a sound may be loaded: a file of this app's Zenith, or one of `mediaHosts`. */
export function isMedia(url: string, app: Pick<AppInfo, "slug" | "mediaHosts"> | null): boolean {
  if (!app) return false;
  const files = new URL(`api/apps/${encodeURIComponent(app.slug)}/z/files/`, document.baseURI);
  const at = new URL(url);
  return (at.origin === files.origin && at.pathname.startsWith(files.pathname)) || isAllowed(url, app.mediaHosts);
}
