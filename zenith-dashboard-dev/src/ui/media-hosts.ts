/** Only web addresses: the text comes from data, and `javascript:` is an address too. */
export const isWeb = (url: unknown): url is string => typeof url === "string" && /^https?:\/\//i.test(url) && URL.canParse(url);

/** Whether the page's policy lets an address in: this server's, or a host of a list of the app's. */
export function isAllowed(url: string, hosts: readonly string[]): boolean {
  const at = new URL(url);
  if (at.origin === location.origin) return true;
  const local = /^(localhost|127\.0\.0\.1)$/.test(at.hostname);
  if (at.protocol !== "https:" && !local) return false;
  return hosts.some((h) => (h.startsWith("*.") ? at.host.endsWith(h.slice(1)) : at.host === h));
}
