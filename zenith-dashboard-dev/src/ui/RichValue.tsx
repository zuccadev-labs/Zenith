import { useAtomValue } from "jotai";
import type { ReactNode } from "react";
import { useHref } from "react-router";
import { fileLabel, toText } from "@core/parse/values";
import { localeAtom } from "@core/state/preferences";
import { AppLink } from "./AppLink";
import { Media } from "./Media";
import { isWeb } from "./media-hosts";
import { classPath, useSlug } from "./navigation";

type Typed = { __type?: string } & Record<string, unknown>;
const text = (v: unknown): string => (typeof v === "string" ? v : "");

/** The address of a `Link`: a page of the web, or of this app when `isRelativeUrl`; null when it is neither. */
export function linkOf({ url, isRelativeUrl, urlQuery }: Record<string, unknown>, app: string): string | null {
  if (typeof url !== "string") return null;
  if (!isRelativeUrl) return isWeb(url) ? url : null;
  const query = typeof urlQuery === "string" || (urlQuery && typeof urlQuery === "object")
    ? new URLSearchParams(urlQuery as string | Record<string, string>).toString()
    : "";
  const to = new URL(`${app}/${url.replace(/^\/+/, "")}`, location.origin);
  // `..` must not leave the app.
  return to.origin === location.origin && to.pathname.startsWith(`${app}/`) ? `${to.pathname}${query ? `?${query}` : to.search}` : null;
}

/** A value of an answer as text, for a file: of a link or an image, its address. */
export function plainValue(value: unknown): unknown {
  if (typeof value === "number") return value;
  const { __type, url } = (value ?? {}) as Typed;
  return ["Link", "Image", "Video", "Audio"].includes(__type ?? "") && typeof url === "string" ? url : toText(value);
}

/** A value of an answer, drawn by its `__type` as Parse Dashboard draws it in views. */
export function RichValue({ value }: { value: unknown }): ReactNode {
  const slug = useSlug();
  const app = useHref(`/apps/${encodeURIComponent(slug)}`);
  const locale = useAtomValue(localeAtom);
  if (typeof value === "number") return new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(value);
  const v = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Typed;
  switch (v.__type) {
    case "Pointer":
      if (!text(v.className) || !text(v.objectId)) break;
      return (
        <AppLink to={classPath(slug, text(v.className), { filters: [{ field: "objectId", constraint: "eq", compareTo: v.objectId }] })}>
          {text(v.objectId)}
        </AppLink>
      );
    case "Date": {
      const at = new Date(text(v.iso));
      if (Number.isNaN(at.getTime())) break;
      return <time dateTime={text(v.iso)} title={text(v.iso)}>{new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(at)}</time>;
    }
    case "Link": {
      const to = linkOf(v, app);
      const label = text(v.text) || text(v.url);
      return to ? <a href={to} target="_blank" rel="noreferrer">{label}</a> : <span className="wrap">{label}</span>;
    }
    case "Image":
    case "Video":
    case "Audio":
      return <Media kind={v.__type.toLowerCase() as "image"} url={v.url} alt={text(v.alt)} width={v.width} height={v.height} />;
    case "File":
      return isWeb(v.url) ? <a href={v.url} target="_blank" rel="noreferrer">{fileLabel(text(v.name))}</a> : fileLabel(text(v.name));
  }
  return <span className="wrap">{toText(value)}</span>;
}
