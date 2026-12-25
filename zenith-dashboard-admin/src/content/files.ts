/** Files of the library: seeing them through the dashboard's own address, and putting new ones in. */
import { useAtomValue, useSetAtom } from "jotai";
import { useCallback, useEffect } from "react";
import { ApiError, base } from "@core/api/client";
import type { Zenith } from "@core/api/zenith";
import { slugAtom, zenithAtom } from "../state";
import { type FileValue, knownFilesAtom, MEDIA, type MediaFile } from "./model";
import type { contentTexts } from "./texts";

export const kindOf = (type: string | null): "image" | "video" | "audio" | "document" =>
  (["image", "video", "audio"] as const).find((k) => type?.startsWith(`${k}/`)) ?? "document";

/**
 * Where the browser gets a file: through this dashboard, because Zenith's own address may only exist inside. The link
 * is signed by Zenith and expires.
 */
export function useFileUrl(): (file: MediaFile) => string | undefined {
  const slug = useAtomValue(slugAtom) ?? "";
  return useCallback((file) => {
    if (!file.url || !URL.canParse(file.url)) return undefined;
    const { pathname, search } = new URL(file.url);
    const own = /\/files\/[^/]+\/[^/]+$/.exec(pathname);
    return own ? `${base()}/apps/${encodeURIComponent(slug)}/z${own[0]}${search}` : undefined;
  }, [slug]);
}

/** Uploads a file and shares it with the other editors. `open`: anyone with its link may read it. */
export async function upload(zenith: Zenith, file: File, open: boolean): Promise<MediaFile> {
  const name = file.name.normalize("NFD").replace(/\p{M}/gu, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[-._]+/, "") || "file";
  const up = await zenith.call<{ name: string }>(`/files/${encodeURIComponent(name)}`, { method: "POST", body: file });
  return await zenith.call<MediaFile>(MEDIA, {
    method: "POST",
    body: { name: up.name, title: file.name.slice(0, 200), ...(open ? { public: true } : {}) },
  });
}

/** Why a file did not go in, when it is about the file. */
export function whyNot(e: unknown, t: ReturnType<typeof contentTexts.useText>): string | null {
  if (!(e instanceof ApiError)) return null;
  return e.status === 413 ? t("tooBig") : e.status === 415 ? t("notAccepted") : null;
}

/** What the library says of a file an entry holds: undefined while it is asked, null if it is not there. */
export function useKnownFile(value: FileValue | undefined): MediaFile | null | undefined {
  const known = useAtomValue(knownFilesAtom);
  const setKnown = useSetAtom(knownFilesAtom);
  const zenith = useAtomValue(zenithAtom);
  const name = value?.name;
  const missing = !!name && known[name] === undefined;
  useEffect(() => {
    if (!missing || !zenith) return;
    const gone = new AbortController();
    zenith.call<{ results: MediaFile[] }>(MEDIA, { query: { names: name }, signal: gone.signal }).then(
      ({ results }) => setKnown((now) => ({ ...now, [name]: results[0] ?? null })),
      () => gone.signal.aborted || setKnown((now) => ({ ...now, [name]: null })),
    );
    return () => gone.abort();
  }, [missing, name, zenith, setKnown]);
  return name ? known[name] : null;
}
