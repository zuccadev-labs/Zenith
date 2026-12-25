import { useAtomValue } from "jotai";
import { useState } from "react";
import { appAtom } from "../state";
import { insight } from "../i18n/insight";

/** Only web addresses: the text comes from data, and `javascript:` is an address too. */
export const isWeb = (url: unknown): url is string => typeof url === "string" && /^https?:\/\//i.test(url) && URL.canParse(url);

/** Whether the page's policy lets the media of an address in: this server's, or a host of the app's `mediaHosts`. */
export function isAllowed(url: string, hosts: readonly string[]): boolean {
  const at = new URL(url);
  if (at.origin === location.origin) return true;
  const local = /^(localhost|127\.0\.0\.1)$/.test(at.hostname);
  if (at.protocol !== "https:" && !local) return false;
  return hosts.some((h) => (h.startsWith("*.") ? at.host.endsWith(h.slice(1)) : at.host === h));
}

const size = (v: unknown): number | undefined => {
  const n = Math.trunc(Number(v));
  return n > 0 ? Math.min(n, 4000) : undefined;
};

/** An image, a video or a sound that data points to. One that may not be shown, or does not load, is a link. */
export function Media({ kind, url, alt, width, height }: {
  kind: "image" | "video" | "audio";
  url: unknown;
  alt?: string;
  width?: unknown;
  height?: unknown;
}) {
  const t = insight.useText();
  const hosts = useAtomValue(appAtom)?.mediaHosts ?? [];
  const [failed, setFailed] = useState<string>();
  if (!isWeb(url)) return typeof url === "string" ? <span className="wrap">{url}</span> : null;
  const allowed = isAllowed(url, hosts);
  if (!allowed || failed === url) {
    return <a href={url} target="_blank" rel="noreferrer" title={allowed ? undefined : t("mediaBlocked")}>{alt || url}</a>;
  }
  const common = { src: url, onError: () => setFailed(url) };
  const box = { width: size(width), height: size(height) };
  if (kind === "image") return <img className="media" alt={alt ?? ""} loading="lazy" decoding="async" referrerPolicy="no-referrer" {...common} {...box} />;
  // What the operator uploads has no captions to offer here.
  return kind === "video"
    ? <video className="media" controls preload="metadata" aria-label={alt} {...common} {...box} />
    : <audio className="media" controls preload="none" aria-label={alt} {...common} />;
}
