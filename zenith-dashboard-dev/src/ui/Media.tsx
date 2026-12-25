import { useAtomValue } from "jotai";
import { useState } from "react";
import { appAtom } from "../state";
import { insight } from "../i18n/insight";
import { isAllowed, isWeb } from "./media-hosts";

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
  // What the operator uploads has no captions to offer here. React does not know `loading` in a player yet.
  const lazy = { loading: "lazy" };
  return kind === "video"
    ? <video className="media" {...lazy} controls preload="metadata" aria-label={alt} {...common} {...box} />
    : <audio className="media" {...lazy} controls preload="none" aria-label={alt} {...common} />;
}
